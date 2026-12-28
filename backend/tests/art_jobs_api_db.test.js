const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { Pool } = require('pg');
const { adminToken, withAuth } = require('./helpers/auth.js');
const { app, __setPool } = require('../src/index.js');
const queue = require('../src/services/artJobQueue.js');
const dispatcher = require('../src/services/artDispatcher.js');
const cs = require('../src/services/catalogSubjects.js');
const { getSetting } = require('../src/services/gameSettings.js');
const { withAdvisoryLock, ART_JOBS_LOCK_KEY } = require('./helpers/advisoryLock.js');

// SOMET-540. The admin surface SOMET-538's table will drive.
//
// A REAL pool, not a mock. Nearly everything these routes do is a database
// behaviour -- pagination over the live catalogue, the partial unique index
// refusing a duplicate enqueue, has_art coming from committed rows. A mocked
// pool would assert the SQL strings in index.js and prove nothing about any of
// that, which is the exact shape of test this repo keeps finding green over
// broken code.
const AUTH = ['Authorization', `Bearer ${adminToken()}`];
const DB_URL = process.env.TEST_DATABASE_URL
  || process.env.DATABASE_URL
  || 'postgres://user:password@localhost:15432/game_db';

function requireTestDb(t, why) {
  if (!process.env.TEST_DATABASE_URL) {
    const msg = `TEST_DATABASE_URL not set -- skipping to avoid mutating a real database (${why})`;
    if (process.env.CI) assert.fail(msg);
    t.skip(msg);
    return false;
  }
  return true;
}

async function freshPool(t) {
  const pool = new Pool({ connectionString: DB_URL, max: 6, connectionTimeoutMillis: 3000 });
  // The app gets a WRAPPED pool: guardPool forwards to whatever __setPool holds,
  // and the guard's `SELECT token_version, role FROM users` has no answer in a
  // scratch database. withAuth answers that one lookup and passes everything
  // else through to the real connection, so the routes still run real SQL.
  __setPool({ query: withAuth((sql, params) => pool.query(sql, params)) });
  t.after(async () => {
    // Not a blanket DELETE FROM art_jobs: t.after runs outside the advisory
    // lock, so it would wipe a peer file's in-flight jobs.
    dispatcher.__resetRun();
    await pool.end().catch(() => {});
  });
  return pool;
}

// Draws nothing, slowly: keeps a batch running while a request is made.
const slowImages = (ms) => ({
  concept: async () => 'x',
  make: () => new Promise((_, reject) => { setTimeout(() => reject(new Error('stub')), ms); }),
});

function lockedTest(name, body) {
  test(name, async (t) => {
    if (!requireTestDb(t, 'writes art_jobs')) return;
    const pool = await freshPool(t);
    await withAdvisoryLock(pool, ART_JOBS_LOCK_KEY, async () => {
      await pool.query('DELETE FROM art_jobs');
      dispatcher.__resetRun();
      try {
        await body(t, pool);
      } finally {
        await pool.query('DELETE FROM art_jobs').catch(() => {});
      }
    });
  });
}

// --- Listing --------------------------------------------------------------

lockedTest('GET /api/art-subjects pages the catalogue 100 at a time', async (t) => {
  const res = await request(app).get('/api/art-subjects/skill?page=1&per_page=100').set(...AUTH);
  assert.equal(res.status, 200);
  assert.equal(res.body.total, 300, 'all 300 class skills must be pageable');
  assert.equal(res.body.subjects.length, 100);
  assert.equal(res.body.page, 1);

  const p2 = await request(app).get('/api/art-subjects/skill?page=2&per_page=100').set(...AUTH);
  assert.equal(p2.body.subjects.length, 100);
  assert.notEqual(p2.body.subjects[0].key, res.body.subjects[0].key,
    'page 2 must be different subjects, or paging is decorative');

  const p4 = await request(app).get('/api/art-subjects/skill?page=4&per_page=100').set(...AUTH);
  assert.equal(p4.body.subjects.length, 0, 'past the end is empty, not an error');
});

lockedTest('GET /api/art-subjects exposes every character appearance as missing art',
  async (t, pool) => {
    // The precondition is CREATED, not assumed: on a database where the slots
    // already have art (any real one) "missing" is empty and this read 0 vs 30.
    // Cleared and restored INSIDE the lock -- the peers that write appearance
    // art (catalog_subjects_db, art_dispatcher_catalog_db) hold the same one.
    const { rows: original } = await pool.query(
      `SELECT entity_type_id, variant, image, updated_at FROM character_appearances`);
    await pool.query('UPDATE character_appearances SET image = NULL');
    try {
      const res = await request(app)
        .get('/api/art-subjects/character_appearance?missing_only=true&per_page=500')
        .set(...AUTH);
      assert.equal(res.status, 200);
      assert.equal(res.body.total, 30);
      assert.equal(res.body.subjects.length, 30);
      assert.ok(res.body.subjects.every((s) => (
        s.kind === 'character_appearance' && !s.has_art && s.takes_description
      )));
      assert.ok(res.body.subjects.some((s) => s.key === 'Warrior:1'));
      assert.ok(res.body.subjects.some((s) => s.key === 'Druid:5'));
    } finally {
      for (const r of original) {
        await pool.query(
          `UPDATE character_appearances SET image = $1, updated_at = $2
            WHERE entity_type_id = $3 AND variant = $4`,
          [r.image, r.updated_at, r.entity_type_id, r.variant],
        ).catch(() => {});
      }
    }
  });

// The response carries `row` internally -- the whole catalogue row. Shipping it
// would send the catalog twice on every page.
lockedTest('a page carries only the named fields, not the whole catalogue row', async (t) => {
  const res = await request(app).get('/api/art-subjects/item?per_page=1').set(...AUTH);
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.body.subjects[0]).sort(),
    ['base_prompt', 'has_art', 'image', 'job_error', 'job_state', 'key', 'kind',
      'name', 'render_mode', 'takes_description', 'updated_at']);
  assert.equal(res.body.subjects[0].row, undefined,
    'the catalogue row must never be shipped -- it doubles every page');
});

lockedTest('an unknown subject kind is a 400 that names the valid ones', async (t) => {
  const res = await request(app).get('/api/art-subjects/nonsense').set(...AUTH);
  assert.equal(res.status, 400);
  assert.deepEqual(res.body.kinds.sort(),
    ['character_appearance', 'entity', 'item', 'passive_label', 'skill', 'tile']);
});

// THE RESUME MECHANISM. A batch is resumable because the filter reads the
// catalog, so a subject generated an hour ago simply stops appearing -- no
// progress counter to drift.
lockedTest('missing_only drops a subject the moment it has art', async (t, pool) => {
  const before = await request(app)
    .get('/api/art-subjects/skill?missing_only=true&per_page=500').set(...AUTH);
  const target = before.body.subjects[0];
  assert.ok(target, 'expected at least one skill without art');

  // Cleaned up INSIDE the lock, not in t.after. t.after runs after the advisory
  // lock is released, so the row would outlive this file's exclusive window --
  // and a peer file asserting "this skill has no art" would see it and fail.
  // Measured: that is exactly what made art_dispatcher_catalog_db's
  // transparency test fail intermittently in full-suite runs.
  await cs.writeCatalogArt(pool, 'skill', target.key, 'zzTest/resume.png');
  try {
    const after = await request(app)
      .get('/api/art-subjects/skill?missing_only=true&per_page=500').set(...AUTH);
    assert.equal(after.body.total, before.body.total - 1);
    assert.ok(!after.body.subjects.some((s) => s.key === target.key),
      'a subject with art must leave the missing list, or a resumed batch redraws it');
  } finally {
    await pool.query('DELETE FROM catalog_art WHERE image = $1', ['zzTest/resume.png'])
      .catch(() => {});
  }
});

// --- Queueing -------------------------------------------------------------

lockedTest('POST /api/art-jobs queues a selection and reports what was already live',
  async (t, pool) => {
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 5).map((s) => s.key);

    const first = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ kind: 'skill', keys: keys.slice(0, 3) });
    assert.equal(first.status, 201);
    assert.equal(first.body.queued, 3);
    assert.equal(first.body.already_live, 0);

    // Overlapping selection -- two admins on overlapping pages, or a double
    // click. The index refuses the duplicates; the route says so plainly.
    const second = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ kind: 'skill', keys });
    assert.equal(second.body.requested, 5);
    assert.equal(second.body.queued, 2, 'only the genuinely new subjects');
    assert.equal(second.body.already_live, 3);

    const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
    assert.equal(rows[0].n, 5, 'a duplicate enqueue must not double the batch');
  });

lockedTest('queueing rejects an empty selection and an unknown kind', async (t, pool) => {
  const empty = await request(app).post('/api/art-jobs').set(...AUTH)
    .send({ kind: 'skill', keys: [] });
  assert.equal(empty.status, 400);

  const bad = await request(app).post('/api/art-jobs').set(...AUTH)
    .send({ kind: 'nonsense', keys: ['x'] });
  assert.equal(bad.status, 400);

});

lockedTest('GET /api/art-jobs reports the queue by state', async (t, pool) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 3).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));

  const res = await request(app).get('/api/art-jobs').set(...AUTH);
  assert.equal(res.status, 200);
  assert.equal(res.body.stats.queued, 3);
  assert.equal(res.body.run.running, false);

  // WHICH subjects, not merely how many. A count alone cannot tell an admin
  // whether the rows they queued off a filtered page are the rows they meant,
  // and the console renders exactly what this field says.
  assert.equal(res.body.queued.total, 3);
  assert.deepEqual(res.body.queued.rows.map((r) => r.subject_key), keys);
  assert.equal(res.body.queued.rows[0].subject_kind, 'skill');
  assert.equal(res.body.queued.backoff, 0);
});

// --- Dispatch -------------------------------------------------------------

// A second drain is not a speed-up: SKIP LOCKED keeps it safe, but two drains
// against one remote make the concurrency cap a lie.
lockedTest('a second dispatch while one runs is a 409, not a second drain',
  async (t, pool) => {
    // Real queued work, or the drain finds an empty queue and exits before the
    // request below is even sent -- which is what made the first version of
    // this test pass a 202 and prove nothing.
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 6).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));

    dispatcher.__resetRun();
    dispatcher.startDrain(pool, {
      images: slowImages(400),
      concurrency: 1,
    });
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });

    const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
      .send({});
    assert.equal(res.status, 409);
    assert.equal(res.body.run.running, true);
  });

lockedTest('starting with nothing queued says so', async () => {
  const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH).send({});
  assert.equal(res.status, 400);
  assert.match(res.body.error, /nothing is queued/);
});

lockedTest('stop is idempotent and answers honestly when nothing is running', async (t) => {
  dispatcher.__resetRun();
  const res = await request(app).post('/api/art-jobs/stop').set(...AUTH).send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.stopping, false, 'stopping nothing must not claim it stopped something');
});

// --- Stale rescue ---------------------------------------------------------

lockedTest('requeue-stale rescues a job whose worker died, and spares a live one',
  async (t, pool) => {
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 2).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));
    await queue.claim(pool, 2);

    const live = await request(app).post('/api/art-jobs/requeue-stale').set(...AUTH)
      .send({ older_than_ms: 3600000 });
    assert.equal(live.body.requeued, 0, 'a freshly claimed job must not be taken from a live worker');

    await pool.query("UPDATE art_jobs SET claimed_at = now() - interval '2 hours'");
    const dead = await request(app).post('/api/art-jobs/requeue-stale').set(...AUTH)
      .send({ older_than_ms: 3600000 });
    assert.equal(dead.body.requeued, 2);
    assert.equal(dead.body.stats.queued, 2);
  });

// THE DEFECT THIS FIXES. The console told the admin "press Rescue stranded
// jobs" and the button answered "No stranded jobs" for a full hour, because the
// route's fallback threshold was 3600000ms regardless of whether anything was
// draining. A claimed row can only legitimately be in progress if a drain owns
// it, and no drain was running -- there was nothing to protect.
lockedTest('rescues a claimed job promptly when NO drain owns it', async (t, pool) => {
  dispatcher.__resetRun();                       // nothing is draining
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 2).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));
  await queue.claim(pool, 2);
  // Twenty minutes: far short of the old hour, and the exact age at which the
  // live page reported ten unrecoverable rows.
  await pool.query("UPDATE art_jobs SET claimed_at = now() - interval '20 minutes'");

  const res = await request(app).post('/api/art-jobs/requeue-stale').set(...AUTH).send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.requeued, 2, 'an abandoned claim must be recoverable without waiting an hour');
  assert.equal(res.body.drain_running, false);
  assert.equal(res.body.stats.queued, 2);
});

// The other half of the same rule, and the reason it is not simply "always 60s":
// a slow subject on a cold pipeline must not be yanked out from under the
// worker that is still generating it.
//
// Driven through a REAL startDrain with a generate that hangs, as the dispatch
// case above is. A fake "pretend it is running" flag would assert the flag.
lockedTest('leaves a claimed job alone while a drain IS running', async (t, pool) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));
  // Two abandoned-looking claims, backdated well past the no-drain threshold.
  const old = await queue.claim(pool, 2);
  await pool.query('UPDATE art_jobs SET claimed_at = now() - $1::interval WHERE id = ANY($2)',
    ['20 minutes', old.map((r) => r.id)]);

  dispatcher.__resetRun();
  // Real work left for it, or the drain finds an empty queue and exits before
  // the request lands -- the trap the dispatch case documents above.
  dispatcher.startDrain(pool, {
    images: slowImages(1500),
    concurrency: 1,
  });
  t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });

  const res = await request(app).post('/api/art-jobs/requeue-stale').set(...AUTH).send({});
  assert.equal(res.body.drain_running, true, 'precondition: the drain must actually be running');
  assert.equal(res.body.requeued, 0, '20 minutes is not stale while a worker may still hold it');
  assert.ok(res.body.claimed >= 2, 'the count is reported so the UI can explain the refusal');
});

// --- Clearing the queue ---------------------------------------------------

lockedTest('clear removes pending work and KEEPS the record of what happened',
  async (t, pool) => {
    dispatcher.__resetRun();
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));
    const [a, b] = await queue.claim(pool, 2);      // 2 claimed, 2 still queued
    await queue.complete(pool, a.id);               // one done
    await pool.query("UPDATE art_jobs SET state = 'failed', attempts = 3 WHERE id = $1", [b.id]);

    const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({});
    assert.equal(res.status, 200);
    assert.equal(res.body.cleared, 2, 'only the two still queued are pending work');

    // THE PART THAT MATTERS. The failures panel is built from these rows; a
    // "clear all" that emptied them would silently delete the only view that
    // explains a bad batch.
    const { rows } = await pool.query(
      'SELECT state, count(*)::int n FROM art_jobs GROUP BY state ORDER BY state');
    assert.deepEqual(rows, [{ state: 'done', n: 1 }, { state: 'failed', n: 1 }]);
  });

lockedTest('clear also takes claimed rows that no drain owns', async (t, pool) => {
  dispatcher.__resetRun();
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 3).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));
  await queue.claim(pool, 2);

  const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({});
  assert.equal(res.body.cleared, 3);
  assert.equal(res.body.claimed, 2, 'the claimed ones are counted separately, because they cost attempts');
  assert.equal(res.body.stats.queued, undefined, 'nothing pending may survive');
});

lockedTest('clear is REFUSED while a batch is running', async (t, pool) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })));

  dispatcher.__resetRun();
  dispatcher.startDrain(pool, {
    images: slowImages(1500),
    concurrency: 1,
  });
  t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });

  const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({});
  assert.equal(res.status, 409);
  assert.match(res.body.error, /Stop/, 'the refusal must name the fix');

  // Counted across every state: the drain has claimed some of them by now, so
  // scoping this to `queued` would pass even if the claimed rows were deleted.
  const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
  assert.equal(rows[0].n, 4, 'a refused clear must delete nothing');
});

// --- The guard ------------------------------------------------------------

test('every art route is behind the admin guard', async (t) => {
  for (const [method, path] of [
    ['get', '/api/art-subjects/skill'], ['get', '/api/art-jobs'],
    ['post', '/api/art-jobs'], ['post', '/api/art-jobs/dispatch'],
    ['post', '/api/art-jobs/stop'], ['post', '/api/art-jobs/requeue-stale'],
    ['post', '/api/art-jobs/clear'],
  ]) {
    const res = await request(app)[method](path).send({});
    assert.ok(res.status === 401 || res.status === 403,
      `${method.toUpperCase()} ${path} answered ${res.status} without a token`);
  }
});

// --- SOMET-544: requeue is scoped by CAUSE, and refuses pointless retries ---
//
// The rule is enforced SERVER-SIDE on purpose. Hiding the button would leave
// it unenforced for anything calling the API directly, and the reason it must
// not be retried is a property of the data model (seedFor derives the seed
// from the subject), not of the UI.
lockedTest('a plain requeue of a content failure is refused, with the reason', async (t, pool) => {
  const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_content' }]);
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='The picture is only 3.0% transparent; the background was not removed'
      WHERE id=$1`, [job.id],
  );

  const refused = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'content_unkeyed' });
  assert.equal(refused.status, 409, 'a retry that cannot work must be refused, not accepted');
  assert.match(refused.body.error, /same image/i, 'and it must say WHY');
  assert.equal(refused.body.action, 'reseed');

  const still = await pool.query('SELECT state FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(still.rows[0].state, 'failed', 'the refusal must not have queued it anyway');

  // The same call WITH reseed is allowed, and must change the seed -- a
  // requeue that kept the seed would be the refused operation wearing a flag.
  const before = await pool.query('SELECT seed FROM art_jobs WHERE id=$1', [job.id]);
  const ok = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'content_unkeyed', reseed: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.requeued, 1);
  const after = await pool.query('SELECT state, seed FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(after.rows[0].state, 'queued');
  assert.notEqual(String(after.rows[0].seed), String(before.rows[0].seed),
    'reseed must actually change the seed, or the retry reproduces the same image');
});

lockedTest('a service outage requeues plainly, keeping its seed', async (t, pool) => {
  const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_prov' }]);
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='Forge Assets did not answer. Is the asset computer on?'
      WHERE id=$1`, [job.id],
  );
  const before = await pool.query('SELECT seed FROM art_jobs WHERE id=$1', [job.id]);
  const res = await request(app).post('/api/art-jobs/requeue').set(...AUTH)
    .send({ kind: 'unreachable' });
  assert.equal(res.status, 200);
  assert.equal(res.body.requeued, 1);
  const after = await pool.query('SELECT state, attempts, seed FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(after.rows[0].state, 'queued');
  assert.equal(after.rows[0].attempts, 0, 'an outage should not count against the subject');
  assert.equal(String(after.rows[0].seed), String(before.rows[0].seed),
    'an outage keeps its seed -- the image was never the problem');
});

// "A retry cannot fix this" holds only while the request is unchanged. The failure is
// produced through the real runOne, so the recorded history is what a real failure writes.
// ITEMS, from the END of the catalogue. describe_subjects_db.test.js writes
// descriptions onto REAL skill subjects while this file runs, and a
// description written after a subject failed is -- correctly -- a change, so a
// skill here read "changed" in a full-suite run and passed alone.
async function quietItems(pool, n) {
  return (await cs.SUBJECTS.item.list(pool)).slice(-n);
}

const CUTOUT_ERR = 'The picture is only 3.0% transparent; the background was not removed';

async function failThroughRunOne(pool, subjectKey) {
  const [job] = await queue.enqueue(pool, [{ kind: 'item', key: subjectKey }]);
  const out = await dispatcher.runOne(pool, job, {
    images: {
      concept: () => getSetting(pool, 'forge_concept'),
      make: async () => { throw new Error(CUTOUT_ERR); },
    },
  });
  assert.equal(out.ok, false, 'setup: the stubbed drawing must fail');
  await pool.query("UPDATE art_jobs SET state='failed', attempts=3 WHERE id=$1", [job.id]);
  return job;
}

lockedTest('after a content failure only a subject whose request changed is requeued, with its seed',
  async (t, pool) => {
    const [a, b] = await quietItems(pool, 2);
    const changed = await failThroughRunOne(pool, a.key);
    const same = await failThroughRunOne(pool, b.key);
    const requeue = () => request(app).post('/api/art-jobs/requeue').set(...AUTH).send({ kind: 'content_unkeyed' });
    try {
      assert.equal((await requeue()).status, 409, 'nothing changed: the same picture would come back');

      await pool.query("UPDATE art_generations SET composed_prompt = 'an older wording' WHERE art_job_id = $1", [changed.id]);
      const res = await requeue();
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.deepEqual([res.body.requeued, res.body.unchanged, res.body.reseeded], [1, 1, false]);
      const { rows } = await pool.query('SELECT state, seed FROM art_jobs WHERE id = ANY($1::bigint[]) ORDER BY id', [[changed.id, same.id]]);
      assert.deepEqual(rows.map((r) => r.state), ['queued', 'failed']);
      assert.equal(String(rows[0].seed), String(changed.seed));
    } finally {
      await pool.query('DELETE FROM art_generations WHERE art_job_id = ANY($1::bigint[])', [[changed.id, same.id]]);
    }
  });

// SOMET-595. Every failed retry leaves its own row, so one subject can hold
// several failed rows. Requeueing them all tripped art_jobs_one_live_per_subject
// on the second: a 500 halfway through, the earlier rows already requeued.
lockedTest('a subject with several failed rows is requeued ONCE, from its newest row',
  async (t, pool) => {
    const err = 'The picture is only 3.0% transparent; the background was not removed';
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_dup' }]);
      // eslint-disable-next-line no-await-in-loop
      await pool.query(
        `UPDATE art_jobs SET state='failed', attempts=3, last_error=$2,
            updated_at = now() - make_interval(mins => $3) WHERE id=$1`, [job.id, err, 10 - i]);
      ids.push(job.id);
    }
    const [other] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_single' }]);
    await pool.query(`UPDATE art_jobs SET state='failed', attempts=3, last_error=$2 WHERE id=$1`,
      [other.id, err]);

    const res = await request(app).post('/api/art-jobs/requeue').set(...AUTH)
      .send({ kind: 'content_unkeyed', reseed: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.requeued, 2, 'one per subject');
    const { rows } = await pool.query(
      "SELECT id, state FROM art_jobs WHERE subject_key = 'rq_dup' ORDER BY id");
    assert.deepEqual(rows.map((r) => r.state), ['failed', 'failed', 'queued'],
      'the NEWEST row is the one requeued; the older two stay as history');
    assert.equal(rows[2].id, ids[2]);
  });

// SOMET-551. A failed row whose subject already has a live job is SUPERSEDED.
//
// Requeueing one violates art_jobs_one_live_per_subject, and the endpoint
// answered 500 -- measured on the dev database with all five failed subjects
// in exactly that state. A crash is the wrong answer to "nothing to do".
lockedTest('a superseded failure is reported, not crashed on', async (t, pool) => {
  const SUBJ = { kind: 'skill', key: 'rq_superseded' };
  const [job] = await queue.enqueue(pool, [SUBJ]);
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='Forge Assets did not answer. Is the asset computer on?'
      WHERE id=$1`, [job.id],
  );
  // A second, live job for the SAME subject -- the state the dev database was
  // actually in, and the one the partial unique index exists to allow.
  const [live] = await queue.enqueue(pool, [SUBJ]);
  assert.ok(live, 'setup: a live job for the same subject must be creatable');

  const res = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'unreachable' });

  assert.equal(res.status, 200, 'a superseded failure must not 500');
  assert.equal(res.body.requeued, 0);
  assert.equal(res.body.already_queued, 1,
    'and must SAY why nothing was requeued, or "0 requeued" reads as a bug');

  const after = await pool.query('SELECT state FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(after.rows[0].state, 'failed',
    'the superseded row stays as the record of why it failed');
});

// --- SOMET-552: a description knows what the catalogue said ----------------
//
// The batch pass records the catalogue phrase it wrote from. A description
// typed in the console has to record it too, or half the descriptions in the
// database can never be told stale from fresh -- and the console's is the half
// a person cared enough to write by hand.
lockedTest('a hand-written description records the catalogue phrase it replaced',
  async (t, pool) => {
    const KEY = 'war_crushing_blow';
    await pool.query(
      "DELETE FROM art_prompt_descriptions WHERE subject_kind='skill' AND subject_key=$1", [KEY],
    );
    try {
      const post = await request(app).post(`/api/art-subjects/skill/${KEY}/description`)
        .set(...AUTH).send({ text: 'heavy war axe with a chipped blade' });
      assert.equal(post.status, 201);

      const { rows } = await pool.query(
        `SELECT text, source_prompt FROM art_prompt_descriptions
          WHERE subject_kind='skill' AND subject_key=$1 AND active`, [KEY],
      );
      const subject = (await cs.registryFor('skill').list(pool)).find((s) => s.key === KEY);
      assert.equal(rows[0].source_prompt, subject.basePrompt,
        'without this the description can never be told stale from fresh');

      const get = await request(app).get(`/api/art-subjects/skill/${KEY}/description`).set(...AUTH);
      assert.equal(get.body.stale, false);
      assert.equal(get.body.catalogPrompt, subject.basePrompt,
        'the console has to be able to show what it is being compared against');

      // Now move the catalogue out from under it, which is the whole risk:
      // the description stays in force and the console says so.
      await pool.query(
        `UPDATE art_prompt_descriptions SET source_prompt = 'something else entirely'
          WHERE subject_kind='skill' AND subject_key=$1 AND active`, [KEY],
      );
      const drifted = await request(app)
        .get(`/api/art-subjects/skill/${KEY}/description`).set(...AUTH);
      assert.equal(drifted.body.stale, true);
      assert.equal(drifted.body.active.text, 'heavy war axe with a chipped blade',
        'stale means flagged, not withdrawn');
    } finally {
      await pool.query(
        "DELETE FROM art_prompt_descriptions WHERE subject_kind='skill' AND subject_key=$1", [KEY],
      ).catch(() => {});
    }
  });

lockedTest('a description for a subject that is not in the catalogue is refused',
  async (t) => {
    const res = await request(app).post('/api/art-subjects/skill/not_a_real_skill/description')
      .set(...AUTH).send({ text: 'anything' });
    assert.equal(res.status, 404,
      'storing one would create a description nothing can ever use');
  });

// SOMET-553. Which kinds take a written description is a SERVER rule, and the
// console greys its editor out from this field rather than deciding for
// itself. If the two ever disagree, the console offers an editor whose Save
// the server answers with a 409.
lockedTest('the listing says which kinds take a description, and it matches the route',
  async (t) => {
    for (const [kind, expected] of [['skill', true], ['item', true],
      ['passive_label', true], ['entity', true], ['character_appearance', true], ['tile', true]]) {
      // eslint-disable-next-line no-await-in-loop
      const res = await request(app).get(`/api/art-subjects/${kind}?per_page=1`).set(...AUTH);
      assert.equal(res.status, 200);
      const row = res.body.subjects[0];
      assert.equal(row.takes_description, expected, `${kind} listing`);

      // The route is the authority; the flag has to agree with it. Since
      // SOMET-682 every kind takes one -- a tile's replaces its biome base.
      // eslint-disable-next-line no-await-in-loop
      const post = await request(app)
        .post(`/api/art-subjects/${kind}/${encodeURIComponent(row.key)}/description`)
        .set(...AUTH).send({ text: 'a probe that is rolled back below' });
      assert.equal(post.status !== 409, expected,
        `${kind}: the listing flag and the route disagree`);
      if (post.status === 201) {
        // eslint-disable-next-line no-await-in-loop
        await request(app)
          .delete(`/api/art-subjects/${kind}/${encodeURIComponent(row.key)}/description`)
          .set(...AUTH);
      }
    }
  });

// SOMET-601. A failed row whose subject has SINCE succeeded is history, not an
// outstanding failure. The panel listed 82 of them on the dev DB, every one
// already drawn, and a reseed of that group would have drawn over good art.
lockedTest('a failure its subject has since recovered from is neither listed nor requeued',
  async (t, pool) => {
    const err = 'The picture is only 24.6% transparent; the background was not removed, so it would show as a square.';
    const [old] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_recovered' }]);
    await pool.query(`UPDATE art_jobs SET state='failed', attempts=3, last_error=$2,
        updated_at = now() - interval '10 minutes' WHERE id=$1`, [old.id, err]);
    const [win] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_recovered' }]);
    await pool.query("UPDATE art_jobs SET state='done' WHERE id=$1", [win.id]);
    // A control that has NOT recovered, so an empty answer cannot pass by accident.
    const [open] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_still_failed' }]);
    await pool.query(`UPDATE art_jobs SET state='failed', attempts=3, last_error=$2 WHERE id=$1`,
      [open.id, err]);

    const list = await request(app).get('/api/art-jobs').set(...AUTH);
    assert.equal(list.status, 200);
    const keys = list.body.failures.flatMap((g) => g.subjects.map((x) => x.key));
    assert.deepEqual(keys, ['rq_still_failed'], 'only the outstanding failure is listed');

    const res = await request(app).post('/api/art-jobs/requeue').set(...AUTH)
      .send({ kind: 'content_unkeyed', reseed: true });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.requeued, 1);
    const { rows } = await pool.query(
      "SELECT subject_key, state FROM art_jobs WHERE id IN ($1, $2) ORDER BY subject_key",
      [old.id, open.id]);
    assert.deepEqual(rows, [
      { subject_key: 'rq_recovered', state: 'failed' },
      { subject_key: 'rq_still_failed', state: 'queued' },
    ], 'the recovered subject must not be queued to draw over its art');
  });

