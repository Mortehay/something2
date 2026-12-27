const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { Pool } = require('pg');
const { adminToken, withAuth } = require('./helpers/auth.js');
const { app, __setPool } = require('../src/index.js');
const queue = require('../src/services/artJobQueue.js');
const dispatcher = require('../src/services/artDispatcher.js');
const cs = require('../src/services/catalogSubjects.js');
const remote = require('../src/services/remoteImageProvider.js');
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

// Scratch providers a test creates beyond freshPool's own. freshPool's t.after
// deletes them BEFORE it ends the pool: a t.after registered later by the test
// itself runs after the pool is gone, fails silently and leaks the row.
const extraProviders = new Set();

async function freshPool(t) {
  const pool = new Pool({ connectionString: DB_URL, max: 6, connectionTimeoutMillis: 3000 });
  const { rows } = await pool.query(
    `INSERT INTO ai_providers (name, base_url, request_template, model)
     VALUES ($1, 'http://stub.invalid/sdapi/v1/txt2img',
             '{"width":1024,"height":1024,"prompt":"{{prompt}}"}'::jsonb, 'stub')
     RETURNING id`,
    [`zzTestApiProvider ${process.pid} ${Date.now()}`],
  );
  const providerId = rows[0].id;
  // The app gets a WRAPPED pool: guardPool forwards to whatever __setPool holds,
  // and the guard's `SELECT token_version, role FROM users` has no answer in a
  // scratch database. withAuth answers that one lookup and passes everything
  // else through to the real connection, so the routes still run real SQL.
  __setPool({ query: withAuth((sql, params) => pool.query(sql, params)) });
  t.after(async () => {
    // Not a blanket DELETE FROM art_jobs: t.after runs outside the advisory
    // lock, so it would wipe a peer file's in-flight jobs.
    dispatcher.__resetRun();
    const ids = [providerId, ...extraProviders];
    extraProviders.clear();
    await pool.query('DELETE FROM ai_providers WHERE id = ANY($1::int[])', [ids]).catch(() => {});
    await pool.end().catch(() => {});
  });
  return { pool, providerId };
}

function lockedTest(name, body) {
  test(name, async (t) => {
    if (!requireTestDb(t, 'writes art_jobs')) return;
    const { pool, providerId } = await freshPool(t);
    await withAdvisoryLock(pool, ART_JOBS_LOCK_KEY, async () => {
      await pool.query('DELETE FROM art_jobs');
      dispatcher.__resetRun();
      try {
        await body(t, pool, providerId);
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
  async (t, pool, providerId) => {
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 5).map((s) => s.key);

    const first = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ kind: 'skill', keys: keys.slice(0, 3), provider_id: providerId });
    assert.equal(first.status, 201);
    assert.equal(first.body.queued, 3);
    assert.equal(first.body.already_live, 0);

    // Overlapping selection -- two admins on overlapping pages, or a double
    // click. The index refuses the duplicates; the route says so plainly.
    const second = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ kind: 'skill', keys, provider_id: providerId });
    assert.equal(second.body.requested, 5);
    assert.equal(second.body.queued, 2, 'only the genuinely new subjects');
    assert.equal(second.body.already_live, 3);

    const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
    assert.equal(rows[0].n, 5, 'a duplicate enqueue must not double the batch');
  });

// SOMET-538 re-validation: a provider_id that names no provider was a 500 from
// the art_jobs foreign key. The key is REAL, so the 404 can only come from the
// provider check -- an unknown key would have answered 201 with queued 0.
lockedTest('queueing on a provider that does not exist is a 404 and queues nothing',
  async (t, pool) => {
    const [skill] = await cs.SUBJECTS.skill.list();
    const { rows: [{ max }] } = await pool.query('SELECT COALESCE(max(id), 0)::int AS max FROM ai_providers');
    const res = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'skill', keys: [skill.key], provider_id: max + 1000 });
    assert.equal(res.status, 404);
    assert.match(res.body.error, /provider \d+ not found/);
    const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
    assert.equal(rows[0].n, 0, 'nothing may be queued');
  });

// SOMET-538 rework 3. A provider_id the client SENT is either a usable id or a
// 400 -- never a 500 and never silently replaced by the active provider.
// Observed: 99999999999 passed Number.isInteger, overflowed int4 in the
// existence SELECT and answered 500; 0 was read as "none given" and refused
// with a false "no active provider is set"; '999999' and 1.5 were ignored and
// the jobs went to the active provider. Asserted WITH an active provider, so a
// value that falls through to it answers 201 and the test sees it.
lockedTest('a malformed provider_id is a 400 naming the field, and queues nothing',
  async (t, pool, providerId) => {
    const prev = await pool.query("SELECT id FROM ai_providers WHERE is_active AND modality = 'image'");
    await pool.query("UPDATE ai_providers SET is_active = false WHERE is_active AND modality = 'image'");
    await pool.query('UPDATE ai_providers SET is_active = true WHERE id = $1', [providerId]);
    try {
      const [skill] = await cs.SUBJECTS.skill.list();
      for (const bad of [99999999999, 2147483648, 0, -3, 1.5, '999999', String(providerId), true, {}]) {
        // eslint-disable-next-line no-await-in-loop
        const res = await request(app).post('/api/art-jobs').set(...AUTH)
          .send({ backend: 'connector', kind: 'skill', keys: [skill.key], provider_id: bad });
        assert.equal(res.status, 400, `provider_id ${JSON.stringify(bad)}: ${JSON.stringify(res.body)}`);
        assert.match(res.body.error, /provider_id must be a positive integer/,
          `provider_id ${JSON.stringify(bad)} must be refused as malformed, not as a missing provider`);
      }
      const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
      assert.equal(rows[0].n, 0, 'nothing may be queued on a malformed provider_id');

      // The boundary is the column's: the largest int4 is well-formed, so it
      // gets the honest 404 rather than the 400.
      const top = await request(app).post('/api/art-jobs').set(...AUTH)
        .send({ backend: 'connector', kind: 'skill', keys: [skill.key], provider_id: 2147483647 });
      assert.equal(top.status, 404, JSON.stringify(top.body));
      // And null still means "the active provider", which is what the console
      // sends for its default option.
      const dflt = await request(app).post('/api/art-jobs').set(...AUTH)
        .send({ backend: 'connector', kind: 'skill', keys: [skill.key], provider_id: null });
      assert.equal(dflt.status, 201, JSON.stringify(dflt.body));
    } finally {
      await pool.query('UPDATE ai_providers SET is_active = false WHERE id = $1', [providerId])
        .catch(() => {});
      for (const r of prev.rows) {
        // eslint-disable-next-line no-await-in-loop
        await pool.query('UPDATE ai_providers SET is_active = true WHERE id = $1', [r.id])
          .catch(() => {});
      }
    }
  });

// The same overflow on /dispatch: 99999999999 reached the provider SELECT and
// answered 500.
lockedTest('dispatch refuses a malformed provider_id with a 400, not a 500', async () => {
  for (const bad of [99999999999, 0, 1.5, '7']) {
    // eslint-disable-next-line no-await-in-loop
    const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
      .send({ provider_id: bad });
    assert.equal(res.status, 400, `provider_id ${JSON.stringify(bad)}: ${JSON.stringify(res.body)}`);
  }
});

// With no backend named, everything goes to forge-assets: no provider is needed or recorded,
// and a type's pin does not redirect it.
lockedTest('queueing without a backend uses forge-assets, whatever the pins say', async (t, pool, providerId) => {
  const [entity] = await cs.SUBJECTS.entity.list(pool);
  const { rows: [prev] } = await pool.query(
    'SELECT ai_provider_mode, ai_provider_id FROM entity_types WHERE name = $1', [entity.key]);
  await pool.query("UPDATE entity_types SET ai_provider_mode = 'provider', ai_provider_id = $2 WHERE name = $1",
    [entity.key, providerId]);
  try {
    const res = await request(app).post('/api/art-jobs').set(...AUTH).send({ kind: 'entity', keys: [entity.key] });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { rows } = await pool.query('SELECT backend, provider_id FROM art_jobs');
    assert.deepEqual(rows, [{ backend: 'forge', provider_id: null }]);
  } finally {
    await pool.query('UPDATE entity_types SET ai_provider_mode = $2, ai_provider_id = $3 WHERE name = $1',
      [entity.key, prev.ai_provider_mode, prev.ai_provider_id]);
  }
});

lockedTest('queueing rejects an empty selection and an unknown kind', async (t, pool, providerId) => {
  const empty = await request(app).post('/api/art-jobs').set(...AUTH)
    .send({ backend: 'connector', kind: 'skill', keys: [], provider_id: providerId });
  assert.equal(empty.status, 400);

  const bad = await request(app).post('/api/art-jobs').set(...AUTH)
    .send({ backend: 'connector', kind: 'nonsense', keys: ['x'], provider_id: providerId });
  assert.equal(bad.status, 400);

  // "No active provider" is CREATED here, not assumed: a real database has
  // one, the route then (correctly) falls back to it, and this read 201.
  // Image modality only, restored in a finally -- see the next test for why
  // not in a t.after.
  const prev = await pool.query("SELECT id FROM ai_providers WHERE is_active AND modality = 'image'");
  await pool.query("UPDATE ai_providers SET is_active = false WHERE is_active AND modality = 'image'");
  try {
    const noProvider = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'skill', keys: ['x'] });
    assert.equal(noProvider.status, 400,
      'the connector backend with no provider AND no active one would queue work nothing can run');
    assert.match(noProvider.body.error, /no active provider/,
      'the message must say WHICH thing is missing -- "provider_id is required" sends '
      + 'the admin looking for a field they deliberately left on its default');
  } finally {
    for (const { id } of prev.rows) {
      await pool.query('UPDATE ai_providers SET is_active = true WHERE id = $1', [id]).catch(() => {});
    }
  }
});

// Omitting provider_id means "the active provider", which is what the console's
// default option says. Asserted with an active provider present, because the
// case above only proves the refusal when there is none -- and a fallback that
// never fires would pass that test while the default button silently 400'd.
// That is exactly what the browser showed before this was fixed.
lockedTest('omitting provider_id falls back to the ACTIVE provider', async (t, pool, providerId) => {
  // Image modality only: an active AUDIO provider on the same database (one
  // active per modality) is not this test's business and must survive it.
  // Restored in a finally, not a t.after: freshPool's t.after was registered
  // first, runs first and ends the pool, so a restore hook registered here
  // failed silently and left the previously active provider deactivated.
  const prev = await pool.query("SELECT id FROM ai_providers WHERE is_active AND modality = 'image'");
  await pool.query("UPDATE ai_providers SET is_active = false WHERE is_active AND modality = 'image'");
  await pool.query('UPDATE ai_providers SET is_active = true WHERE id = $1', [providerId]);
  try {
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 2).map((s) => s.key);
    const res = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'skill', keys });          // no provider_id at all
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.queued, 2);

    const { rows } = await pool.query('SELECT DISTINCT provider_id FROM art_jobs');
    assert.deepEqual(rows.map((r) => r.provider_id), [providerId],
      'the jobs must carry the active provider, not null');
  } finally {
    await pool.query('UPDATE ai_providers SET is_active = false WHERE id = $1', [providerId])
      .catch(() => {});
    for (const r of prev.rows) {
      await pool.query('UPDATE ai_providers SET is_active = true WHERE id = $1', [r.id])
        .catch(() => {});
    }
  }
});

lockedTest('GET /api/art-jobs reports the queue by state', async (t, pool, providerId) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 3).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
    { backend: 'connector', providerId });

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

// THE PRECONDITION, at the surface an admin actually touches. A 512 provider
// silently returns sprite sheets that pass every automated check.
lockedTest('dispatch refuses a below-native provider with an actionable 400',
  async (t, pool, providerId) => {
    await pool.query(
      `UPDATE ai_providers SET request_template = '{"width":512,"height":512}'::jsonb
        WHERE id = $1`, [providerId],
    );
    const skills = (await cs.SUBJECTS.skill.list()).slice(0, 2);
    const [tile] = await cs.SUBJECTS.tile.list(pool);
    const [item] = await cs.SUBJECTS.item.list(pool);
    await queue.enqueue(pool, [
      ...skills.map((s) => ({ kind: 'skill', key: s.key })),
      { kind: 'tile', key: tile.key },
      { kind: 'item', key: item.key },
    ], { backend: 'connector', providerId });

    const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
      .send({ provider_id: providerId });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /1024px minimum/);
    assert.match(res.body.error, /request_template/, 'the message must say how to fix it');
    // EVERY blocked kind is named, not just the first one the GROUP BY returns
    // (SOMET-593 D5: the copy said "queued item jobs" while skill was blocked too).
    assert.match(res.body.error, /queued item and skill jobs use it/);
    // WHICH rows block it, so the console can offer to drop exactly those.
    // The tile is exempt and must not be listed -- dropping it would lose
    // correct work.
    assert.deepEqual(res.body.blocked.map(({ kind, provider_id: pid, width, count }) =>
      ({ kind, pid, width, count })), [
      { kind: 'item', pid: providerId, width: 512, count: 1 },
      { kind: 'skill', pid: providerId, width: 512, count: 2 },
    ]);
    assert.equal(dispatcher.runStatus().running, false, 'nothing may have started');
  });

// The batch provider is only the FALLBACK for unpinned rows. Refusing a 512
// batch provider outright blocked a queue whose objects were all pinned to a
// 1024 provider -- the refusal named a provider no queued object would use.
lockedTest('a 512 batch provider is not refused when queued objects are pinned elsewhere',
  async (t, pool, providerId) => {
    const skills = (await cs.SUBJECTS.skill.list()).slice(0, 2);
    await queue.enqueue(pool, skills.map((s) => ({ kind: 'skill', key: s.key })),
      { backend: 'connector', providerId });                     // pinned to 1024
    const small = { id: providerId + 100000, name: 'terrain', request_template: { width: 512, height: 512 } };
    assert.equal(await dispatcher.objectSizeRefusal(pool, small), null);

    // Unpinned rows DO fall back to the batch provider, and are refused.
    await pool.query('UPDATE art_jobs SET provider_id = NULL');
    const err = await dispatcher.objectSizeRefusal(pool, small);
    assert.ok(err, 'unpinned objects on a 512 batch provider must be refused');
    assert.deepEqual(err.blocked.map((b) => [b.kind, b.provider_id, b.provider_name]),
      [['skill', null, 'terrain']]);
  });

lockedTest('dispatch with nothing queued is not refused for the provider size',
  async (t, pool, providerId) => {
    await pool.query(
      `UPDATE ai_providers SET request_template = '{"width":512,"height":512}'::jsonb
        WHERE id = $1`, [providerId],
    );
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });
    const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
      .send({ provider_id: providerId });
    assert.equal(res.status, 202);
  });

lockedTest('dispatch requires a provider that exists', async (t) => {
  assert.equal((await request(app).post('/api/art-jobs/dispatch').set(...AUTH).send({})).status, 400);
  const missing = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
    .send({ provider_id: 2147483600 });
  assert.equal(missing.status, 404);
});

// A second drain is not a speed-up: SKIP LOCKED keeps it safe, but two drains
// against one remote make the concurrency cap a lie.
lockedTest('a second dispatch while one runs is a 409, not a second drain',
  async (t, pool, providerId) => {
    // Real queued work, or the drain finds an empty queue and exits before the
    // request below is even sent -- which is what made the first version of
    // this test pass a 202 and prove nothing.
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 6).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
      { backend: 'connector', providerId });

    dispatcher.__resetRun();
    dispatcher.startDrain(pool, {
      provider: { id: providerId, request_template: { width: 1024, height: 1024 } },
      generate: async () => new Promise((r) => { setTimeout(r, 400); }),
      concurrency: 1,
    });
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });

    const res = await request(app).post('/api/art-jobs/dispatch').set(...AUTH)
      .send({ provider_id: providerId });
    assert.equal(res.status, 409);
    assert.equal(res.body.run.running, true);
  });

lockedTest('stop is idempotent and answers honestly when nothing is running', async (t) => {
  dispatcher.__resetRun();
  const res = await request(app).post('/api/art-jobs/stop').set(...AUTH).send({});
  assert.equal(res.status, 200);
  assert.equal(res.body.stopping, false, 'stopping nothing must not claim it stopped something');
});

// --- Stale rescue ---------------------------------------------------------

lockedTest('requeue-stale rescues a job whose worker died, and spares a live one',
  async (t, pool, providerId) => {
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 2).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
      { backend: 'connector', providerId });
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
lockedTest('rescues a claimed job promptly when NO drain owns it', async (t, pool, providerId) => {
  dispatcher.__resetRun();                       // nothing is draining
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 2).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
    { backend: 'connector', providerId });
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
lockedTest('leaves a claimed job alone while a drain IS running', async (t, pool, providerId) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
    { backend: 'connector', providerId });
  // Two abandoned-looking claims, backdated well past the no-drain threshold.
  const old = await queue.claim(pool, 2);
  await pool.query('UPDATE art_jobs SET claimed_at = now() - $1::interval WHERE id = ANY($2)',
    ['20 minutes', old.map((r) => r.id)]);

  dispatcher.__resetRun();
  // Real work left for it, or the drain finds an empty queue and exits before
  // the request lands -- the trap the dispatch case documents above.
  dispatcher.startDrain(pool, {
    provider: { id: providerId, request_template: { width: 1024, height: 1024 } },
    generate: async () => new Promise((r) => { setTimeout(r, 1500); }),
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
  async (t, pool, providerId) => {
    dispatcher.__resetRun();
    const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
    await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
      { backend: 'connector', providerId });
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

lockedTest('clear also takes claimed rows that no drain owns', async (t, pool, providerId) => {
  dispatcher.__resetRun();
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 3).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
    { backend: 'connector', providerId });
  await queue.claim(pool, 2);

  const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({});
  assert.equal(res.body.cleared, 3);
  assert.equal(res.body.claimed, 2, 'the claimed ones are counted separately, because they cost attempts');
  assert.equal(res.body.stats.queued, undefined, 'nothing pending may survive');
});

// THE "UNSELECT" ACTION behind a size refusal: drop only the blocked groups so
// the rest of the queue can run. A tile on the same provider, a skill on a
// different one and a CLAIMED skill all survive.
lockedTest('clear with groups drops only the queued rows of those groups',
  async (t, pool, providerId) => {
    dispatcher.__resetRun();
    const skills = (await cs.SUBJECTS.skill.list()).slice(0, 4);
    const [tile] = await cs.SUBJECTS.tile.list(pool);
    await queue.enqueue(pool, [
      ...skills.map((s) => ({ kind: 'skill', key: s.key })),
      { kind: 'tile', key: tile.key },
    ], { backend: 'connector', providerId });
    // One skill on a different provider (unpinned), one skill claimed.
    await pool.query(
      `UPDATE art_jobs SET provider_id = NULL WHERE subject_key = $1`, [skills[3].key]);
    await pool.query(
      `UPDATE art_jobs SET state = 'running' WHERE subject_key = $1`, [skills[2].key]);

    const res = await request(app).post('/api/art-jobs/clear').set(...AUTH)
      .send({ groups: [{ kind: 'skill', provider_id: providerId }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.cleared, 2);
    const { rows } = await pool.query(
      'SELECT subject_kind, subject_key, state FROM art_jobs ORDER BY subject_kind, subject_key');
    assert.deepEqual(rows.map((r) => r.subject_key).sort(),
      [skills[2].key, skills[3].key, tile.key].sort());

    // A NULL group matches the unpinned row, and only it.
    const nul = await request(app).post('/api/art-jobs/clear').set(...AUTH)
      .send({ groups: [{ kind: 'skill', provider_id: null }] });
    assert.equal(nul.body.cleared, 1);
  });

lockedTest('clear rejects malformed groups rather than clearing everything',
  async (t, pool, providerId) => {
    const [skill] = await cs.SUBJECTS.skill.list();
    await queue.enqueue(pool, [{ kind: 'skill', key: skill.key }],
      { backend: 'connector', providerId });
    // A PRESENT but non-array `groups` used to read as "no scope" and take the
    // clear-everything branch (SOMET-593 D1), and a provider_id beyond int4 got
    // past Number.isInteger into the query and came back a 500 (D2).
    for (const groups of [[], [{ kind: 'skill' }], [{ kind: 3, provider_id: 1 }],
      'skill', { kind: 'skill', provider_id: providerId }, null, 7,
      [{ kind: 'skill', provider_id: 99999999999 }],
      [{ kind: 'skill', provider_id: -2147483649 }]]) {
      const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({ groups });
      assert.equal(res.status, 400, JSON.stringify(groups));
      assert.match(res.body.error, /groups must be/, JSON.stringify(groups));
    }
    const { rows } = await pool.query("SELECT count(*)::int n FROM art_jobs WHERE state='queued'");
    assert.equal(rows[0].n, 1, 'a bad request must delete nothing');
  });

// SOMET-594. A second, 512 provider for the cases that need both sizes at once.
async function smallProvider(t, pool) {
  const { rows } = await pool.query(
    `INSERT INTO ai_providers (name, base_url, request_template, model)
     VALUES ($1, 'http://stub.invalid/sdapi/v1/txt2img', '{"width":512,"height":512}'::jsonb, 'stub')
     RETURNING id`, [`zzTestSmall ${process.pid} ${Date.now()}`]);
  extraProviders.add(rows[0].id);        // deleted by freshPool's t.after
  return rows[0].id;
}

async function drainOut() {
  for (let i = 0; i < 80 && dispatcher.runStatus().running; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, 100); });
  }
}

// THE REPORTED FAILURE: 512 items queued while a 1024 batch ran stopped the
// whole drain on its next pass. It must skip them and draw the rest.
lockedTest('a drain SKIPS a blocked group queued mid-batch instead of stopping',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const [good, bad] = (await cs.SUBJECTS.skill.list()).slice(0, 2);
    await queue.enqueue(pool, [{ kind: 'skill', key: good.key }], { backend: 'connector', providerId });
    await queue.enqueue(pool, [{ kind: 'skill', key: bad.key }], { backend: 'connector', providerId: small });

    dispatcher.__resetRun();
    dispatcher.startDrain(pool, {
      provider: { id: providerId, name: 'big', request_template: { width: 1024, height: 1024 } },
      generate: async (registryId) => {
        remote.setJob(registryId, { status: 'done', result: { image_key: 'zzTest/x.png', frames: 1 } });
      },
      writeArt: async () => {},
    });
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });
    await drainOut();

    const run = dispatcher.runStatus();
    assert.equal(run.running, false);
    assert.equal(run.error, null, 'a blocked group must not stop the batch');
    assert.deepEqual(run.blocked.map((b) => [b.kind, b.provider_id, b.count]), [['skill', small, 1]]);
    const { rows } = await pool.query(
      'SELECT subject_key, state, attempts FROM art_jobs WHERE provider_id = $1', [small]);
    assert.deepEqual(rows.map((r) => [r.subject_key, r.state, r.attempts]), [[bad.key, 'queued', 0]],
      'the blocked job is left queued and untried');
    const { rows: g } = await pool.query(
      'SELECT state FROM art_jobs WHERE provider_id = $1', [providerId]);
    assert.deepEqual(g.map((r) => r.state), ['done'], 'the 1024 job was drawn');
    await pool.query("DELETE FROM art_generations WHERE image_key = 'zzTest/x.png'").catch(() => {});
  });

// Refused at the source: an object queued on a 512 provider can never be drawn.
lockedTest('queueing an object kind on a 512 provider is refused; a tile is not',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const [item] = await cs.SUBJECTS.item.list(pool);
    const res = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'item', keys: [item.key], provider_id: small });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'PROVIDER_TOO_SMALL');
    assert.match(res.body.error, /needs a 1024px provider/);
    const { rows } = await pool.query('SELECT count(*)::int n FROM art_jobs');
    assert.equal(rows[0].n, 0, 'nothing may be queued');

    const [tile] = await cs.SUBJECTS.tile.list(pool);
    const ok = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'tile', keys: [tile.key], provider_id: small });
    assert.equal(ok.status, 201, 'tiles are drawn at 512 by design');

    const big = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'item', keys: [item.key], provider_id: providerId });
    assert.equal(big.status, 201);
  });

// Only what the call would ADD is size-checked. A subject already queued on a
// 1024 provider is answered as already_live; refusing over it blocked nothing
// and named the wrong fix ("Queued 0 of 1 -- 1 already in flight" in red).
lockedTest('re-queueing an in-flight object under a 512 provider is not refused',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const [a, b] = await cs.SUBJECTS.item.list(pool);
    await queue.enqueue(pool, [{ kind: 'item', key: a.key }], { backend: 'connector', providerId });

    const res = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'item', keys: [a.key], provider_id: small });
    assert.equal(res.status, 201, res.body.error);
    assert.equal(res.body.queued, 0);
    assert.equal(res.body.already_live, 1);
    const { rows } = await pool.query('SELECT provider_id FROM art_jobs');
    assert.deepEqual(rows.map((r) => r.provider_id), [providerId], 'the live job keeps its provider');

    // A NEW subject in the same call is still refused.
    const mixed = await request(app).post('/api/art-jobs').set(...AUTH)
      .send({ backend: 'connector', kind: 'item', keys: [a.key, b.key], provider_id: small });
    assert.equal(mixed.status, 400);
    assert.equal(mixed.body.code, 'PROVIDER_TOO_SMALL');
  });

// The skipped groups can be removed WITHOUT stopping the batch: the drain never
// claims them, so a scoped clear touches nothing a worker holds.
lockedTest('a scoped clear is allowed while a batch runs, and un-reports the group',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const skills = (await cs.SUBJECTS.skill.list()).slice(0, 4);
    await queue.enqueue(pool, skills.slice(0, 3).map((s) => ({ kind: 'skill', key: s.key })),
      { backend: 'connector', providerId });
    await queue.enqueue(pool, [{ kind: 'skill', key: skills[3].key }],
      { backend: 'connector', providerId: small });

    dispatcher.__resetRun();
    dispatcher.startDrain(pool, {
      provider: { id: providerId, name: 'big', request_template: { width: 1024, height: 1024 } },
      generate: async () => new Promise((r) => { setTimeout(r, 1500); }),
      concurrency: 1,
    });
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });
    for (let i = 0; i < 30 && !dispatcher.runStatus().blocked.length; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => { setTimeout(r, 50); });
    }
    assert.equal(dispatcher.runStatus().blocked.length, 1);

    const res = await request(app).post('/api/art-jobs/clear').set(...AUTH)
      .send({ groups: [{ kind: 'skill', provider_id: small }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.cleared, 1);
    assert.deepEqual(dispatcher.runStatus().blocked, [], 'removed groups stop being offered');
    assert.equal(dispatcher.runStatus().running, true, 'the batch keeps running');
  });

// SOMET-594 rework. run.blocked is a snapshot from the drain's last pass, and
// the console offers "Remove N blocked job(s)" from it. Once those rows are
// gone -- by an UNSCOPED clear or out of band -- the offer must go too, or the
// button clears 0 rows (and used to start a batch).
lockedTest('run.blocked forgets groups that no longer have queued rows',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const [good, bad] = (await cs.SUBJECTS.skill.list()).slice(0, 2);
    const [item] = await cs.SUBJECTS.item.list(pool);
    await queue.enqueue(pool, [{ kind: 'skill', key: good.key }], { backend: 'connector', providerId });
    await queue.enqueue(pool, [{ kind: 'skill', key: bad.key }], { backend: 'connector', providerId: small });
    await queue.enqueue(pool, [{ kind: 'item', key: item.key }], { backend: 'connector', providerId: small });

    dispatcher.__resetRun();
    dispatcher.startDrain(pool, {
      provider: { id: providerId, name: 'big', request_template: { width: 1024, height: 1024 } },
      generate: async (registryId) => {
        remote.setJob(registryId, { status: 'done', result: { image_key: 'zzTest/x.png', frames: 1 } });
      },
      writeArt: async () => {},
    });
    t.after(() => { dispatcher.stopDrain(); dispatcher.__resetRun(); });
    await drainOut();
    await pool.query("DELETE FROM art_generations WHERE image_key = 'zzTest/x.png'").catch(() => {});
    assert.equal(dispatcher.runStatus().running, false);
    assert.deepEqual(dispatcher.runStatus().blocked.map((b) => b.kind).sort(), ['item', 'skill'],
      'precondition: both groups were reported blocked');

    // Out of band: the item row is deleted by hand. The listing must stop
    // offering it, while the skill group (still queued) stays offered.
    await pool.query("DELETE FROM art_jobs WHERE subject_kind = 'item'");
    const list = await request(app).get('/api/art-jobs').set(...AUTH);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.run.blocked.map((b) => [b.kind, b.provider_id]), [['skill', small]]);

    // The unscoped "Clear N pending" removes every queued row, so nothing
    // blocked is left to offer -- in the run itself, not only in the listing.
    const res = await request(app).post('/api/art-jobs/clear').set(...AUTH).send({});
    assert.equal(res.status, 200);
    assert.equal(res.body.cleared, 1);
    assert.deepEqual(dispatcher.runStatus().blocked, [], 'an unscoped clear forgets run.blocked');
    const after = await request(app).get('/api/art-jobs').set(...AUTH);
    assert.deepEqual(after.body.run.blocked, []);
  });

// The size refusal must name the fix that applies. A type PINNED to a 512
// provider ignores the console's pick, so "Pick X in the Provider list" sends
// the admin to a control that is already set correctly.
lockedTest('a refusal caused by a type pin says to change the pin, not the pick',
  async (t, pool, providerId) => {
    const small = await smallProvider(t, pool);
    const [entity] = await cs.SUBJECTS.entity.list(pool);
    const { rows: [prev] } = await pool.query(
      'SELECT ai_provider_mode, ai_provider_id FROM entity_types WHERE name = $1', [entity.key]);
    await pool.query(
      "UPDATE entity_types SET ai_provider_mode = 'provider', ai_provider_id = $2 WHERE name = $1",
      [entity.key, small]);
    try {
      const res = await request(app).post('/api/art-jobs').set(...AUTH)
        .send({ backend: 'connector', kind: 'entity', keys: [entity.key], provider_id: providerId });
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'PROVIDER_TOO_SMALL');
      assert.match(res.body.error, /pinned/);
      assert.ok(res.body.error.includes(entity.key), 'the pinned subject is named');
      assert.doesNotMatch(res.body.error, /in the Provider list/,
        'the picked provider is already a 1024 one');
    } finally {
      await pool.query(
        'UPDATE entity_types SET ai_provider_mode = $2, ai_provider_id = $3 WHERE name = $1',
        [entity.key, prev.ai_provider_mode, prev.ai_provider_id]);
    }
  });

// Deleting a row a worker is mid-generation on would have the drain resolve a
// job that no longer exists.
lockedTest('clear is REFUSED while a batch is running', async (t, pool, providerId) => {
  const keys = (await cs.SUBJECTS.skill.list()).slice(0, 4).map((s) => s.key);
  await queue.enqueue(pool, keys.map((key) => ({ kind: 'skill', key })),
    { backend: 'connector', providerId });

  dispatcher.__resetRun();
  dispatcher.startDrain(pool, {
    provider: { id: providerId, request_template: { width: 1024, height: 1024 } },
    generate: async () => new Promise((r) => { setTimeout(r, 1500); }),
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
  const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_content' }],
    { backend: 'connector' });
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='provider answered 422: {"detail":"cutout removed 97.9% of the image"}'
      WHERE id=$1`, [job.id],
  );

  const refused = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'content_cutout' });
  assert.equal(refused.status, 409, 'a retry that cannot work must be refused, not accepted');
  assert.match(refused.body.error, /same image/i, 'and it must say WHY');
  assert.equal(refused.body.action, 'reseed');

  const still = await pool.query('SELECT state FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(still.rows[0].state, 'failed', 'the refusal must not have queued it anyway');

  // The same call WITH reseed is allowed, and must change the seed -- a
  // requeue that kept the seed would be the refused operation wearing a flag.
  const before = await pool.query('SELECT seed FROM art_jobs WHERE id=$1', [job.id]);
  const ok = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'content_cutout', reseed: true });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.requeued, 1);
  const after = await pool.query('SELECT state, seed FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(after.rows[0].state, 'queued');
  assert.notEqual(String(after.rows[0].seed), String(before.rows[0].seed),
    'reseed must actually change the seed, or the retry reproduces the same image');
});

lockedTest('a new seed is refused for a CONFIG failure -- it cannot help', async (t, pool) => {
  const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_config' }],
    { backend: 'connector' });
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='provider "x" renders at 512x512, below the 1024px minimum for an isolated object'
      WHERE id=$1`, [job.id],
  );
  const res = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'config', reseed: true });
  assert.equal(res.status, 409, 'a different seed does not fix a misconfigured provider');
  assert.equal(res.body.action, 'fix_config');
});

lockedTest('a provider failure requeues plainly, keeping its seed', async (t, pool) => {
  const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_prov' }],
    { backend: 'connector' });
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='provider answered 500: {"detail":"!handles_.at(i) INTERNAL ASSERT FAILED"}'
      WHERE id=$1`, [job.id],
  );
  const before = await pool.query('SELECT seed FROM art_jobs WHERE id=$1', [job.id]);
  const res = await request(app).post('/api/art-jobs/requeue').set(...AUTH)
    .send({ kind: 'provider_fault' });
  assert.equal(res.status, 200);
  assert.equal(res.body.requeued, 1);
  const after = await pool.query('SELECT state, attempts, seed FROM art_jobs WHERE id=$1', [job.id]);
  assert.equal(after.rows[0].state, 'queued');
  assert.equal(after.rows[0].attempts, 0, 'a provider fault should not count against the subject');
  assert.equal(String(after.rows[0].seed), String(before.rows[0].seed),
    'a provider failure keeps its seed -- the image was never the problem');
});

// SOMET-544's known limitation, the part SOMET-551 left open. "A retry cannot
// fix this" holds only while the REQUEST is unchanged, and most of the request
// is code and provider config: the backdrop moved white -> grey (SOMET-545)
// without touching any per-subject row, and every cutout that failed on white
// was still refused a retry that would now work.
//
// The failure is produced through the REAL runOne path, with only the network
// call stubbed, so the recorded history is exactly what a real failure writes.
// The provider template wraps the prompt and adds steps and a negative prompt
// on purpose: comparing our own req.prompt with the recorded SENT body would
// call every templated provider "changed", and only a wrapping template shows
// that.
// ITEMS, from the END of the catalogue. describe_subjects_db.test.js writes
// descriptions onto REAL skill subjects while this file runs, and a
// description written after a subject failed is -- correctly -- a change, so a
// skill here read "changed" in a full-suite run and passed alone.
async function quietItems(pool, n) {
  return (await cs.SUBJECTS.item.list(pool)).slice(-n);
}

const CUTOUT_ERR = 'provider answered 422: {"detail":"cutout removed 97.9% of the image"}';

async function failThroughRunOne(pool, providerId, subjectKey) {
  const [job] = await queue.enqueue(pool, [{ kind: 'item', key: subjectKey }],
    { backend: 'connector', providerId });
  const provider = (await pool.query('SELECT * FROM ai_providers WHERE id=$1', [providerId])).rows[0];
  const out = await dispatcher.runOne(pool, job, {
    provider,
    resolveSubject: dispatcher.subjectResolver(pool),
    generate: async (id, p, req) => {
      remote.setJob(id, { sentBody: remote.buildBody(p, req), status: 'error', error: CUTOUT_ERR });
    },
  });
  assert.equal(out.ok, false, 'setup: the stubbed generation must fail');
  // Attempts are not the point here; the row just has to be terminally failed.
  await pool.query("UPDATE art_jobs SET state='failed', attempts=3 WHERE id=$1", [job.id]);
  return job;
}

async function withWrappingTemplate(pool, providerId, body) {
  await pool.query(
    `UPDATE ai_providers SET request_template = $2::jsonb WHERE id = $1`,
    [providerId, JSON.stringify({
      prompt: 'house style, {{prompt}}', seed: '{{seed}}', width: '{{width}}', height: '{{height}}',
      steps: 30, negative_prompt: 'blurry',
    })],
  );
  const jobIds = [];
  try {
    await body(jobIds);
  } finally {
    await pool.query('DELETE FROM art_generations WHERE art_job_id = ANY($1::bigint[])', [jobIds])
      .catch(() => {});
  }
}

lockedTest('an UNCHANGED request is still refused a plain requeue after a content failure',
  async (t, pool, providerId) => {
    const [item] = await quietItems(pool, 1);
    await withWrappingTemplate(pool, providerId, async (jobIds) => {
      const job = await failThroughRunOne(pool, providerId, item.key);
      jobIds.push(job.id);
      const gen = await pool.query('SELECT composed_prompt FROM art_generations WHERE art_job_id=$1', [job.id]);
      assert.match(gen.rows[0].composed_prompt, /^house style, /,
        'setup: the history must hold the SENT body, or this test proves nothing');

      const res = await request(app).post('/api/art-jobs/requeue')
        .set(...AUTH).send({ kind: 'content_cutout' });
      assert.equal(res.status, 409,
        `nothing changed, so the same image comes back -- must still refuse: ${JSON.stringify(res.body)}`);
      const still = await pool.query('SELECT state FROM art_jobs WHERE id=$1', [job.id]);
      assert.equal(still.rows[0].state, 'failed');
    });
  });

lockedTest('after a backdrop change, a content failure requeues plainly and keeps its seed',
  async (t, pool, providerId) => {
    const [a, b] = await quietItems(pool, 2);
    await withWrappingTemplate(pool, providerId, async (jobIds) => {
      const changedJob = await failThroughRunOne(pool, providerId, a.key);
      const sameJob = await failThroughRunOne(pool, providerId, b.key);
      jobIds.push(changedJob.id, sameJob.id);

      // The SOMET-545 shape: what the failure was sent is no longer what this
      // code sends. Stated on the history row because the backdrop is a code
      // constant; the row is the old code's record of what IT sent.
      await pool.query(
        `UPDATE art_generations SET composed_prompt = replace(composed_prompt, $2, 'flat solid white background')
          WHERE art_job_id = $1`,
        [changedJob.id, dispatcher.backdropFor({ request_template: {} })],
      );
      const rewritten = await pool.query('SELECT composed_prompt FROM art_generations WHERE art_job_id=$1',
        [changedJob.id]);
      assert.match(rewritten.rows[0].composed_prompt, /white background/, 'setup: the backdrop must differ');

      const before = await pool.query('SELECT seed FROM art_jobs WHERE id=$1', [changedJob.id]);
      const res = await request(app).post('/api/art-jobs/requeue')
        .set(...AUTH).send({ kind: 'content_cutout' });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.requeued, 1, 'only the subject whose request changed');
      assert.equal(res.body.reseeded, false);
      assert.equal(res.body.unchanged, 1, 'and SAY the other one was left, or "1 of 2" reads as a bug');

      const { rows } = await pool.query('SELECT id, state, seed FROM art_jobs WHERE id = ANY($1::bigint[])',
        [[changedJob.id, sameJob.id]]);
      const byId = new Map(rows.map((r) => [String(r.id), r]));
      assert.equal(byId.get(String(changedJob.id)).state, 'queued');
      assert.equal(String(byId.get(String(changedJob.id)).seed), String(before.rows[0].seed),
        'a plain requeue keeps the reproducible seed -- the request is what changed');
      assert.equal(byId.get(String(sameJob.id)).state, 'failed',
        'the unchanged subject would reproduce its failure and must stay put');
    });
  });

lockedTest('a provider template edit counts as a change too', async (t, pool, providerId) => {
  const [item] = await quietItems(pool, 1);
  await withWrappingTemplate(pool, providerId, async (jobIds) => {
    const job = await failThroughRunOne(pool, providerId, item.key);
    jobIds.push(job.id);
    await pool.query(
      `UPDATE ai_providers SET request_template = request_template || '{"steps": 40}'::jsonb WHERE id=$1`,
      [providerId],
    );
    const res = await request(app).post('/api/art-jobs/requeue')
      .set(...AUTH).send({ kind: 'content_cutout' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.requeued, 1, 'different steps draw a different image from the same seed');
  });
});

lockedTest('a failure the request cannot be rebuilt for keeps the refusal', async (t, pool, providerId) => {
  const [item] = await quietItems(pool, 1);
  await withWrappingTemplate(pool, providerId, async (jobIds) => {
    const job = await failThroughRunOne(pool, providerId, item.key);
    jobIds.push(job.id);
    await pool.query("UPDATE art_generations SET composed_prompt = 'anything else' WHERE art_job_id=$1",
      [job.id]);
    // The provider that drew it is gone: no way to say what it would be sent now.
    await pool.query('UPDATE art_generations SET provider_id = -1 WHERE art_job_id=$1', [job.id]);
    const res = await request(app).post('/api/art-jobs/requeue')
      .set(...AUTH).send({ kind: 'content_cutout' });
    assert.equal(res.status, 409, '"cannot tell" must not read as "changed"');
  });
});

// SOMET-595. Every failed retry leaves its own row, so one subject can hold
// several failed rows. Requeueing them all tripped art_jobs_one_live_per_subject
// on the second: a 500 halfway through, the earlier rows already requeued.
lockedTest('a subject with several failed rows is requeued ONCE, from its newest row',
  async (t, pool) => {
    const err = 'provider answered 422: cutout removed 97.9% of the image';
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_dup' }], { backend: 'connector' });
      // eslint-disable-next-line no-await-in-loop
      await pool.query(
        `UPDATE art_jobs SET state='failed', attempts=3, last_error=$2,
            updated_at = now() - make_interval(mins => $3) WHERE id=$1`, [job.id, err, 10 - i]);
      ids.push(job.id);
    }
    const [other] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_single' }], { backend: 'connector' });
    await pool.query(`UPDATE art_jobs SET state='failed', attempts=3, last_error=$2 WHERE id=$1`,
      [other.id, err]);

    const res = await request(app).post('/api/art-jobs/requeue').set(...AUTH)
      .send({ kind: 'content_cutout', reseed: true });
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
  const [job] = await queue.enqueue(pool, [SUBJ], { backend: 'connector' });
  await pool.query(
    `UPDATE art_jobs SET state='failed', attempts=3,
        last_error='provider answered 500: !handles_.at(i) INTERNAL ASSERT FAILED'
      WHERE id=$1`, [job.id],
  );
  // A second, live job for the SAME subject -- the state the dev database was
  // actually in, and the one the partial unique index exists to allow.
  const [live] = await queue.enqueue(pool, [SUBJ], { backend: 'connector' });
  assert.ok(live, 'setup: a live job for the same subject must be creatable');

  const res = await request(app).post('/api/art-jobs/requeue')
    .set(...AUTH).send({ kind: 'provider_fault' });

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
    const err = 'image x.png was generated but could not be recorded: the provider returned '
      + 'an image that is only 24.6% transparent (floor 25%); the backdrop was not keyed out';
    const [old] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_recovered' }],
      { backend: 'connector' });
    await pool.query(`UPDATE art_jobs SET state='failed', attempts=3, last_error=$2,
        updated_at = now() - interval '10 minutes' WHERE id=$1`, [old.id, err]);
    const [win] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_recovered' }],
      { backend: 'connector' });
    await pool.query("UPDATE art_jobs SET state='done' WHERE id=$1", [win.id]);
    // A control that has NOT recovered, so an empty answer cannot pass by accident.
    const [open] = await queue.enqueue(pool, [{ kind: 'skill', key: 'rq_still_failed' }],
      { backend: 'connector' });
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

// SOMET-593 D3. LAST in the file on purpose: every earlier test's t.after hooks
// have run by now. smallProvider's own t.after DELETE used to run after
// freshPool's had ended the pool, failed silently, and leaked a 'zzTestSmall'
// ai_providers row per use on every run.
test('no scratch provider this file created outlives it', async (t) => {
  if (!requireTestDb(t, 'reads ai_providers')) return;
  const pool = new Pool({ connectionString: DB_URL, max: 1 });
  try {
    const { rows } = await pool.query(
      "SELECT name FROM ai_providers WHERE name LIKE 'zzTest% ' || $1 || ' %'", [String(process.pid)]);
    assert.deepEqual(rows.map((r) => r.name), []);
  } finally {
    await pool.end();
  }
});
