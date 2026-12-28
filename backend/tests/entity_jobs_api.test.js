const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { adminToken, isUserLookup, ADMIN_USER_ROW } = require('./helpers/auth.js');
const { app, __setPool, __setForgeImages } = require('../src/index.js');

// Stands in for forge-assets: records each request, answers with a stored job.
function captureForge() {
  const seen = [];
  __setForgeImages({ start: async (spec) => { seen.push(spec); return { id: 7 }; } });
  return seen;
}

const AUTH = ['Authorization', `Bearer ${adminToken()}`];

function mockPool(handlers) {
  const calls = [];
  return {
    calls,
    query: async (sql, params) => {
      if (isUserLookup(sql)) return ADMIN_USER_ROW;
      calls.push({ sql, params });
      // Generation now derives its seed from how many times this subject has
      // already been generated (see resolveGenerationSeed), so every job POST
      // makes this count. Answered here so these tests exercise the real seed
      // path instead of its fallback.
      if (/SELECT COUNT\(\*\)::int AS n FROM sprite_sets/i.test(sql)) return { rows: [{ n: 0 }] };
      for (const [re, fn] of handlers) if (re.test(sql)) return fn(params);
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}

test('POST /api/entity-jobs asks forge-assets for a cutout and records a queued row', async () => {
  const seen = captureForge();
  const pool = mockPool([
    [/FROM entity_types WHERE name/i, () => ({ rows: [{ is_creature: false }] })],
    [/INSERT INTO sprite_sets/i, (p) => ({ rows: [{ id: 1, creature: p[0], job_id: p[2], status: 'queued' }] })],
  ]);
  __setPool(pool);

  const res = await request(app).post('/api/entity-jobs').set(...AUTH)
    .send({ entity_type: 'Tree', base_prompt: 'a tall oak', frames: 1, seed: 0 });

  assert.equal(res.status, 201);
  assert.equal(seen[0].ref, 'Tree');
  assert.equal(seen[0].args.kind, 'prop');
  assert.equal(seen[0].args.transparent, true, 'an entity stands on terrain, so it needs a cutout');
  assert.match(seen[0].args.prompt, /^a tall oak, /);
  assert.equal(res.body.job_id, 'forge_7');
  const insert = pool.calls.find((c) => /INSERT INTO sprite_sets/i.test(c.sql));
  assert.equal(insert.params[0], 'Tree');
  assert.equal(insert.params[2], 'forge_7');
});

test('POST /api/entity-types/:id/image sets image, clears sprite, flips render_mode to static', async () => {
  const pool = mockPool([
    [/UPDATE sprite_sets/i, () => ({ rows: [{ job_id: 'job7' }] })],
    [/UPDATE entity_types SET image/i, (p) => ({ rows: [{ id: Number(p[1]), image: p[0], render_mode: 'static' }] })],
  ]);
  __setPool(pool);

  const res = await request(app).post('/api/entity-types/5/image').set(...AUTH)
    .send({ image_key: 'sprites/objects/Tree/static.png', job_id: 'job7' });

  assert.equal(res.status, 200);
  const upd = pool.calls.find((c) => /UPDATE entity_types SET image/i.test(c.sql));
  assert.equal(upd.params[0], 'sprites/objects/Tree/static.png');
  assert.equal(String(upd.params[1]), '5');
  assert.match(upd.sql, /render_mode = 'static'/);
  // A leftover atlas would keep winning: RenderSystem tries the sprite path
  // before the plain-image fallback, so approving an image must clear it.
  assert.match(upd.sql, /sprite = NULL/);
  assert.equal(res.body.render_mode, 'static');
});

test('entity generation routes reject a missing token', async () => {
  __setPool(mockPool([]));
  for (const path of ['/api/entity-jobs', '/api/entity-types/5/image']) {
    const res = await request(app).post(path).send({});
    assert.equal(res.status, 401, `${path} must require auth`);
  }
});
