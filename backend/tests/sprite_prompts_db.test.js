const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const sp = require('../src/services/spritePrompts.js');
const desc = require('../src/services/artPromptDescriptions.js');
const { snapshotAll } = require('./helpers/rowSnapshot.js');

// The prompts effects are drawn from: the active description, else the colour-word default.

const url = process.env.TEST_DATABASE_URL;
const skip = !url ? 'no TEST_DATABASE_URL -- refusing to write to a real database' : false;

const fake = () => {
  const calls = [];
  return {
    calls,
    describeSubject: async (_db, s, opts) => { calls.push({ s, opts }); return { text: `new ${s.kind}`, model: 'stub' }; },
  };
};

let pool;
let boltColor = null;
const wipe = async () => {
  await pool.query("DELETE FROM art_prompt_descriptions WHERE subject_key LIKE 'sx\\_sp\\_%'");
  await pool.query("DELETE FROM art_prompt_descriptions WHERE subject_kind IN ('vfx','aura') AND subject_key IN ('bolt_fire','shade_veil')");
  await pool.query("DELETE FROM sprite_prompt_optins WHERE subject_key LIKE 'sx\\_sp\\_%'");
  await pool.query("DELETE FROM sprite_prompt_optins WHERE subject_kind IN ('vfx','aura') AND subject_key IN ('bolt_fire','shade_veil')");
};
test.before(async () => {
  if (skip) return;
  pool = new Pool({ connectionString: url, max: 4 });
  await wipe();
  await pool.query("DELETE FROM vfx_effects WHERE name LIKE 'sx\\_sp\\_%'");
  await pool.query("INSERT INTO vfx_effects (name, shape, color) VALUES ('sx_sp_wolf', 'bolt', '#d4a017'), ('sx_sp_bat', 'burst', '#d4a017')");
  const { rows } = await pool.query("SELECT color FROM vfx_effects WHERE name = 'bolt_fire'");
  boltColor = rows[0] ? rows[0].color : null;
  if (boltColor) await pool.query("UPDATE vfx_effects SET color = '#ff7a1a' WHERE name = 'bolt_fire'");
});
test.after(async () => {
  if (skip) return;
  await wipe();
  await pool.query("DELETE FROM vfx_effects WHERE name LIKE 'sx\\_sp\\_%'");
  if (boltColor) await pool.query('UPDATE vfx_effects SET color = $1 WHERE name = $2', [boltColor, 'bolt_fire']);
  await pool.end();
});

const templates = () => new Map([['sx_sp_wolf', 'sx sp wolf, gold'], ['sx_sp_bat', 'sx sp bat, gold']]);

test('a Sprite-tab description becomes the prompt; revert returns the template', { skip }, async () => {
  await wipe();
  const row = await sp.savePrompt(pool, 'vfx', 'sx_sp_wolf', '  lean grey wolf with amber eyes  ');
  assert.equal(row.text, 'lean grey wolf with amber eyes');
  assert.equal(row.origin, 'sprite');
  assert.equal(row.model, null);
  assert.equal(row.source_prompt, 'sx sp wolf, gold');
  let out = await sp.spritePromptsFor(pool, 'vfx', templates());
  assert.deepEqual(out.get('sx_sp_wolf'),
    { prompt: 'lean grey wolf with amber eyes', source: 'description', descriptionId: row.id, origin: 'sprite' });
  assert.equal(out.get('sx_sp_bat').source, 'template');

  assert.deepEqual(await sp.revertPrompt(pool, 'vfx', 'sx_sp_wolf'), { cleared: true });
  out = await sp.spritePromptsFor(pool, 'vfx', templates());
  assert.equal(out.get('sx_sp_wolf').prompt, 'sx sp wolf, gold');
  assert.equal(out.get('sx_sp_wolf').source, 'template');
  assert.deepEqual(await sp.revertPrompt(pool, 'vfx', 'sx_sp_wolf'), { cleared: false, reason: 'none' });
});

// description whichever tool wrote it.
test('an effect uses its active vfx/aura description, else the template default', { skip }, async () => {
  await wipe();
  const tpl = new Map([['bolt_fire', 'bolt fire, orange'], ['bolt_ice', 'bolt ice, ice blue']]);
  // Effects take any active text, whatever its origin.
  const row = await desc.replace(pool, 'vfx', 'bolt_fire', { text: 'spinning ember bolt', model: 'm' });
  const out = await sp.spritePromptsFor(pool, 'vfx', tpl);
  assert.deepEqual(out.get('bolt_fire'), { prompt: 'spinning ember bolt', source: 'description', descriptionId: row.id, origin: null });
  assert.deepEqual(out.get('bolt_ice'), { prompt: 'bolt ice, ice blue', source: 'template', descriptionId: null, origin: null });
});

test('regeneratePrompt writes a new active version with origin sprite and keeps the old one', { skip }, async () => {
  await wipe();
  const d = fake();
  await sp.savePrompt(pool, 'vfx', 'sx_sp_wolf', 'first wolf');
  const out = await sp.regeneratePrompt(pool, 'vfx', 'sx_sp_wolf', { describer: d });
  assert.deepEqual(out, { text: 'new vfx', model: 'stub' });
  assert.deepEqual(d.calls[0].opts, { length: 'medium' });
  const all = await desc.listAll(pool, 'vfx', 'sx_sp_wolf');
  assert.equal(all.length, 2);
  assert.equal(all[0].text, 'new vfx');
  assert.equal(all[0].active, true);
  assert.equal(all[0].origin, 'sprite');
  assert.equal(all[0].model, 'stub');
  assert.equal(all[0].length, 'medium');
  assert.equal(all[0].source_prompt, 'sx sp wolf, gold');
  assert.equal(all[1].text, 'first wolf');
  assert.equal(all[1].active, false);
});

test('regeneratePrompt gives the describer the effect subject', { skip }, async () => {
  await wipe();
  const d = fake();
  await sp.regeneratePrompt(pool, 'vfx', 'bolt_fire', { describer: d });
  const s = d.calls[0].s;
  assert.equal(s.kind, 'vfx');
  assert.equal(s.key, 'bolt_fire');
  assert.equal(s.name, 'bolt_fire');
  assert.equal(s.row.type, 'projectile');
  assert.equal(s.basePrompt, 'bolt fire, orange');
  const active = await desc.getActive(pool, 'vfx', 'bolt_fire');
  assert.equal(active.text, 'new vfx');
  assert.equal(active.origin, 'sprite');
  assert.equal(active.source_prompt, 'bolt fire, orange');
});

test('a buff prompt regenerates, saves and drives the sprite prompt like any effect', { skip }, async () => {
  const restore = await snapshotAll(pool, [
    ['art_prompt_descriptions', "subject_kind = 'buff' AND subject_key = 'war_shield_wall'"],
    ['sprite_prompt_optins', "subject_kind = 'buff' AND subject_key = 'war_shield_wall'"],
  ]);
  try {
    await pool.query("DELETE FROM art_prompt_descriptions WHERE subject_kind = 'buff' AND subject_key = 'war_shield_wall'");
    await pool.query("DELETE FROM sprite_prompt_optins WHERE subject_kind = 'buff' AND subject_key = 'war_shield_wall'");
    assert.ok(sp.PROMPT_KINDS.includes('buff'));
    const d = fake();
    await sp.regeneratePrompt(pool, 'buff', 'war_shield_wall', { describer: d });
    const s = d.calls[0].s;
    assert.deepEqual({ kind: s.kind, key: s.key, name: s.name, basePrompt: s.basePrompt, type: s.row.type },
      { kind: 'buff', key: 'war_shield_wall', name: 'Shield Wall', basePrompt: 'Shield Wall, blue, shell around a figure', type: 'aura' });
    assert.equal((await desc.getActive(pool, 'buff', 'war_shield_wall')).text, 'new buff');
    await sp.savePrompt(pool, 'buff', 'war_shield_wall', 'shimmering blue shield shell');
    const out = await sp.spritePromptsFor(pool, 'buff', new Map([['war_shield_wall', 'tpl']]));
    assert.equal(out.get('war_shield_wall').prompt, 'shimmering blue shield shell');
    await assert.rejects(sp.regeneratePrompt(pool, 'buff', 'dru_bear_form', { describer: d }), (e) => e.status === 404);
  } finally {
    await restore();
  }
});

test('regeneratePrompt passes describer errors through unchanged, busy included', { skip }, async () => {
  await wipe();
  const err = Object.assign(new Error('switching'), { busy: true });
  await assert.rejects(
    sp.regeneratePrompt(pool, 'vfx', 'sx_sp_wolf', { describer: { describeSubject: async () => { throw err; } } }),
    (e) => e === err && e.busy === true);
  assert.equal((await desc.listAll(pool, 'vfx', 'sx_sp_wolf')).length, 0);
});

test('savePrompt refuses blank and 401-char text with "prompt must be 1-400 characters" and writes nothing', { skip }, async () => {
  await wipe();
  for (const text of ['   ', '', 'x'.repeat(401), null]) {
    await assert.rejects(sp.savePrompt(pool, 'vfx', 'sx_sp_wolf', text),
      (e) => e.status === 400 && e.message === 'prompt must be 1-400 characters');
  }
  assert.equal((await desc.listAll(pool, 'vfx', 'sx_sp_wolf')).length, 0);
  // 400 exactly is kept whole, never truncated.
  const row = await sp.savePrompt(pool, 'vfx', 'sx_sp_wolf', 'y'.repeat(400));
  assert.equal(row.text.length, 400);
});

test('revertPrompt clears an art-console description too, keeping it readable', { skip }, async () => {
  await wipe();
  await desc.replace(pool, 'vfx', 'sx_sp_bat', { text: 'console bat', model: 'm' });
  assert.deepEqual(await sp.revertPrompt(pool, 'vfx', 'sx_sp_bat'), { cleared: true });
  assert.equal(await desc.getActive(pool, 'vfx', 'sx_sp_bat'), null);
  assert.equal((await desc.listAll(pool, 'vfx', 'sx_sp_bat')).length, 1);
  const out = await sp.spritePromptsFor(pool, 'vfx', templates());
  assert.deepEqual(out.get('sx_sp_bat'), { prompt: 'sx sp bat, gold', source: 'template', descriptionId: null, origin: null });
});

test('regeneratePrompt for an unknown subject is a 404; an unknown kind is a 400', { skip }, async () => {
  const d = fake();
  await assert.rejects(sp.regeneratePrompt(pool, 'vfx', 'sx_sp_nobody', { describer: d }), (e) => e.status === 404);
  await assert.rejects(sp.regeneratePrompt(pool, 'vfx', 'sx_sp_nobolt', { describer: d }), (e) => e.status === 404);
  await assert.rejects(sp.regeneratePrompt(pool, 'item', 'sword', { describer: d }), (e) => e.status === 400);
  await assert.rejects(sp.savePrompt(pool, 'vfx', 'sx_sp_nobody', 'a thing'), (e) => e.status === 404);
  assert.equal(d.calls.length, 0);
});

