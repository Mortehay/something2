// Sounds from forge-assets: made once, picked up after a restart, stored and bound together.
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { createForgeAudio } = require('../src/services/forgeAudio.js');
const gen = require('../src/services/audioGeneration.js');
const lib = require('../src/services/audioLibrary.js');
const assetStore = require('../src/services/assetStore.js');
const { withAdvisoryLock, AUDIO_CLIPS_LOCK_KEY } = require('./helpers/advisoryLock.js');
const { privateTestDb } = require('./helpers/privateTestDb.js');
const { fakeForge } = require('./helpers/fakeForge.js');

const { url: DB_URL, skip } = privateTestDb();
const pool = DB_URL ? new Pool({ connectionString: DB_URL, max: 6 }) : null;
const tag = `fa-${process.pid}-${Date.now()}`;
test.after(async () => {
  if (!pool) return;
  try { await pool.query("DELETE FROM forge_jobs WHERE purpose = 'audio' AND ref LIKE $1", [`${tag}%`]); }
  finally { await pool.end(); }
});

const newRef = () => `${tag}-${crypto.randomUUID()}`;
const spec = (over) => ({ ref: newRef(), label: 'Wolf hurt', clipKind: 'sfx', args: { prompt: 'a yelp', seconds: 1, loop: false, count: 2 }, ...over });
const audio = (client, over) => createForgeAudio({ pool, client, pollMs: 5, ...over });
const made = (client) => client.count('generate_sound') + client.count('generate_music');

test('makes every take once, with its length and seed; used up only when stored', { skip }, async () => {
  const client = fakeForge();
  const s = spec();
  const r = await audio(client).make(s);
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.clips.map((c) => c.seed), [41, 42]);
  for (const c of r.clips) assert.ok(Math.abs(c.durationMs - 2000) < 60);
  assert.notDeepEqual(r.clips[0].buffer, r.clips[1].buffer);
  assert.equal(r.prompt, 'a yelp');

  await audio(client).make(s);
  assert.equal(made(client), 1, 'not stored yet: a restart fetches the same sound');
  await (await audio(client).make(s)).stored({ clip_ids: [] });
  await audio(client).make(s);
  assert.equal(made(client), 2, 'stored: asking again makes a new one');
});

test('music goes to the music tool', { skip }, async () => {
  const client = fakeForge();
  const r = await audio(client).make(spec({ clipKind: 'music', args: { prompt: 'a theme', seconds: 120, loop: false, count: 1 } }));
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([client.count('generate_music'), client.count('generate_sound')], [1, 0]);
});

test('stopping ends the wait, and the next start picks the same job up', { skip }, async () => {
  const client = fakeForge();
  client.autoFinish = false;
  const s = spec();
  let stop = false;
  const waiting = audio(client).make({ ...s, stopped: () => stop });
  setTimeout(() => { stop = true; }, 40);
  const r = await waiting;
  assert.deepEqual([r.ok, r.stopped, r.retryable], [false, true, true]);
  assert.equal(client.count('job_cancel'), 0);
  client.autoFinish = true;
  assert.equal((await audio(client).make(s)).ok, true);
  assert.equal(made(client), 1);
});

test('a job that takes too long is busy, not failed', { skip }, async () => {
  const client = fakeForge();
  client.autoFinish = false;
  const r = await audio(client, { waitMs: 20 }).make(spec());
  assert.deepEqual([r.busy, r.retryable, r.fault], [true, true, undefined]);
});

test('a service that is off, a refusal and a failed job are told apart', { skip }, async () => {
  const off = fakeForge();
  off.down = 'unreachable';
  const away = await audio(off).make(spec());
  assert.deepEqual([away.away, away.fault, away.retryable], [true, true, true]);

  const refusing = fakeForge();
  refusing.down = 'tool_error';
  const refused = await audio(refusing).make(spec());
  assert.deepEqual([refused.retryable, refused.fault], [false, undefined]);

  const failing = fakeForge();
  failing.finish = (job) => Object.assign(job, { state: 'failed', error: 'out of memory' });
  const failed = await audio(failing).make(spec());
  assert.deepEqual([failed.fault, failed.retryable, failed.error], [true, true, 'out of memory']);
});

test('a take the service calls bad is left out; when all are, the next try makes a new sound', { skip }, async () => {
  const client = fakeForge();
  const bad = { verdict: 'bad', summary: 'silent' };
  client.checks = [bad, { verdict: 'ok' }];
  assert.deepEqual((await audio(client).make(spec())).clips.map((c) => c.seed), [42]);

  client.checks = [bad, bad];
  const s = spec();
  const r = await audio(client).make(s);
  assert.deepEqual([r.ok, r.fault], [false, true]);
  assert.match(r.error, /silent/);
  client.checks = null;
  const before = made(client);
  assert.equal((await audio(client).make(s)).ok, true);
  assert.equal(made(client), before + 1);
});

test('a file that is not a sound is a fault, and is not fetched again', { skip }, async () => {
  const client = fakeForge();
  client.file = Buffer.from('<html>proxy error</html>');
  const s = spec();
  const r = await audio(client).make(s);
  assert.deepEqual([r.ok, r.fault], [false, true]);
  assert.match(r.error, /cannot be used/);
  client.file = null;
  assert.equal((await audio(client).make(s)).ok, true);
  assert.equal(made(client), 2);
});

test('generateForSlot: clips and bindings are stored together', { skip }, async (t) => {
  await withAdvisoryLock(pool, AUDIO_CLIPS_LOCK_KEY, async () => {
    const files = [];
    const removed = [];
    assetStore.__setAssetClient({
      bucketExists: async () => true,
      putObject: async (bucket, key) => { files.push(key); },
      removeObject: async (bucket, key) => { removed.push(key); },
    });
    const worldId = (await pool.query('INSERT INTO worlds (name, seed) VALUES ($1, 1) RETURNING id', [tag])).rows[0].id;
    const client = fakeForge();
    const forge = audio(client);
    const slot = (over) => ({ subjectKind: 'world', subjectKey: tag, slot: 'music', clipKind: 'music', style: 'village', ref: newRef(), ...over });
    const bound = async () => (await pool.query("SELECT 1 FROM audio_bindings WHERE subject_key = $1 AND slot = 'music'", [tag])).rowCount;
    try {
      await t.test('the clip is a WebM with its seed, bound to the slot', async () => {
        const r = await gen.generateForSlot(pool, slot(), { forge });
        assert.equal(r.ok, true, r.error);
        const row = (await pool.query('SELECT * FROM audio_clips WHERE id = $1', [r.clip.id])).rows[0];
        assert.match(row.storage_key, /\.webm$/);
        assert.deepEqual([row.kind, row.source, Number(row.seed), row.loopable, row.engine], ['music', 'generated', 41, true, null]);
        assert.equal(await bound(), 1);
      });

      await t.test('a restart just after storing adds nothing twice', async () => {
        const s = slot();
        // The process dies before the job is marked as used up.
        const dying = { make: async (a) => ({ ...await forge.make(a), stored: async () => { throw new Error('killed'); } }) };
        await assert.rejects(gen.generateForSlot(pool, s, { forge: dying }), /killed/);
        const before = await bound();
        const r = await gen.generateForSlot(pool, s, { forge });
        assert.deepEqual([r.ok, r.clips.length, await bound()], [true, 0, before]);
      });

      await t.test('a delete-unbound between insert and bind cannot take the new clip', async () => {
        let raced = 0;
        const bind = async (db, args) => {
          await pool.query('DELETE FROM audio_clips c WHERE NOT EXISTS (SELECT 1 FROM audio_bindings b WHERE b.clip_id = c.id) AND c.label LIKE $1', [`${tag}%`]);
          raced += 1;
          return lib.bindClip(db, args);
        };
        const racing = { ...lib, storeAndBindClip: (db, clip, target) => lib.storeAndBindClip(db, clip, target, { bind }) };
        const r = await gen.generateForSlot(pool, slot(), { forge, lib: racing });
        assert.equal(r.ok, true, r.error);
        assert.equal(raced, 1);
        assert.equal((await pool.query('SELECT 1 FROM audio_clips WHERE id = $1', [r.clip.id])).rowCount, 1);
      });

      await t.test('when it cannot be bound, neither the row nor the file stays', async () => {
        files.length = 0;
        const s = slot({ clipKind: 'ambience', style: 'cave' });
        const r = await gen.generateForSlot(pool, s, { forge });
        assert.deepEqual([r.ok, r.retryable], [false, false], 'the slot will not take it next time either');
        assert.match(r.error, /kind/);
        assert.equal((await pool.query('SELECT 1 FROM audio_clips WHERE label = $1', [`${tag} music (cave)`])).rowCount, 0);
        assert.equal(files.length, 1);
        assert.deepEqual(removed, files);
      });

      await t.test('a slot with no action is upload only, and nothing is asked for', async () => {
        const before = client.sent.length;
        const r = await gen.generateForSlot(pool, slot({ slot: 'nope', clipKind: 'sfx' }), { forge });
        assert.deepEqual([r.ok, r.retryable, /upload only/.test(r.error)], [false, false, true]);
        assert.equal(client.sent.length, before);
      });
    } finally {
      assetStore.__setAssetClient(null);
      await pool.query('DELETE FROM audio_clips WHERE label LIKE $1', [`${tag}%`]);
      await pool.query('DELETE FROM worlds WHERE id = $1', [worldId]);
    }
  });
});
