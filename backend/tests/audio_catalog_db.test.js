// backend/tests/audio_catalog_db.test.js
// Schema guards for the audio catalog (spec §1). Gated on TEST_DATABASE_URL:
// this file inserts rows, so it must never touch the shared dev DB.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const { withAdvisoryLock, AUDIO_CLIPS_LOCK_KEY } = require('./helpers/advisoryLock.js');

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;

test('audio catalog schema', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  // AUDIO_CLIPS_LOCK_KEY: see advisoryLock.js -- delete-unbound deletes every
  // unbound clip in the database, so clip-creating bodies are serialized with it.
  await withAdvisoryLock(pool, AUDIO_CLIPS_LOCK_KEY, async () => {
    const clips = [];
    t.after(async () => {
      try {
        if (clips.length) await pool.query('DELETE FROM audio_clips WHERE id = ANY($1)', [clips]);
        await pool.query("DELETE FROM audio_misses WHERE subject_key LIKE 'schema-test-%'");
      } finally { await pool.end(); }
    });
    const tag = `${process.pid}-${Date.now()}`;

    await t.test('clips: kind check, bindings unique + cascade', async () => {
      const c = await pool.query(
        `INSERT INTO audio_clips (kind, label, storage_key, bytes, duration_ms, source)
         VALUES ('ambience', 'schema test', $1, 10, 1000, 'uploaded') RETURNING id`,
        [`audio/ambience/schema-${tag}.ogg`]);
      const clipId = c.rows[0].id;
      clips.push(clipId);
      await assert.rejects(pool.query(
        `INSERT INTO audio_clips (kind, label, storage_key, bytes, duration_ms, source)
         VALUES ('noise', 'x', $1, 1, 1, 'uploaded')`, [`audio/x/${tag}.ogg`]), /check constraint/i);

      const bind = () => pool.query(
        `INSERT INTO audio_bindings (subject_kind, subject_key, slot, clip_id)
         VALUES ('biome', $1, 'ambience', $2)`, [`schema-test-${tag}`, clipId]);
      await bind();
      await assert.rejects(bind(), /duplicate key/i);

      await pool.query('DELETE FROM audio_clips WHERE id = $1', [clipId]);
      const left = await pool.query('SELECT 1 FROM audio_bindings WHERE clip_id = $1', [clipId]);
      assert.equal(left.rowCount, 0, 'deleting a clip removes its bindings');
    });

    await t.test('misses keyed by subject + slot', async () => {
      const ins = () => pool.query(
        `INSERT INTO audio_misses (subject_kind, subject_key, slot, world)
         VALUES ('biome', $1, 'ambience', 'w') ON CONFLICT (subject_kind, subject_key, slot)
         DO UPDATE SET count = audio_misses.count + 1 RETURNING count`, [`schema-test-${tag}`]);
      assert.equal((await ins()).rows[0].count, 1);
      assert.equal((await ins()).rows[0].count, 2);
    });
  });
});
