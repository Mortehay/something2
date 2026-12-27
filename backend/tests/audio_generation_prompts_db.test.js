// backend/tests/audio_generation_prompts_db.test.js
// Which text a slot's sound is made from: request, then stored, then 'no prompt'
// (music/ambience) or the subject's own name (sfx). The fake service records what it is sent.
//
// Uses creatures with no prompt and no binding, and removes only what it wrote.
const test = require('node:test');
const assert = require('node:assert');
const { Pool } = require('pg');
const { withAdvisoryLock, AUDIO_CLIPS_LOCK_KEY } = require('./helpers/advisoryLock.js');
const assetStore = require('../src/services/assetStore');
const lib = require('../src/services/audioLibrary');
const gen = require('../src/services/audioGeneration');
const prompts = require('../src/services/audioPrompts');
const { createForgeAudio } = require('../src/services/forgeAudio');
const { fakeForge } = require('./helpers/fakeForge.js');

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;

async function freshCreatures(pool, n) {
  const names = (await pool.query(
    `SELECT e.name FROM entity_types e
      WHERE e.is_creature
        AND NOT EXISTS (SELECT 1 FROM audio_prompts p WHERE p.subject_kind = 'creature' AND p.subject_key = e.name)
        AND NOT EXISTS (SELECT 1 FROM audio_bindings b WHERE b.subject_kind = 'creature' AND b.subject_key = e.name)
      ORDER BY e.name LIMIT $1`, [n])).rows.map((r) => r.name);
  assert.equal(names.length, n, `need ${n} creatures with no prompt or binding on the scratch DB`);
  return names;
}

test('generation reads the stored prompt', { skip }, async (t) => {
  const pool = new Pool({ connectionString: url });
  await withAdvisoryLock(pool, AUDIO_CLIPS_LOCK_KEY, async () => {
    assetStore.__setAssetClient({ bucketExists: async () => true, putObject: async () => {} });
    const tag = `genp-${process.pid}-${Date.now()}`;
    const creatures = await freshCreatures(pool, 1);
    const [creature] = creatures;
    const worldId = (await pool.query('INSERT INTO worlds (name, seed) VALUES ($1, 1) RETURNING id', [tag])).rows[0].id;
    t.after(async () => {
      try {
        await pool.query(`DELETE FROM audio_clips WHERE id IN (SELECT clip_id FROM audio_bindings WHERE subject_key = ANY($1))`, [[tag, ...creatures]]);
        await pool.query('DELETE FROM audio_prompts WHERE subject_key = ANY($1)', [[tag, ...creatures]]);
        await pool.query('DELETE FROM worlds WHERE id = $1', [worldId]);
        await pool.query("DELETE FROM forge_jobs WHERE purpose = 'audio' AND ref LIKE $1", [`${tag}%`]);
      } finally { await pool.end(); }
    });

    const client = fakeForge();
    const forge = createForgeAudio({ pool, client, pollMs: 5 });
    let n = 0;
    // -> [result, what the service was asked for (null when it was not called)]
    const run = async (over) => {
      client.sent.length = 0;
      n += 1;
      const r = await gen.generateForSlot(pool, {
        subjectKind: 'world', subjectKey: tag, slot: 'music', clipKind: 'music', ref: `${tag}-${n}`, ...over,
      }, { forge, lib });
      const made = client.sent.find((s) => s.tool.startsWith('generate_'));
      return [r, made ? { tool: made.tool, ...made.args } : null];
    };

    // stored prompt, none in the request
    await prompts.save(pool, 'world', tag, 'music', { style: 'medieval_fantasy', text: 'stored lute theme' });
    let [r, sent] = await run({ seed: 3 });
    assert.equal(r.ok, true, r.error);
    assert.match(sent.prompt, /^stored lute theme, medieval fantasy.*, dark gothic fantasy mood/, 'the chosen concept colours it');
    assert.deepEqual([sent.tool, sent.bpm, sent.loop, sent.seed], ['generate_music', 92, false, 3]);
    assert.deepEqual([r.clip.style_or_cue, r.clip.prompt, r.binding?.subject_key ?? r.bindings[0].subject_key], ['medieval_fantasy', sent.prompt, tag]);

    // the request beats the stored one
    [r, sent] = await run({ style: 'tavern', prompt: 'typed' });
    assert.match(sent.prompt, /^typed, warm tavern/);

    // a style alone is enough
    [r, sent] = await run({ slot: 'ambience', clipKind: 'ambience', style: 'forest' });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual([sent.tool, sent.loop, /^in a forest by day/.test(sent.prompt)], ['generate_sound', true, true]);

    // cleared on purpose, or never written: nothing is made
    await prompts.save(pool, 'world', tag, 'music', { style: null, text: '' });
    for (const over of [{}, { slot: 'ambience', clipKind: 'ambience' }]) {
      [r, sent] = await run(over); // eslint-disable-line no-await-in-loop
      assert.deepEqual([r, sent], [{ ok: false, error: 'no prompt', retryable: false }, null]);
    }

    // sfx: the stored text names what makes the sound, the slot says what happens to it
    const hurt = { subjectKind: 'creature', subjectKey: creature, slot: 'hurt', clipKind: 'sfx' };
    await prompts.save(pool, 'creature', creature, 'hurt', { text: 'a mossy swamp beast' });
    [r, sent] = await run(hurt);
    assert.equal(r.ok, true, r.error);
    assert.match(sent.prompt, /^short pained cry of a mossy swamp beast as it is struck, dark gothic horror creature/);
    assert.deepEqual([sent.count, r.clips.length, sent.loop], [3, 3, false], 'three variants unless the job says');
    assert.equal(r.clip.style_or_cue, 'hit');

    // cleared sfx text falls back to the creature's name
    await prompts.save(pool, 'creature', creature, 'hurt', { text: '' });
    [r, sent] = await run({ ...hurt, variants: 1 });
    assert.ok(sent.prompt.startsWith(`short pained cry of ${creature.toLowerCase()}`), sent.prompt);
    assert.equal(sent.count, 1);
  });
});
