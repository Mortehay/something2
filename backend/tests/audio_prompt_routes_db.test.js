require('./helpers/auth.js');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { worldMusicStyle } = require('../src/services/audioPromptContext');
const request = require('supertest');
const { Pool } = require('pg');
const { app, __setPool } = require('../src/index.js');
const { signToken } = require('../src/auth/tokens.js');
// The same singleton audioRoutes.js and audioPromptWriter.js both
// `require('../services/audioPrompts')` -- used below to force the
// conflict->409 mapping deterministically (see that test's own comment).
const audioPromptsSvc = require('../src/services/audioPrompts');
const { withAdvisoryLock, AUDIO_JOBS_LOCK_KEY, AUDIO_CLIPS_LOCK_KEY } = require('./helpers/advisoryLock.js');

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to mutate a real database' : false;

// The style our rule gives a peaceful world with no village.
const STYLE = worldMusicStyle({ allows_fast_travel: true }, 'x');

test('audio prompt routes', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  __setPool(pool);
  const tag = `apr-${process.pid}-${Date.now()}`;
  const seen = [];
  let textFails = false;
  let duringText = null; // async hook run while the fake model is "writing"
  const box = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      if (duringText) await duringText();
      const { name, arguments: args } = JSON.parse(body).params;
      seen.push({ tool: name, args });
      const text = textFails ? 'nope' : JSON.stringify({ style: STYLE, prompt: 'gentle lute' });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], isError: textFails } }));
    });
  });
  await new Promise((r) => box.listen(0, '127.0.0.1', r));
  process.env.FORGE_ASSETS_URL = `http://127.0.0.1:${box.address().port}/mcp`;
  process.env.FORGE_ASSETS_TOKEN = 'test-token';

  const worldId = (await pool.query('INSERT INTO worlds (name, seed, allows_fast_travel) VALUES ($1, 1, true) RETURNING id', [tag])).rows[0].id;
  const u = (await pool.query(
    "INSERT INTO users (username, password_hash, role) VALUES ($1, 'x', 'admin') RETURNING id, username, role, token_version", [tag])).rows[0];
  const auth = `Bearer ${signToken({ userId: u.id, username: u.username, role: u.role, tokenVersion: u.token_version })}`;
  const pu = (await pool.query(
    "INSERT INTO users (username, password_hash, role) VALUES ($1, 'x', 'player') RETURNING id, username, role, token_version", [`${tag}-p`])).rows[0];
  const playerAuth = `Bearer ${signToken({ userId: pu.id, username: pu.username, role: pu.role, tokenVersion: pu.token_version })}`;
  // ONE cleanup hook: node:test runs t.after hooks in registration order, so
  // a second hook registered later would run against a closed pool.
  t.after(async () => {
    box.close();
    delete process.env.FORGE_ASSETS_URL;
    delete process.env.FORGE_ASSETS_TOKEN;
    try {
      await pool.query('DELETE FROM audio_prompts WHERE subject_key = $1', [tag]);
      await pool.query('DELETE FROM worlds WHERE id = $1', [worldId]);
      await pool.query('DELETE FROM users WHERE id = ANY($1)', [[u.id, pu.id]]);
    } finally { await pool.end(); }
  });
  // Peers enqueue and drain jobs for every world, this file's included, and a drain writes
  // a prompt: that replaced the hand edit asserted below (SOMET-744). They hold the jobs key.
  // The seeder's tests export every prompt and load them back; they hold the clips key.
  await withAdvisoryLock(pool, AUDIO_JOBS_LOCK_KEY, () => withAdvisoryLock(pool, AUDIO_CLIPS_LOCK_KEY, async () => {
    const P = `/api/audio/admin/prompts/world/${encodeURIComponent(tag)}`;

    // write with the model
    const w = await request(app).post(`${P}/music/write`).set('Authorization', auth).send({ hint: 'sleepy' });
    assert.equal(w.status, 201, JSON.stringify(w.body));
    assert.deepEqual([w.body.style, w.body.text, w.body.via, w.body.hint], [STYLE, 'gentle lute', 'forge', 'sleepy']);
    const sent = seen.find((s) => s.tool === 'text_generate').args;
    assert.match(sent.input, new RegExp(`world "${tag}"`));

    // read back: not stale
    let g = await request(app).get(P).set('Authorization', auth);
    assert.equal(g.body.music.active.id, w.body.id);
    assert.equal(g.body.music.stale, false);

    // hand edit with a style we do not have -> 400
    const badStyle = await request(app).put(`${P}/music`).set('Authorization', auth)
      .send({ style: 'forrest', text: 'x', expect_active_id: w.body.id });
    assert.equal(badStyle.status, 400);
    assert.match(badStyle.body.error, /style/);

    // hand edit ok
    const put = await request(app).put(`${P}/music`).set('Authorization', auth)
      .send({ style: 'village', text: 'my own', expect_active_id: w.body.id });
    assert.equal(put.status, 200, JSON.stringify(put.body));
    assert.deepEqual([put.body.text, put.body.model, put.body.via, put.body.source_input], ['my own', null, null, null]);

    // stale edit -> 409
    const stale = await request(app).put(`${P}/music`).set('Authorization', auth)
      .send({ style: 'village', text: 'late', expect_active_id: w.body.id });
    assert.equal(stale.status, 409);

    // Suggest: a prompt from the model, not saved.
    const suggested = await request(app).post('/api/audio/admin/propose').set('Authorization', auth)
      .send({ subject_kind: 'world', subject_key: tag, slot: 'music' });
    assert.deepEqual([suggested.status, suggested.body], [200, { style: STYLE, prompt: 'gentle lute' }]);
    assert.equal((await request(app).get(P).set('Authorization', auth)).body.music.active.text, 'my own');

    // subjects carries prompt state
    const subj = await request(app).get('/api/audio/admin/subjects').set('Authorization', auth);
    const worldGroup = subj.body.find((gr) => gr.kind === 'world');
    assert.equal(worldGroup.promptStates[tag].music, 'written');

    // model failure -> 502 with via, nothing stored
    textFails = true;
    const before = (await pool.query('SELECT count(*)::int n FROM audio_prompts WHERE subject_key = $1', [tag])).rows[0].n;
    const fail = await request(app).post(`${P}/ambience/write`).set('Authorization', auth).send({});
    assert.equal(fail.status, 502);
    assert.equal(fail.body.via, 'forge');
    assert.equal((await pool.query('SELECT count(*)::int n FROM audio_prompts WHERE subject_key = $1', [tag])).rows[0].n, before);

    // write route conflict -> 409 (final review I1). A REAL race, made
    // deterministic by the fake box: while the model is "writing", an admin
    // hand-saves the same slot. The model's answer must not land on top of it.
    // Before the fix the route passed no expectation, so save() deactivated
    // the hand row and the model row won silently.
    textFails = false;
    const handBefore = (await request(app).get(P).set('Authorization', auth)).body.music.active;
    let handRow = null;
    duringText = async () => {
      handRow = await audioPromptsSvc.save(pool, 'world', tag, 'music', { style: 'village', text: 'typed while waiting' },
        { expectActiveId: handBefore.id });
    };
    const conflictWrite = await request(app).post(`${P}/music/write`).set('Authorization', auth).send({});
    duringText = null;
    assert.ok(handRow, 'the hand save ran while the model was writing');
    assert.equal(conflictWrite.status, 409, JSON.stringify(conflictWrite.body));
    assert.match(conflictWrite.body.error, /changed while the model was writing/);
    const afterRace = await audioPromptsSvc.getActive(pool, 'world', tag, 'music');
    assert.equal(String(afterRace.id), String(handRow.id), 'the hand edit is still the active prompt');
    assert.equal(afterRace.text, 'typed while waiting');

    // unknown slot -> 400; non-admin -> 403
    assert.equal((await request(app).put(`${P}/nope`).set('Authorization', auth).send({ text: 'x' })).status, 400);
    assert.equal((await request(app).get(P).set('Authorization', playerAuth)).status, 403);
  }));
});
