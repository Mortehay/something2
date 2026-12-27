const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
// helpers/auth.js MUST be required before ../src/index.js — it sets JWT_SECRET
// before the guards read it.
const { adminToken, isUserLookup, ADMIN_USER_ROW } = require('./helpers/auth.js');
const { app, __setPool, __setForgeImages } = require('../src/index.js');

const AUTH = ['Authorization', `Bearer ${adminToken()}`];

const BIOME_ROW = {
  id: 3, name: 'Arid Dunes',
  terrain_tiles: ['sand'], flora_types: [], creature_types: [],
  palette: ['ochre', 'gold'], art_style: 'sun-bleached', exclusions: 'no grass',
  color: '#c9a227',
};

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

const INSERT_JOB = [/INSERT INTO sprite_sets/i, (p) => ({ rows: [{ id: 1, job_id: p[2] }] })];
const ENTITY = [/FROM entity_types WHERE name/i, () => ({ rows: [{ is_creature: false }] })];

// Capture the request the route sends to forge-assets.
function captureGenerate() {
  const seen = [];
  __setForgeImages({ start: async ({ args }) => { seen.push(args); return { id: 7 }; } });
  return seen;
}

test('a biome name adds its colours and exclusions, not its art style', async () => {
  const seen = captureGenerate();
  __setPool(mockPool([[/FROM biomes/i, () => ({ rows: [BIOME_ROW] })], INSERT_JOB]));

  const res = await request(app).post('/api/tile-jobs').set(...AUTH)
    .send({ tile_type: 'sand', base_prompt: 'desert sand', biome: 'Arid Dunes' });

  assert.equal(res.status, 201);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].prompt, 'desert sand, ochre, gold palette');
  assert.equal(seen[0].avoid, 'grass');
  assert.equal(seen[0].kind, 'background');
});

test('no biome forwards the base prompt unchanged and never queries biomes', async () => {
  const seen = captureGenerate();
  const pool = mockPool([INSERT_JOB]);
  __setPool(pool);

  const res = await request(app).post('/api/tile-jobs').set(...AUTH)
    .send({ tile_type: 'sand', base_prompt: 'desert sand' });

  assert.equal(res.status, 201);
  assert.equal(seen[0].prompt, 'desert sand');
  assert.ok(!pool.calls.some((c) => /FROM biomes/i.test(c.sql)));
});

test('an unknown biome name degrades to the plain base prompt rather than failing', async () => {
  const seen = captureGenerate();
  __setPool(mockPool([[/FROM biomes/i, () => ({ rows: [] })], INSERT_JOB]));

  const res = await request(app).post('/api/tile-jobs').set(...AUTH)
    .send({ tile_type: 'sand', base_prompt: 'desert sand', biome: 'Atlantis' });

  assert.equal(res.status, 201);
  assert.equal(seen[0].prompt, 'desert sand');
});

test('entity jobs get biome context too', async () => {
  const seen = captureGenerate();
  __setPool(mockPool([[/FROM biomes/i, () => ({ rows: [BIOME_ROW] })], ENTITY, INSERT_JOB]));

  const res = await request(app).post('/api/entity-jobs').set(...AUTH)
    .send({ entity_type: 'dead_tree', base_prompt: 'a bleached dead tree', biome: 'Arid Dunes' });

  assert.equal(res.status, 201);
  assert.match(seen[0].prompt, /^a bleached dead tree, .*, ochre, gold palette$/);
  assert.equal(seen[0].avoid, 'grass');
  assert.equal(seen[0].kind, 'prop');
});
