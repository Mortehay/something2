// Stored forge-assets jobs and their admin routes, against the private test DB and a fake service.
require('./helpers/auth.js');
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const { signToken } = require('../src/auth/tokens.js');
const { ForgeError } = require('../src/services/forgeClient.js');
const { createForgeJobs, assetName } = require('../src/services/forgeJobs.js');
const { setSetting } = require('../src/services/gameSettings.js');
const forgeRoutes = require('../src/api/forgeRoutes.js');
const { privateTestDb } = require('./helpers/privateTestDb.js');

const { url: DB_URL, skip: SKIP } = privateTestDb();
let pool;
let admin;
let player;

// A stand-in for the service: `sent` is what reached it, `loseAnswer` drops the reply after that.
function fakeForge() {
  const f = {
    configured: true, sent: [], jobs: new Map(), assets: [], down: null, loseAnswer: false, refuse: null,
    concepts: [{ id: 'gothic-horror-in-colour', title: 'Gothic', preset: false }, { id: 'anime', title: 'Anime', preset: true }],
    count: (tool) => f.sent.filter((s) => s.tool === tool).length,
    async call(tool, args) {
      if (f.down) throw new ForgeError(f.down, 'service problem');
      f.sent.push({ tool, args });
      if (tool === 'concept_get') {
        const c = f.concepts.find((x) => x.id === args.concept);
        if (!c) throw new ForgeError('tool_error', `No concept ${args.concept}.`);
        return { ...c, image: 'pixels' };
      }
      if (tool === 'concept_list') return f.concepts;
      if (tool === 'concept_update') throw new ForgeError('tool_error', 'Presets can not be changed.');
      if (tool === 'job_list') return [...f.jobs.values()].reverse();
      if (tool === 'asset_list') return f.assets;
      if (tool === 'asset_get') return { links: { 'final.webp': '/files/x/v001/final.webp' } };
      if (tool === 'job_get' || tool === 'job_cancel') {
        const j = f.jobs.get(args.jobId);
        if (!j) throw new ForgeError('tool_error', `No job with id ${args.jobId}.`);
        if (tool === 'job_cancel') j.state = 'cancelled';
        return j;
      }
      if (f.refuse) throw new ForgeError('tool_error', f.refuse);
      const job = { id: crypto.randomUUID(), state: 'queued', versions: [], request: args };
      f.jobs.set(job.id, job);
      if (f.loseAnswer) throw new ForgeError('unreachable', 'no answer');
      return { jobId: job.id };
    },
    async download(link) { f.sent.push({ tool: 'download', args: link }); return { buffer: Buffer.from('RIFF'), contentType: f.fileType || 'image/webp' }; },
  };
  return f;
}
const finish = (job) => Object.assign(job, { state: 'done', progress: { done: 1, total: 1 }, versions: [{ name: job.request.name, version: 'v001' }] });

async function makeUser(role) {
  const username = `forge-${role}-${crypto.randomUUID()}`;
  const { rows: [u] } = await pool.query("INSERT INTO users (username, password_hash, role) VALUES ($1, 'x', $2) RETURNING id, token_version", [username, role]);
  return { id: u.id, auth: `Bearer ${signToken({ userId: u.id, username, role, tokenVersion: u.token_version })}` };
}

test.before(async () => {
  if (!DB_URL) return;
  pool = new Pool({ connectionString: DB_URL, max: 4 });
  admin = await makeUser('admin');
  player = await makeUser('player');
});
test.after(async () => {
  if (!pool) return;
  await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [[admin.id, player.id]]);
  await pool.end();
});

const needDb = (name, fn) => test(name, async (t) => {
  if (SKIP) return t.skip(SKIP);
  await pool.query('DELETE FROM forge_jobs');
  await pool.query("DELETE FROM game_settings WHERE key = 'forge_concept'");
  return fn(t);
});
const setup = (opts) => { const forge = fakeForge(); return { forge, jobs: createForgeJobs({ pool, client: forge, sendingGraceMs: 0, ...opts }) }; };
const PIC = { tool: 'generate_image', purpose: 'art', ref: 'item:1', label: 'Iron Sword', args: { kind: 'icon', prompt: 'a sword' } };

test('assetName always gives a name the service accepts', () => {
  for (const [label, id] of [['Iron Sword', 7], ['  Гном!! ', 8], ['a'.repeat(200), 2147483647], [`${'b'.repeat(51)} c`, 1234567890], ['x--y__z', 1]]) {
    const n = assetName(label, id);
    assert.match(n, /^s2-[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(n.length <= 64 && n.endsWith(`-${id}`), n);
  }
});

needDb('submit sends the chosen concept and a unique s2- name, and stores the job id', async () => {
  const { forge, jobs } = setup();
  await setSetting(pool, 'forge_concept', 'anime');
  const row = await jobs.submit(PIC);
  const { args } = forge.sent.find((s) => s.tool === 'generate_image');
  assert.deepStrictEqual(args, { kind: 'icon', prompt: 'a sword', name: `s2-iron-sword-${row.id}`, concept: 'anime' });
  assert.strictEqual(row.state, 'queued');
  assert.ok(forge.jobs.has(row.forge_job_id));
});

needDb('a concept that no longer exists fails before anything is sent or stored', async () => {
  const { forge, jobs } = setup();
  await setSetting(pool, 'forge_concept', 'deleted-one');
  await assert.rejects(jobs.submit(PIC), { code: 'tool_error' });
  assert.strictEqual(forge.count('generate_image'), 0);
  assert.strictEqual((await jobs.list()).length, 0);
});

needDb('two clicks at once make one job', async () => {
  const { forge, jobs } = setup();
  const got = await Promise.allSettled([jobs.submit(PIC), jobs.submit(PIC)]);
  assert.deepStrictEqual(got.map((g) => g.status).sort(), ['fulfilled', 'rejected']);
  assert.strictEqual(got.find((g) => g.status === 'rejected').reason.code, 'already_running');
  assert.strictEqual(forge.count('generate_image'), 1);
  await jobs.submit({ ...PIC, ref: 'item:2' });
  assert.strictEqual(forge.count('generate_image'), 2);
});

needDb('a refusal marks the row failed, and the same thing can be started again', async () => {
  const { forge, jobs } = setup();
  forge.refuse = 'width: too big';
  await assert.rejects(jobs.submit(PIC), { code: 'tool_error' });
  const [row] = await jobs.list();
  assert.deepStrictEqual([row.state, row.error], ['failed', 'width: too big']);
  assert.ok(row.finished_at);
  forge.refuse = null;
  await jobs.submit(PIC);
});

needDb('after a restart, a job whose answer was lost is found by name and not sent again', async () => {
  const { forge, jobs } = setup();
  forge.loseAnswer = true;
  await assert.rejects(jobs.submit(PIC), { code: 'unreachable' });
  assert.strictEqual((await jobs.list())[0].state, 'sending');
  finish([...forge.jobs.values()][0]);
  const afterRestart = createForgeJobs({ pool, client: forge, sendingGraceMs: 0 });
  await afterRestart.refreshOpen();
  const [row] = await afterRestart.list();
  assert.strictEqual(row.state, 'done');
  assert.deepStrictEqual(row.versions, [{ name: row.asset_name, version: 'v001' }]);
  assert.strictEqual(forge.count('generate_image'), 1);
});

needDb('a lost job that left the recent list is found in the library; one never received fails', async () => {
  const { forge, jobs } = setup();
  forge.loseAnswer = true;
  await assert.rejects(jobs.submit(PIC));
  await assert.rejects(jobs.submit({ ...PIC, ref: 'item:2' }));
  const [second, first] = await jobs.list();
  forge.jobs.clear();
  forge.assets = [{ name: first.asset_name, versions: [{ version: 'v001' }] }];
  await jobs.refreshOpen();
  assert.strictEqual((await jobs.get(first.id)).state, 'done');
  const lost = await jobs.get(second.id);
  assert.strictEqual(lost.state, 'failed');
  assert.match(lost.error, /never received/);
});

needDb('a job still being sent is not judged lost', async () => {
  const { forge, jobs } = setup({ sendingGraceMs: 60000 });
  forge.loseAnswer = true;
  await assert.rejects(jobs.submit(PIC));
  forge.jobs.clear();
  await jobs.refreshOpen();
  assert.strictEqual((await jobs.list())[0].state, 'sending');
});

needDb('while the service is down open jobs stay open, then finish', async () => {
  const { forge, jobs } = setup();
  const row = await jobs.submit(PIC);
  forge.down = 'unreachable';
  await assert.rejects(jobs.refreshOpen(), { code: 'unreachable' });
  assert.strictEqual((await jobs.get(row.id)).state, 'queued');
  forge.down = null;
  finish(forge.jobs.get(row.forge_job_id));
  await jobs.refreshOpen();
  assert.strictEqual((await jobs.get(row.id)).state, 'done');
});

needDb('cancel stops the job, and a finished job stays finished', async () => {
  const { forge, jobs } = setup();
  const a = await jobs.submit(PIC);
  assert.strictEqual((await jobs.cancel(a.id)).state, 'cancelled');
  const b = await jobs.submit(PIC);
  finish(forge.jobs.get(b.forge_job_id));
  await jobs.refreshOpen();
  assert.strictEqual((await jobs.cancel(b.id)).state, 'done');
  assert.strictEqual(forge.count('job_cancel'), 1);
  await assert.rejects(jobs.cancel(2147483647), { code: 'not_found' });
});

function appWith(forge, jobs) {
  const app = express();
  app.use(express.json());
  app.use('/f', forgeRoutes(pool, { client: forge, jobs }));
  const as = (who) => (method, path, body) => {
    const r = request(app)[method](`/f${path}`);
    if (who) r.set('Authorization', who.auth);
    return body === undefined ? r : r.send(body);
  };
  return { app, as };
}

needDb('every route refuses players and visitors, and nothing reaches the service', async () => {
  const { forge, jobs } = setup();
  const { as } = appWith(forge, jobs);
  const routes = [['get', '/status'], ['get', '/concepts'], ['get', '/concepts/anime'], ['post', '/concepts', { title: 'x' }],
    ['patch', '/concepts/anime', { title: 'x' }], ['put', '/concept', { concept: 'anime' }], ['put', '/concepts/anime/sound', { voices: 'x' }], ['get', '/jobs'],
    ['post', '/jobs/test', {}], ['post', '/jobs/1/cancel', {}], ['get', '/jobs/1/preview']];
  for (const r of routes) {
    await as(player)(...r).expect(403);
    await as(null)(...r).expect(401);
  }
  assert.strictEqual(forge.sent.length, 0);
});

needDb('choosing a concept checks it exists, then saves it', async () => {
  const { forge, jobs } = setup();
  const as = appWith(forge, jobs).as(admin);
  await as('put', '/concept', { concept: 'nope' }).expect(400);
  await as('put', '/concept', {}).expect(400);
  assert.strictEqual((await as('get', '/concepts').expect(200)).body.chosen, 'gothic-horror-in-colour');
  await as('put', '/concept', { concept: 'anime' }).expect(200, { chosen: 'anime' });
  forge.concepts = forge.concepts.filter((c) => c.id !== 'anime');
  const { body } = await as('get', '/concepts').expect(200);
  assert.deepStrictEqual([body.chosen, body.chosenExists], ['anime', false]);
});

needDb('a refused service token is never answered as 401', async () => {
  const { forge, jobs } = setup();
  const as = appWith(forge, jobs).as(admin);
  forge.down = 'unauthorized';
  await as('get', '/concepts').expect(502);
  const { body } = await as('get', '/status').expect(200);
  assert.deepStrictEqual([body.connected, body.code], [false, 'unauthorized']);
  forge.down = 'not_configured';
  await as('post', '/jobs/test', {}).expect(503);
});

needDb('concept texts are checked, and the service\'s refusal of a preset is passed on', async () => {
  const { forge, jobs } = setup();
  const as = appWith(forge, jobs).as(admin);
  for (const bad of [{}, { title: ' ' }, { title: 'x'.repeat(81) }, { title: 'ok', image: 'x'.repeat(1001) }, { title: 'ok', image: 5 }]) {
    await as('post', '/concepts', bad).expect(400);
  }
  assert.strictEqual(forge.sent.length, 0);
  const { body } = await as('patch', '/concepts/anime', { image: 'new' }).expect(400);
  assert.strictEqual(body.error, 'Presets can not be changed.');
});

needDb('test picture: made, shown, and only pictures are passed on', async () => {
  const { forge, jobs } = setup();
  const as = appWith(forge, jobs).as(admin);
  await as('post', '/jobs/test', { prompt: 'x' }).expect(400);
  const { body: job } = await as('post', '/jobs/test', { concept: 'anime' }).expect(202);
  assert.strictEqual(job.concept, 'anime');
  await as('post', '/jobs/test', {}).expect(409);
  await as('get', `/jobs/${job.id}/preview`).expect(404);
  finish([...forge.jobs.values()][0]);
  await jobs.refreshOpen();
  await as('get', `/jobs/${job.id}/preview`).expect(200).expect('Content-Type', 'image/webp');
  forge.fileType = 'text/html';
  await as('get', `/jobs/${job.id}/preview`).expect(502);
  await as('get', '/jobs/abc/preview').expect(404);
  const { body } = await as('get', '/jobs').expect(200);
  assert.strictEqual(body.jobs[0].state, 'done');
});

needDb('a sound style is saved per concept, ready-made ones included, and leaves the others alone', async () => {
  const { forge, jobs } = setup();
  const as = appWith(forge, jobs).as(admin);
  try {
    const gothic = (await as('get', '/concepts/gothic-horror-in-colour').expect(200)).body.sound;
    assert.ok(gothic.voices && gothic.effects && gothic.music, 'the game\'s own concept has one from the start');
    assert.deepStrictEqual((await as('get', '/concepts/anime').expect(200)).body.sound, {});
    const bright = { voices: 'bright and playful', effects: '', music: '' };
    await as('put', '/concepts/anime/sound', { voices: 'bright and playful' }).expect(200, { sound: bright });
    assert.deepStrictEqual((await as('get', '/concepts/anime').expect(200)).body.sound, bright);
    assert.deepStrictEqual((await as('get', '/concepts/gothic-horror-in-colour').expect(200)).body.sound, gothic);
    await as('put', '/concepts/nope/sound', { voices: 'x' }).expect(400);
    await as('put', '/concepts/anime/sound', { voices: 'x'.repeat(201) }).expect(400);
    await as('put', '/concepts/anime/sound', { voices: 5 }).expect(400);
  } finally {
    await pool.query("DELETE FROM game_settings WHERE key = 'forge_sound_styles'");
  }
});
