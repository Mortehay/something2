// Drawing queued effects, against the private test DB with a fake forge-assets.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { Pool } = require('pg');
const jobs = require('../src/services/effectSpriteJobs.js');
const { createEffectDispatcher } = require('../src/services/effectDispatcher.js');
const { ForgeError } = require('../src/services/forgeClient.js');
const { ForgeJobError } = require('../src/services/forgeJobs.js');

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;
const LOCK = 8472001; // shared with the other effect test files

let pool; let lockClient; let picture;
test.before(async () => {
  if (skip) return;
  pool = new Pool({ connectionString: url });
  lockClient = await pool.connect();
  await lockClient.query('SELECT pg_advisory_lock($1)', [LOCK]);
  picture = await sharp({ create: { width: 100, height: 100, channels: 3, background: 'black' } })
    .composite([{ input: { create: { width: 40, height: 40, channels: 3, background: 'orange' } }, left: 30, top: 30 }]).png().toBuffer();
});
test.after(async () => {
  if (skip) return;
  await pool.query('DELETE FROM effect_sprite_jobs');
  await lockClient.query('SELECT pg_advisory_unlock($1)', [LOCK]);
  lockClient.release();
  await pool.end();
});

function setup({ make, prompts, retryMs } = {}) {
  const made = [];
  const saved = new Map();
  const images = { make: async (spec) => { made.push(spec); if (make) await make(spec, made.length); return { image_key: 'objects/pic.png' }; } };
  const store = { readObject: async () => picture, putObject: async (k, b) => { saved.set(k, b); } };
  const dispatcher = createEffectDispatcher({ db: pool, images: () => images, store, prompts, retryMs });
  return { dispatcher, made, saved };
}
const queue = async (...targets) => {
  await pool.query('DELETE FROM effect_sprite_jobs');
  return (await jobs.enqueue(pool, targets.map(([name, extra]) => ({ subject_kind: 'vfx', name, ...extra })))).queued;
};
const rowOf = async (id) => (await pool.query('SELECT * FROM effect_sprite_jobs WHERE id = $1', [id])).rows[0];

test('every queued effect is drawn once, stored, and waits for approval', { skip }, async () => {
  const [a, b] = await queue(['bolt_fire', { prompt: 'an ember bolt' }], ['spark_hit']);
  const { dispatcher, made, saved } = setup();
  await dispatcher.kick();
  assert.deepEqual(made.map((m) => [m.purpose, m.ref]), [['effect', String(a.id)], ['effect', String(b.id)]]);
  assert.match(made[0].args.prompt, /^an ember bolt, /);
  const row = await rowOf(a.id);
  assert.equal(row.status, 'done');
  assert.ok(saved.has(row.image_key));
  assert.equal(row.atlas.frames, 1);
  const { columns } = await (async () => {
    const before = (await pool.query("SELECT * FROM vfx_effects WHERE name = 'bolt_fire'")).rows[0];
    try { return await jobs.approve(pool, a.id); } finally {
      await pool.query('UPDATE vfx_effects SET sprite_image=$1, sprite_frames=$2, sprite_additive=$3, sprite_loop=$4, sprite_fps=$5, sprite_stretch=$6 WHERE name=$7',
        [before.sprite_image, before.sprite_frames, before.sprite_additive, before.sprite_loop, before.sprite_fps, before.sprite_stretch, 'bolt_fire']);
    }
  })();
  assert.equal(columns.sprite_frames, 1);
});

test('a picture that cannot be made fails only its own effect', { skip }, async () => {
  const [a, b] = await queue(['bolt_fire'], ['bolt_ice']);
  const { dispatcher } = setup({ make: async (_s, n) => { if (n === 1) throw new ForgeJobError('job_failed', 'out of memory'); } });
  await dispatcher.kick();
  assert.deepEqual([(await rowOf(a.id)).status, (await rowOf(a.id)).error], ['failed', 'out of memory']);
  assert.equal((await rowOf(b.id)).status, 'done');
});

test('while the service is away the effect waits, and is tried again by itself', { skip }, async () => {
  const [a] = await queue(['bolt_fire']);
  const { dispatcher, made } = setup({ retryMs: 30, make: async (_s, n) => { if (n === 1) throw new ForgeError('unreachable', 'away'); } });
  await dispatcher.kick();
  assert.equal((await rowOf(a.id)).status, 'queued');
  // The retry timer does not hold the process open, so the test does.
  for (let i = 0; i < 200 && (await rowOf(a.id)).status !== 'done'; i += 1) await new Promise((r) => { setTimeout(r, 20); });
  assert.equal((await rowOf(a.id)).status, 'done');
  assert.deepEqual(made.map((m) => m.ref), [String(a.id), String(a.id)]);
});

test('an asked-for prompt is written first and is what gets drawn; a failed one is not drawn', { skip }, async () => {
  const [a, b] = await queue(['bolt_fire', { needsPrompt: true }], ['bolt_ice', { needsPrompt: true }]);
  const prompts = { regeneratePrompt: async (_db, _k, key) => { if (key === 'bolt_ice') throw new Error('no answer'); return { text: 'a comet of embers' }; } };
  const { dispatcher, made } = setup({ prompts });
  await dispatcher.kick();
  assert.equal(made.length, 1);
  assert.match(made[0].args.prompt, /^a comet of embers, /);
  assert.equal((await rowOf(a.id)).status, 'done');
  assert.deepEqual([(await rowOf(b.id)).status, (await rowOf(b.id)).error], ['failed', 'no answer']);
});

test('a row left running by a stopped process is taken up again only on request', { skip }, async () => {
  const [a] = await queue(['bolt_fire']);
  await jobs.claimNext(pool);
  const { dispatcher, made } = setup();
  await dispatcher.kick();
  assert.equal(made.length, 0);
  assert.equal(await dispatcher.resumeInterrupted(), 1);
  await dispatcher.kick();
  assert.equal((await rowOf(a.id)).status, 'done');
});
