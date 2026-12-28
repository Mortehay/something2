// The art queue's worker, on a real Postgres. Only the drawing itself is a stub.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const queue = require('../src/services/artJobQueue.js');
const cs = require('../src/services/catalogSubjects.js');
const dispatcher = require('../src/services/artDispatcher.js');
const { withAdvisoryLock, ART_JOBS_LOCK_KEY } = require('./helpers/advisoryLock.js');
const { privateTestDb } = require('./helpers/privateTestDb.js');

const { dispatch } = dispatcher;
const { url: DB_URL, skip } = privateTestDb();
const pool = DB_URL ? new Pool({ connectionString: DB_URL, max: 6 }) : null;
test.after(async () => { if (pool) await pool.end(); });

const AWAY = 'Forge Assets did not answer. Is the asset computer on?';
const written = [];
// Subjects of a made-up kind, so nothing real is drawn over.
const SUBJECTS = {
  registryFor: (kind) => (kind === 'zz' ? {
    generationKind: 'object',
    list: async () => Array.from({ length: 100 }, (_, i) => ({ kind, key: `s${i}`, name: `S ${i}`, basePrompt: `a thing ${i}` })),
    write: async (_db, key, image) => { written.push([key, image]); },
  } : null),
  takesDescription: () => true,
};
const S = (n) => ({ kind: 'zz', key: `s${n}` });
const drawing = (make = async () => ({ image_key: 'k' })) => ({ concept: async () => 'a-style', make });
const failing = (message) => drawing(async () => { throw new Error(message); });
const states = async () => (await pool.query('SELECT subject_key, state, attempts, last_error FROM art_jobs ORDER BY id')).rows;

function queueTest(name, body) {
  test(name, { skip }, () => withAdvisoryLock(pool, ART_JOBS_LOCK_KEY, async () => {
    await pool.query('DELETE FROM art_jobs');
    dispatcher.__resetRun();
    written.length = 0;
    try {
      await body();
    } finally {
      dispatcher.__resetRun();
      await pool.query('DELETE FROM art_jobs');
      await pool.query("DELETE FROM art_generations WHERE subject_kind = 'zz'");
    }
  }));
}

async function withEnv(vars, body) {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  Object.assign(process.env, vars);
  try { await body(); } finally {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function drained() {
  for (let i = 0; i < 200 && dispatcher.runStatus().running; i += 1) await sleep(25);
  const status = dispatcher.runStatus();
  assert.equal(status.running, false, 'the batch must have ended');
  return status;
}
const start = (opts) => dispatcher.startDrain(pool, { subjects: SUBJECTS, limit: 5, ...opts });

queueTest('a drawn job is done, its subject gets the picture, and the history says what was sent', async () => {
  const [job] = await queue.enqueue(pool, [S(1)]);
  const asked = [];
  const out = await dispatch(pool, { subjects: SUBJECTS, images: drawing(async (spec) => { asked.push(spec); return { image_key: 'new.png' }; }) });
  assert.deepEqual([out.claimed, out.done, out.failed], [1, 1, 0]);
  assert.deepEqual(written, [['s1', 'new.png']]);
  assert.equal((await states())[0].state, 'done');
  assert.deepEqual([asked[0].purpose, asked[0].ref, asked[0].args.seed], ['art', String(job.id), Number(job.seed)]);
  const { rows: [h] } = await pool.query('SELECT * FROM art_generations WHERE art_job_id = $1', [job.id]);
  assert.deepEqual([h.outcome, h.image_key, h.composed_prompt, h.params.concept, h.model],
    ['done', 'new.png', asked[0].args.prompt, 'a-style', 'forge-assets']);
});

queueTest('a service that is away costs no attempt, and the reason is kept', async () => {
  const [job] = await queue.enqueue(pool, [S(1)]);
  await dispatch(pool, { subjects: SUBJECTS, images: failing(AWAY) });
  const [row] = await states();
  assert.deepEqual([row.state, row.attempts, row.last_error], ['queued', 0, AWAY]);
  const { rows: [h] } = await pool.query('SELECT outcome, error FROM art_generations WHERE art_job_id = $1', [job.id]);
  assert.deepEqual(h, { outcome: 'failed', error: AWAY });
});

queueTest('a job that keeps failing ends instead of cycling for ever', async () => {
  await queue.enqueue(pool, [S(1)]);
  for (let i = 0; i < queue.MAX_FAULT_REFUNDS() + queue.MAX_ATTEMPTS(); i += 1) {
    await pool.query("UPDATE art_jobs SET not_before = NULL WHERE state = 'queued'");
    await dispatch(pool, { subjects: SUBJECTS, images: failing('nope') });
  }
  assert.equal((await states())[0].state, 'failed');
  assert.equal((await dispatch(pool, { subjects: SUBJECTS, images: drawing() })).claimed, 0);
});

queueTest('one failure does not stop the others, and nothing is left claimed', async () => {
  await queue.enqueue(pool, [S(1), { kind: 'gone', key: 'x' }, { kind: 'zz', key: 'not-listed' }, S(2)]);
  let n = 0;
  const out = await dispatch(pool, {
    subjects: SUBJECTS, images: drawing(async () => { n += 1; if (n === 1) throw new Error('boom'); return { image_key: 'k' }; }),
  });
  assert.deepEqual([out.claimed, out.done, out.failed], [4, 1, 3]);
  const rows = await states();
  assert.deepEqual(rows.map((r) => r.state), ['queued', 'queued', 'queued', 'done']);
  assert.match(rows[1].last_error, /unknown subject kind/);
  assert.match(rows[2].last_error, /no longer in the catalogue/);
});

queueTest('a picture that cannot be written to its subject is a failure that says so', async () => {
  await queue.enqueue(pool, [S(1)]);
  const broken = { ...SUBJECTS, registryFor: (k) => ({ ...SUBJECTS.registryFor(k), write: async () => { throw new Error('no row'); } }) };
  await dispatch(pool, { subjects: broken, images: drawing() });
  assert.match((await states())[0].last_error, /image k was generated but could not be recorded: no row/);
});

queueTest('concurrency is real and capped', async () => {
  await queue.enqueue(pool, Array.from({ length: 12 }, (_, i) => S(i)));
  let now = 0; let peak = 0;
  const out = await dispatch(pool, {
    subjects: SUBJECTS, limit: 12, concurrency: 4,
    images: drawing(async () => { now += 1; peak = Math.max(peak, now); await sleep(20); now -= 1; return { image_key: 'k' }; }),
  });
  assert.equal(out.done, 12);
  assert.ok(peak > 1 && peak <= 4, `peak ${peak}`);
});

queueTest('real subjects get their picture where the game reads it', async () => {
  const [item] = await cs.SUBJECTS.item.list(pool);
  const [hero] = await cs.SUBJECTS.character_appearance.list(pool);
  const { rows: [box] } = await pool.query("SELECT * FROM entity_types WHERE render_mode = 'rect' ORDER BY name LIMIT 1");
  const { rows: [icon] } = await pool.query('SELECT icon FROM item_types WHERE name = $1', [item.key]);
  const { rows: [look] } = await pool.query('SELECT image, render_mode, sprite FROM character_appearances WHERE entity_type_id = $1 AND variant = $2',
    [hero.row.entity_type_id, hero.row.variant]);
  try {
    const jobs = await queue.enqueue(pool, [{ kind: 'item', key: item.key }, { kind: 'character_appearance', key: hero.key },
      ...(box ? [{ kind: 'entity', key: box.name }] : [])]);
    const out = await dispatch(pool, { images: drawing(async (spec) => ({ image_key: `zz/${spec.ref}.png` })) });
    assert.equal(out.done, jobs.length, JSON.stringify(out.results));
    const { rows: [i] } = await pool.query('SELECT icon FROM item_types WHERE name = $1', [item.key]);
    assert.equal(i.icon, `zz/${jobs[0].id}.png`);
    const { rows: [h] } = await pool.query('SELECT image, render_mode, sprite FROM character_appearances WHERE entity_type_id = $1 AND variant = $2',
      [hero.row.entity_type_id, hero.row.variant]);
    assert.deepEqual(h, { image: `zz/${jobs[1].id}.png`, render_mode: 'static', sprite: null });
    if (box) {
      const { rows: [e] } = await pool.query('SELECT image, render_mode FROM entity_types WHERE name = $1', [box.name]);
      assert.deepEqual(e, { image: `zz/${jobs[2].id}.png`, render_mode: 'static' }, 'a colour box given art stops being one');
    }
  } finally {
    await pool.query('UPDATE item_types SET icon = $1 WHERE name = $2', [icon.icon, item.key]);
    await pool.query('UPDATE character_appearances SET image = $1, render_mode = $2, sprite = $3 WHERE entity_type_id = $4 AND variant = $5',
      [look.image, look.render_mode, look.sprite, hero.row.entity_type_id, hero.row.variant]);
    if (box) await pool.query('UPDATE entity_types SET image = $1, render_mode = $2 WHERE id = $3', [box.image, box.render_mode, box.id]);
    await pool.query("DELETE FROM art_generations WHERE image_key LIKE 'zz/%'");
  }
});

queueTest('several different subjects failing in a row stop the batch, with what to do', async () => {
  await queue.enqueue(pool, Array.from({ length: 8 }, (_, i) => S(i)));
  let calls = 0;
  start({ images: drawing(async () => { calls += 1; throw new Error('Forge Assets refused our token.'); }) });
  const end = await drained();
  assert.equal(calls, 3, 'stopped at the threshold, not at the end of the claim');
  assert.match(end.error, /3 different subjects/);
  assert.match(end.error, /FORGE_ASSETS_TOKEN/);
  const rows = await states();
  assert.ok(rows.every((r) => r.state === 'queued' && r.attempts === 0), JSON.stringify(rows));
});

queueTest('bad pictures do not look like a dead service', async () => {
  await queue.enqueue(pool, Array.from({ length: 5 }, (_, i) => S(i)));
  await withEnv({ ART_JOB_MAX_ATTEMPTS: '1' }, async () => {
    start({ images: failing('Forge Assets found a problem in the picture: cut off') });
    const end = await drained();
    assert.deepEqual([end.error, end.failed, end.done], [null, 5, 0]);
  });
});

queueTest('Stop finishes the subject in flight and gives the rest back untouched', async () => {
  await queue.enqueue(pool, [1, 2, 3, 4, 5].map(S));
  let calls = 0;
  start({ images: drawing(async () => { calls += 1; assert.equal(dispatcher.stopDrain(), true); return { image_key: 'k' }; }) });
  assert.throws(() => start({ images: drawing() }), { code: 'ALREADY_RUNNING' });
  const end = await drained();
  assert.deepEqual([calls, end.done], [1, 1]);
  assert.deepEqual((await states()).map((r) => [r.state, r.attempts]), [['done', 1], ...Array(4).fill(['queued', 0])]);
});

queueTest('a forgotten batch claims nothing queued later', async () => {
  await queue.enqueue(pool, [S(1)]);
  let release; let calls = 0;
  const gate = new Promise((r) => { release = r; });
  start({ images: drawing(async () => { calls += 1; await gate; return { image_key: 'k' }; }), limit: 1 });
  while (!calls) await sleep(10);
  dispatcher.__resetRun();
  await queue.enqueue(pool, [S(2)]);
  release();
  await sleep(700);
  assert.equal(calls, 1);
  assert.equal((await states())[1].state, 'queued');
});

queueTest('a retry that succeeds is not counted as failed, and the batch waits for it', async () => {
  await withEnv({ ART_JOB_RETRY_BASE_MS: '50' }, async () => {
    await queue.enqueue(pool, [S(1)]);
    let calls = 0;
    start({ images: drawing(async () => { calls += 1; if (calls === 1) throw new Error(AWAY); return { image_key: 'k' }; }) });
    const end = await drained();
    assert.deepEqual([calls, end.done, end.failed, end.waiting_until], [2, 1, 0, null]);
  });
});

queueTest('prompts are written before any picture, and a busy writer is retried', async () => {
  await withEnv({ ART_JOB_RETRY_BASE_MS: '50' }, async () => {
    await queue.enqueue(pool, [S(1), S(2)], { forcePrompt: true });
    const order = [];
    let n = 0;
    start({
      images: drawing(async (spec) => { order.push(`draw ${spec.label}`); return { image_key: 'k' }; }),
      writePromptForJob: async (_db, job) => {
        n += 1;
        if (n === 1) throw Object.assign(new Error('busy'), { busy: true });
        order.push(`write ${job.subject_key}`);
      },
    });
    const end = await drained();
    assert.deepEqual(order.slice(0, 2).sort(), ['write s1', 'write s2']);
    assert.deepEqual(order.slice(2), ['draw S 1', 'draw S 2']);
    assert.deepEqual([end.prompts_written, end.done, end.failed], [2, 2, 0]);
  });
});

queueTest('a prompt that cannot be written fails the job without drawing it', async () => {
  await withEnv({ ART_JOB_MAX_ATTEMPTS: '1' }, async () => {
    await queue.enqueue(pool, [S(1)], { forcePrompt: true });
    start({ images: drawing(async () => assert.fail('must not draw')), writePromptForJob: async () => { throw new Error('no text'); } });
    const end = await drained();
    assert.deepEqual([end.failed, end.done, (await states())[0].state], [1, 0, 'failed']);
  });
});

queueTest('a failed job is worth a plain retry only when it would send something else', async () => {
  const [job] = await queue.enqueue(pool, [S(1)]);
  await dispatch(pool, { subjects: SUBJECTS, images: failing('The picture is only 3.0% transparent') });
  const ask = (concept, subjects = SUBJECTS) => dispatcher.requestChangedSinceFailure(pool, job, { subjects, concept });
  assert.equal(await ask('a-style'), false);
  assert.equal(await ask('another-style'), true);
  assert.equal(await ask('a-style', { registryFor: () => null }), false, 'cannot tell is not "changed"');
  await pool.query("UPDATE art_generations SET params = '{}' WHERE art_job_id = $1", [job.id]);
  assert.equal(await ask('a-style'), true, 'drawn by a generator that is gone');
});

test('the subject list of a kind is read once per batch, and again after a failed read', async () => {
  let reads = 0;
  const get = dispatcher.subjectResolver({}, {
    registryFor: (k) => (k === 'zz' ? { list: async () => { reads += 1; if (reads === 1) throw new Error('db'); return [{ key: 'a' }]; } } : null),
  });
  await assert.rejects(get('zz', 'a'), /db/);
  await Promise.all([get('zz', 'a'), get('zz', 'b')]);
  assert.equal(reads, 2);
  await assert.rejects(get('nope', 'a'), /unknown subject kind/);
});

test('a regenerated description is stored with the text it replaced', async () => {
  const stored = [];
  await dispatcher.writePromptForJob({}, { subject_kind: 'zz', subject_key: 's2' }, {
    subjects: SUBJECTS,
    describer: { describeSubject: async (_db, s, o) => ({ text: `${s.key} ${o.length}`, model: 'm' }) },
    descriptionStore: { replace: async (_db, ...a) => stored.push(a) },
  });
  assert.deepEqual(stored, [['zz', 's2', { text: 's2 medium', length: 'medium', model: 'm', sourcePrompt: 'a thing 2' }]]);
});
