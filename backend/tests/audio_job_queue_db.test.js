const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const { withAdvisoryLock, AUDIO_JOBS_LOCK_KEY } = require('./helpers/advisoryLock.js');
const { restoringForeignJobs, parkingForeignQueued } = require('./helpers/foreignAudioJobs.js');
const q = require('../src/services/audioJobQueue');

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;

// QUEUE TEST ISOLATION (game audio slice 2 common.md): every test that
// enqueues, claims or drains audio_jobs runs inside AUDIO_JOBS_LOCK_KEY --
// node --test runs files in parallel, and a later task's drain would
// otherwise process another file's jobs mid-test. This file only asserts
// schema (constraints/indexes), scoped to its own subject_key tag, but takes
// the same shared key up front so later tasks that extend this file inherit
// a body that is already guarded.
test('audio_jobs schema', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  const tag = `jobschema-${process.pid}-${Date.now()}`;
  t.after(async () => {
    try { await pool.query('DELETE FROM audio_jobs WHERE subject_key = $1', [tag]); }
    finally { await pool.end(); }
  });

  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, async () => {
    const ins = (state = 'queued', group = 'ambience') => pool.query(
      `INSERT INTO audio_jobs (batch_id, subject_kind, subject_key, slot, clip_kind, drain_group, state)
       VALUES (gen_random_uuid(), 'biome', $1, 'ambience', 'ambience', $2, $3) RETURNING id`, [tag, group, state]);

    await ins('queued');
    await assert.rejects(ins('queued'), /duplicate key/i, 'one live job per slot');
    await ins('done');
    await ins('failed');                       // finished jobs do not block
    await assert.rejects(ins('queued', 'drums'), /check constraint/i);
    await assert.rejects(ins('paused'), /check constraint/i);
  });
});

// QUEUE TEST ISOLATION: enqueue/claim/drain all run inside AUDIO_JOBS_LOCK_KEY
// per common.md -- node --test runs files in parallel and a claim in this
// file is not scoped to this file's own jobs. The lock is held for the whole
// body. claimMine still skips past any foreign row it claims (rows from a
// crashed prior run, or another key entirely, could still exist) even though
// the lock rules out a truly concurrent peer.
test('audio job queue', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  const tag = `jobq-${process.pid}-${Date.now()}`;
  t.after(async () => {
    try {
      await pool.query('DELETE FROM audio_jobs WHERE subject_key LIKE $1', [`${tag}%`]);
      await pool.query('DELETE FROM audio_jobs WHERE subject_key = $1', [`foreign-${tag}`]);
    } finally { await pool.end(); }
  });

  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, async () => {
    // A stand-in for ANOTHER file's failed row (keyed outside `${tag}%`):
    // retryFailed below must not leave it re-queued.
    await pool.query(
      `INSERT INTO audio_jobs (batch_id, subject_kind, subject_key, slot, clip_kind, drain_group, state, attempts, last_error)
       VALUES (gen_random_uuid(), 'world', $1, 'music', 'music', 'music', 'failed', 3, 'foreign failure')`,
      [`foreign-${tag}`],
    );
    const claimMine = async () => {
      for (let i = 0; i < 50; i++) {
        const j = await q.claimNext(pool);
        if (!j) return null;
        if (j.subject_key.startsWith(tag)) return j;
        await pool.query("UPDATE audio_jobs SET state = 'queued', attempts = attempts - 1, claimed_at = NULL WHERE id = $1", [j.id]);
      }
      return null;
    };

    const r = await q.enqueue(pool, [
      { subject_kind: 'biome', subject_key: `${tag}-b`, slot: 'ambience', clip_kind: 'ambience' },
      { subject_kind: 'world', subject_key: `${tag}-w`, slot: 'music', clip_kind: 'music' },
      { subject_kind: 'world', subject_key: `${tag}-w`, slot: 'ambience', clip_kind: 'ambience' },
    ]);
    assert.equal(r.queued.length, 3);
    const again = await q.enqueue(pool, [{ subject_kind: 'world', subject_key: `${tag}-w`, slot: 'music', clip_kind: 'music' }], {});
    assert.equal(again.queued.length, 0);
    assert.deepEqual(again.already_live, [{ subject_kind: 'world', subject_key: `${tag}-w`, slot: 'music' }]);

    const first = await claimMine();
    assert.equal(first.drain_group, 'music', 'music drains before ambience even though it was enqueued second');
    assert.equal(first.attempts, 1);

    assert.equal(await q.fail(pool, first.id, 'box busy', { retryable: true }), 'retry');
    const row = (await pool.query('SELECT state, not_before FROM audio_jobs WHERE id = $1', [first.id])).rows[0];
    assert.equal(row.state, 'queued');
    assert.ok(row.not_before > new Date(), 'backoff pushes not_before into the future');

    const second = await claimMine();
    assert.equal(second.drain_group, 'ambience', 'the backed-off music job is not claimable yet');
    await q.complete(pool, second.id, null);

    const third = await claimMine();
    assert.equal(third.state, 'running');
    assert.equal(await q.requeueOrphans(pool) >= 1, true);
    const orphan = (await pool.query('SELECT state, attempts FROM audio_jobs WHERE id = $1', [third.id])).rows[0];
    assert.deepEqual(orphan, { state: 'queued', attempts: 0 }, 'orphaned running row re-queued with its attempt refunded');

    await pool.query("UPDATE audio_jobs SET attempts = $2 WHERE id = $1", [first.id, q.MAX_ATTEMPTS]);
    await pool.query("UPDATE audio_jobs SET state = 'running' WHERE id = $1", [first.id]);
    assert.equal(await q.fail(pool, first.id, 'still busy', { retryable: true }), 'failed', 'attempts exhausted → failed');
    // retryFailed is database-wide: foreign failed rows are put back after.
    const { result: requeued, foreignTouched } = await restoringForeignJobs(pool, `${tag}%`, ['failed'], () => q.retryFailed(pool));
    assert.equal(requeued - foreignTouched, 1, 'exactly this file\'s one failed row was re-queued');
    const retried = (await pool.query('SELECT state, attempts, not_before FROM audio_jobs WHERE id = $1', [first.id])).rows[0];
    assert.deepEqual(retried, { state: 'queued', attempts: 0, not_before: null });
    const foreign = (await pool.query('SELECT state, attempts, last_error FROM audio_jobs WHERE subject_key = $1', [`foreign-${tag}`])).rows[0];
    assert.deepEqual(foreign, { state: 'failed', attempts: 3, last_error: 'foreign failure' }, "another file's failed row is left failed");
  });
});

// retryFailed must not leave older failed duplicates for the same slot
// stuck: a slot that failed twice (e.g. an earlier bug re-enqueued it after
// the first failure rather than reusing the row) has two 'failed' rows once
// the second attempt also fails. Resurrecting BOTH would collide on
// audio_jobs_one_live_per_slot the instant the second flips to 'queued' --
// retryFailed must drop the older one(s) and keep only the newest.
test('audio job queue: retryFailed drops older failed duplicates for the same slot', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  const tag = `jobqdup-${process.pid}-${Date.now()}`;
  t.after(async () => {
    try { await pool.query('DELETE FROM audio_jobs WHERE subject_key IN ($1, $2)', [tag, `foreign-${tag}`]); }
    finally { await pool.end(); }
  });

  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, async () => {
    // A stand-in for ANOTHER file's failed row, as in the test above.
    await pool.query(
      `INSERT INTO audio_jobs (batch_id, subject_kind, subject_key, slot, clip_kind, drain_group, state, attempts, last_error)
       VALUES (gen_random_uuid(), 'world', $1, 'music', 'music', 'music', 'failed', 3, 'foreign failure')`,
      [`foreign-${tag}`],
    );
    const ins = async () => (await pool.query(
      `INSERT INTO audio_jobs (batch_id, subject_kind, subject_key, slot, clip_kind, drain_group, state)
       VALUES (gen_random_uuid(), 'world', $1, 'music', 'music', 'music', 'failed') RETURNING id`,
      [tag],
    )).rows[0].id;

    const older = await ins();
    const newer = await ins();
    // retryFailed is database-wide: foreign failed rows are put back after,
    // and only this file's share of the count is asserted on.
    const { result: requeued, foreignTouched } = await restoringForeignJobs(pool, tag, ['failed'], () => q.retryFailed(pool));
    assert.equal(requeued - foreignTouched, 1, 'only the newest duplicate is resurrected');

    const olderRow = (await pool.query('SELECT state FROM audio_jobs WHERE id = $1', [older])).rows[0];
    assert.equal(olderRow, undefined, 'the older failed duplicate was deleted, not resurrected');

    const newerRow = (await pool.query('SELECT state, attempts, not_before FROM audio_jobs WHERE id = $1', [newer])).rows[0];
    assert.deepEqual(newerRow, { state: 'queued', attempts: 0, not_before: null });
    const foreign = (await pool.query('SELECT state, attempts, last_error FROM audio_jobs WHERE subject_key = $1', [`foreign-${tag}`])).rows[0];
    assert.deepEqual(foreign, { state: 'failed', attempts: 3, last_error: 'foreign failure' }, "another file's failed row is left failed");
  });
});

// bigint comes back from pg as a string, hence the Number() wrap below.
test('audio job queue: enqueue carries seed, variants and hint through their casts', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  const tag = `jobqslots-${process.pid}-${Date.now()}`;
  t.after(async () => {
    try { await pool.query('DELETE FROM audio_jobs WHERE subject_key = $1', [tag]); }
    finally { await pool.end(); }
  });

  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, async () => {
    const r = await q.enqueue(pool, [
      {
        subject_kind: 'world', subject_key: tag, slot: 'music', clip_kind: 'music', seed: 123, variants: 2, hint: 'calm',
      },
    ], {});
    assert.equal(r.queued.length, 1);

    const row = (await pool.query('SELECT seed, variants, hint FROM audio_jobs WHERE subject_key = $1', [tag])).rows[0];
    assert.deepEqual([Number(row.seed), row.variants, row.hint], [123, 2, 'calm']);
  });
});

test('audio job queue: claimNext goes music, ambience, sfx, oldest first; release refunds', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  const tag = `jobqsfx-${process.pid}-${Date.now()}`;
  t.after(async () => {
    try { await pool.query('DELETE FROM audio_jobs WHERE subject_key LIKE $1', [`${tag}%`]); }
    finally { await pool.end(); }
  });

  assert.deepEqual(q.DRAIN_ORDER, ['music', 'ambience', 'sfx']);
  await assert.rejects(q.enqueue(pool, [{ subject_kind: 'world', subject_key: tag, slot: 'music', clip_kind: 'video' }]), /no drain group/);

  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, async () => {
    await parkingForeignQueued(pool, `${tag}%`, async () => {
      const job = (key, slot, clip) => ({ subject_kind: 'x', subject_key: `${tag}-${key}`, slot, clip_kind: clip });
      await q.enqueue(pool, [
        job('s1', 'hurt', 'sfx'), job('s2', 'death', 'sfx'), job('a', 'ambience', 'ambience'),
        job('m1', 'music', 'music'), job('m2', 'music', 'music'),
      ]);
      const claimed = [];
      for (;;) {
        const j = await q.claimNext(pool); // eslint-disable-line no-await-in-loop
        if (!j) break;
        assert.deepEqual([j.state, j.attempts, j.drain_group], ['running', 1, j.clip_kind]);
        claimed.push(j);
      }
      assert.deepEqual(claimed.map((j) => j.subject_key.slice(tag.length + 1)), ['m1', 'm2', 'a', 's1', 's2']);

      await q.release(pool, [claimed[3].id]);
      const back = (await pool.query('SELECT state, attempts, not_before FROM audio_jobs WHERE id = $1', [claimed[3].id])).rows[0];
      assert.deepEqual(back, { state: 'queued', attempts: 0, not_before: null });
      assert.equal((await q.claimNext(pool)).id, claimed[3].id, 'claimable at once');
    });
  });
});
