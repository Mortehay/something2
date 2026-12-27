// Pictures from forge-assets: conversion, storing once, restarts, and the art queue on top.
require('./helpers/auth.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const sharp = require('sharp');
const { createForgeImages, toGamePng } = require('../src/services/forgeImages.js');
const { createForgeJobs } = require('../src/services/forgeJobs.js');
const { objectArgs, tileArgs } = require('../src/services/forgePrompt.js');
const { alphaProfile } = require('../src/services/pngAlpha.js');
const queue = require('../src/services/artJobQueue.js');
const { dispatch, requestChangedSinceFailure } = require('../src/services/artDispatcher.js');
const { classify } = require('../src/services/artFailures.js');
const { withAdvisoryLock, ART_JOBS_LOCK_KEY } = require('./helpers/advisoryLock.js');
const { privateTestDb } = require('./helpers/privateTestDb.js');
const { fakeForge, fakeStore, picture } = require('./helpers/fakeForge.js');

const { url: DB_URL, skip } = privateTestDb();
const pool = DB_URL ? new Pool({ connectionString: DB_URL, max: 6 }) : null;
test.after(async () => { if (pool) await pool.end(); });

function setup() {
  const forge = fakeForge();
  const store = fakeStore();
  const jobs = createForgeJobs({ pool, client: forge });
  const images = () => createForgeImages({ pool, client: forge, jobs, store, pollMs: 5 });
  return { forge, store, jobs, images: images(), restarted: images };
}
const OBJECT = objectArgs({ phrase: 'an oak', kind: 'prop', seed: 1 });
const TILE = tileArgs({ base: 'grass', seed: 1 });
const spec = (args = OBJECT) => ({ purpose: 'art', ref: crypto.randomUUID(), label: 'Oak', args });

test('a cutout becomes 8-bit RGBA, trimmed; a tile becomes opaque at the asked size', async () => {
  const deep = await sharp(await picture({ width: 400, height: 400, transparent: true })).toColourspace('rgb16').png({ progressive: true }).toBuffer();
  const object = await toGamePng(deep, { object: true });
  assert.deepEqual([object[24], object[25], object[28]], [8, 6, 0], 'bit depth, RGBA, not interlaced');
  assert.ok((await sharp(object).metadata()).width < 200, 'the empty space is trimmed off');
  const tile = await toGamePng(await picture({ width: 300, height: 300 }), { object: false, width: 512, height: 512 });
  const meta = await sharp(tile).metadata();
  assert.deepEqual([meta.width, meta.height, tile[25]], [512, 512, 6]);
  assert.equal(alphaProfile(tile).transparentPct, 0);
});

test('a file that is not a PNG, or an object with its background, is refused', async () => {
  const webp = await sharp(await picture({ transparent: true })).webp().toBuffer();
  await assert.rejects(toGamePng(webp, { object: true }), /not a PNG/);
  await assert.rejects(toGamePng((await picture({ transparent: true })).subarray(0, 60), { object: true }), /could not be read/);
  await assert.rejects(toGamePng(await picture({}), { object: true }), /only 0\.0% transparent/);
  const chunky = await picture({ width: 400, height: 600 });
  assert.ok(await toGamePng(chunky, { object: true, width: 1024, height: 1024 }), 'a cutout cropped to a solid object is fine');
  await assert.rejects(toGamePng(await picture({ width: 1024, height: 1024 }), { object: true, width: 1024, height: 1024 }), /only 0\.0%/);
});

test('make stores the picture and returns its key', { skip }, async () => {
  const { store, images } = setup();
  const object = await images.make(spec());
  assert.match(object.image_key, /^sprites\/objects\/s2-oak-\d+\/forge_\d+\/static\.png$/);
  assert.ok(store.files.has(object.image_key));
  assert.match((await images.make(spec(TILE))).image_key, /^sprites\/tiles\//);
});

test('after a restart the same job is picked up, open or finished, and stored once', { skip }, async () => {
  const { forge, store, jobs, images, restarted } = setup();
  forge.autoFinish = false;
  const s = spec();
  await images.start(s);
  forge.autoFinish = true;
  const first = await restarted().make(s);
  assert.equal(forge.count('generate_image'), 1);
  assert.deepEqual(await restarted().make(s), first);
  assert.equal(forge.count('generate_image'), 1);
  assert.equal(forge.count('download'), 1);
  assert.equal(store.files.size, 1);
  await images.make({ ...s, resumeOpenOnly: true });
  assert.equal(forge.count('generate_image'), 2, 'a bulk run draws a finished one again');
  assert.equal((await jobs.latest(s.purpose, s.ref)).state, 'done');
});

test('a changed request replaces the open job instead of waiting for the old picture', { skip }, async () => {
  const { forge, images } = setup();
  forge.autoFinish = false;
  const s = spec();
  await images.start(s);
  forge.autoFinish = true;
  await images.make({ ...s, args: { ...s.args, seed: 2 } });
  assert.equal(forge.count('job_cancel'), 1);
  assert.equal(forge.sent.filter((x) => x.tool === 'generate_image')[1].args.seed, 2);
});

test('the editor document: queued, done with a warning, and the reason when refused', { skip }, async () => {
  const { forge, images } = setup();
  forge.autoFinish = false;
  const row = await images.start(spec());
  const id = `forge_${row.id}`;
  assert.equal((await images.document(id)).status, 'queued');
  forge.down = 'unreachable';
  assert.equal((await images.document(id)).status, 'running', 'a service that is away does not fail the job');
  forge.down = null;
  forge.autoFinish = true;
  forge.check = { verdict: 'bad', summary: 'The subject is cut off.' };
  const done = await images.document(id);
  assert.equal(done.status, 'done');
  assert.equal(done.result.warning, 'The subject is cut off.');

  forge.noCutout = true;
  const second = await images.start(spec());
  const refused = await images.document(`forge_${second.id}`);
  assert.equal(refused.status, 'error');
  assert.match(refused.error, /did not remove the background/);
  for (const bad of ['forge_0', 'forge_x', 'forge_99999999999', 'forge_-1']) assert.equal((await images.document(bad)).status, 'error');
});

test('unattended work refuses a picture the service calls bad', { skip }, async () => {
  const { forge, images } = setup();
  forge.check = { verdict: 'bad', summary: 'The subject is cut off.' };
  await assert.rejects(images.make(spec()), (err) => {
    const c = classify(err.message);
    return c.kind === 'content_check' && c.retryable === false && c.action === 'reseed';
  });
});

test('service trouble is classified as retryable, with where to look', () => {
  assert.equal(classify('Forge Assets did not answer. Is the asset computer on?').kind, 'unreachable');
  const auth = classify('Forge Assets refused our token. Check FORGE_ASSETS_TOKEN.');
  assert.deepEqual([auth.kind, auth.retryable, auth.action], ['auth', true, 'fix_config']);
  assert.equal(classify('The picture is only 3.0% transparent; the background was not removed').action, 'reseed');
});

test('the art queue draws forge jobs, writes the catalog and the history, and ignores provider pins', { skip }, async () => {
  const { forge, images } = setup();
  await withAdvisoryLock(pool, ART_JOBS_LOCK_KEY, async () => {
    await pool.query('DELETE FROM art_jobs');
    const skill = { key: require('../seeds/data/skills.js').SKILLS[0].id };
    try {
      const [job] = await queue.enqueue(pool, [{ kind: 'skill', key: skill.key }], { backend: 'forge', providerId: 1 });
      assert.equal(job.provider_id, null);
      const out = await dispatch(pool, { provider: null, forgeImages: images });
      assert.equal(out.done, 1, JSON.stringify(out.results));
      const { rows: [art] } = await pool.query("SELECT image, provider_id FROM catalog_art WHERE subject_kind = 'skill' AND subject_key = $1", [skill.key]);
      assert.equal(art.image, out.results[0].imageKey);
      assert.equal(art.provider_id, null);
      const { rows: [h] } = await pool.query('SELECT * FROM art_generations WHERE art_job_id = $1', [job.id]);
      const sent = forge.sent.find((x) => x.tool === 'generate_image').args;
      assert.equal(h.composed_prompt, sent.prompt);
      assert.equal(h.params.concept, sent.concept);

      await pool.query("UPDATE art_generations SET outcome = 'failed' WHERE id = $1", [h.id]);
      const row = { ...job, backend: 'forge' };
      assert.equal(await requestChangedSinceFailure(pool, row, { concept: sent.concept }), false);
      assert.equal(await requestChangedSinceFailure(pool, row, { concept: 'another-style' }), true);
    } finally {
      await pool.query('DELETE FROM art_jobs');
      await pool.query("DELETE FROM catalog_art WHERE subject_kind = 'skill' AND subject_key = $1", [skill.key]);
    }
  });
});
