const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const { Pool } = require('pg');
const spritePromptRoutes = require('../src/api/spritePromptRoutes.js');
const desc = require('../src/services/artPromptDescriptions.js');

// The Sprite tab's per-row prompt actions: Regenerate (one text-model call),
// an edit, and Revert. A fake describer only; never the box's /api/text.

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;

const WOLF = 'sx_spr_wolf';
const DEFAULT = 'sx spr wolf, gold';

let pool;
const wipe = async () => {
  await pool.query("DELETE FROM art_prompt_descriptions WHERE subject_key LIKE 'sx_spr_%'");
  await pool.query("DELETE FROM sprite_prompt_optins WHERE subject_key LIKE 'sx_spr_%'");
};
test.before(async () => {
  if (skip) return;
  pool = new Pool({ connectionString: url, max: 4 });
  await wipe();
  await pool.query("DELETE FROM vfx_effects WHERE name LIKE 'sx_spr_%'");
  await pool.query("INSERT INTO vfx_effects (name, shape, color) VALUES ($1, 'bolt', '#d4a017')", [WOLF]);
});
test.after(async () => {
  if (skip) return;
  await wipe();
  await pool.query("DELETE FROM vfx_effects WHERE name LIKE 'sx_spr_%'");
  await pool.end();
});

function fakeDescriber({ busy = false, fail = null } = {}) {
  const calls = [];
  return {
    calls,
    describeSubject: async (_db, subject, opts) => {
      calls.push({ subject, opts });
      if (busy) throw Object.assign(new Error('text service answered 503'), { busy: true });
      if (fail) throw new Error(fail);
      return { text: `lean ${subject.name} mid-stride`, model: 'fake-qwen' };
    },
  };
}

const allow = (_req, _res, next) => next();
function appWith({ describer = fakeDescriber(), guard = allow, db = null, timeoutMs } = {}) {
  const app = express();
  app.use('/p', spritePromptRoutes(db || pool, guard, { describer, ...(timeoutMs ? { timeoutMs } : {}) }));
  return { app, describer };
}

test('POST regenerate writes a Sprite-tab version and answers the new prompt', { skip }, async () => {
  await wipe();
  const { app, describer } = appWith();
  const before = (await desc.listAll(pool, 'vfx', WOLF)).length;
  const r = await request(app).post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, {
    kind: 'vfx', key: WOLF, prompt: `lean ${WOLF} mid-stride`, source: 'description', model: 'fake-qwen',
  });
  assert.equal(describer.calls.length, 1, 'one attempt');
  const all = await desc.listAll(pool, 'vfx', WOLF);
  assert.equal(all.length, before + 1);
  assert.equal(all[0].origin, 'sprite');
  assert.equal(all[0].active, true);
});

test('a busy text model answers 409 "text model busy" and writes nothing', { skip }, async () => {
  await wipe();
  const { app, describer } = appWith({ describer: fakeDescriber({ busy: true }) });
  const r = await request(app).post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'text model busy: text service answered 503');
  assert.equal(describer.calls.length, 1, 'no waiting, no retry');
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
  const other = await request(appWith({ describer: fakeDescriber({ fail: 'describer returned nothing usable' }) }).app)
    .post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(other.status, 502);
  assert.equal(other.body.error, 'describer returned nothing usable');
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
});

test('PUT saves an edit as a new version; DELETE reverts to the template', { skip }, async () => {
  await wipe();
  const { app } = appWith();
  const put = await request(app).put(`/p/vfx/${WOLF}`).send({ text: '  a hunched grey wolf  ' });
  assert.equal(put.status, 201, JSON.stringify(put.body));
  assert.deepEqual(put.body, { prompt: 'a hunched grey wolf', source: 'description' });
  const second = await request(app).put(`/p/vfx/${WOLF}`).send({ text: 'a howling grey wolf' });
  assert.equal(second.status, 201);
  const all = await desc.listAll(pool, 'vfx', WOLF);
  assert.equal(all.length, 2);
  assert.ok(all.every((d) => d.origin === 'sprite'));
  assert.equal((await desc.getActive(pool, 'vfx', WOLF)).text, 'a howling grey wolf');

  const del = await request(app).delete(`/p/vfx/${WOLF}`);
  assert.equal(del.status, 200);
  assert.deepEqual(del.body, { cleared: true, prompt: DEFAULT, source: 'template' });
  assert.equal(await desc.getActive(pool, 'vfx', WOLF), null);
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 2, 'older versions stay readable');
  const again = await request(app).delete(`/p/vfx/${WOLF}`);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { cleared: false, prompt: DEFAULT, source: 'template' });
});

test('PUT refuses a 401-char prompt with 400 and stores nothing', { skip }, async () => {
  await wipe();
  const { app } = appWith();
  for (const text of ['x'.repeat(401), '   ', undefined]) {
    // eslint-disable-next-line no-await-in-loop
    const r = await request(app).put(`/p/vfx/${WOLF}`).send(text === undefined ? {} : { text });
    assert.equal(r.status, 400, JSON.stringify(text));
    assert.equal(r.body.error, 'prompt must be 1-400 characters');
  }
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
  assert.equal((await request(app).put(`/p/vfx/${WOLF}`).send({ text: 'y'.repeat(400) })).status, 201);
});

test('unknown kind 400, a creature is not an effect, unknown subject 404', { skip }, async () => {
  await wipe();
  const { app, describer } = appWith();
  const kind = await request(app).post(`/p/item/${WOLF}/regenerate`);
  assert.equal(kind.status, 400);
  assert.equal(kind.body.error, 'unknown prompt kind');
  assert.equal((await request(app).post(`/p/entity/${WOLF}/regenerate`)).status, 400);
  const missing = await request(app).post('/p/vfx/sx_spr_nobody/regenerate');
  assert.equal(missing.status, 404);
  assert.equal((await request(app).put('/p/vfx/sx_spr_nobody').send({ text: 'x' })).status, 404);
  assert.equal((await request(app).delete('/p/vfx/sx_spr_nobody')).status, 404);
  assert.equal((await request(app).post('/p/vfx/not_an_effect/regenerate')).status, 404);
  assert.equal(describer.calls.length, 0);
});

test('routes are admin-only', { skip }, async () => {
  await wipe();
  const { app, describer } = appWith({ guard: (_req, res) => res.status(403).json({ error: 'admin only' }) });
  for (const [m, p] of [['post', `/p/vfx/${WOLF}/regenerate`], ['put', `/p/vfx/${WOLF}`], ['delete', `/p/vfx/${WOLF}`]]) {
    // eslint-disable-next-line no-await-in-loop
    assert.equal((await request(app)[m](p).send({ text: 'x' })).status, 403, `${m} ${p}`);
  }
  assert.equal(describer.calls.length, 0);
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
});

test('a text model that never answers is cut at the route timeout: 409 "text model busy", nothing written', { skip }, async () => {
  await wipe();
  const seen = [];
  const describer = { describeSubject: (_db, _s, opts) => { seen.push(opts); return new Promise(() => {}); } };
  const started = Date.now();
  const r = await request(appWith({ describer, timeoutMs: 60 }).app).post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(r.status, 409);
  assert.match(r.body.error, /^text model busy: /);
  assert.ok(Date.now() - started < 5000, 'bounded, not the provider default');
  assert.equal(seen[0].timeoutMs, 60, 'the bound reaches the text provider too');
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
  // The route default is 75 s, under a proxy's ~100 s cut.
  const dflt = [];
  await request(appWith({ describer: { describeSubject: async (_db, s, opts) => { dflt.push(opts); return { text: 'x wolf', model: 'm' }; } } }).app)
    .post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(dflt[0].timeoutMs, 75000);
});

test('a second Regenerate while one is running answers 409 "already regenerating"; one version is written', { skip }, async () => {
  await wipe();
  let release;
  const gate = new Promise((r) => { release = r; });
  let calls = 0;
  const describer = { describeSubject: async () => { calls += 1; await gate; return { text: 'a gated wolf', model: 'm' }; } };
  const { app } = appWith({ describer });
  const first = request(app).post(`/p/vfx/${WOLF}/regenerate`).then((x) => x);
  for (let i = 0; i < 200 && calls === 0; i++) await new Promise((r) => setTimeout(r, 5));
  const second = await request(app).post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(second.status, 409);
  assert.equal(second.body.error, 'already regenerating');
  release();
  assert.equal((await first).status, 200);
  assert.equal(calls, 1);
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 1);
  // Released afterwards: the next press runs.
  assert.equal((await request(app).post(`/p/vfx/${WOLF}/regenerate`)).status, 200);
});

test('a unique-index race on the active description answers 409, never a raw 502', { skip }, async () => {
  await wipe();
  const racing = {
    query: (...a) => pool.query(...a),
    connect: async () => {
      const c = await pool.connect();
      return {
        query: (sql, params) => (/INSERT INTO art_prompt_descriptions/.test(sql)
          ? Promise.reject(Object.assign(new Error('duplicate key value violates unique constraint'), { code: '23505' }))
          : c.query(sql, params)),
        release: () => c.release(),
      };
    },
  };
  const { app } = appWith({ db: racing });
  const regen = await request(app).post(`/p/vfx/${WOLF}/regenerate`);
  assert.equal(regen.status, 409);
  assert.equal(regen.body.error, 'already regenerating');
  const put = await request(app).put(`/p/vfx/${WOLF}`).send({ text: 'an edited wolf' });
  assert.equal(put.status, 409);
  assert.equal((await desc.listAll(pool, 'vfx', WOLF)).length, 0);
});
