// What the art queue sends for a subject: its description, notes and biome must reach the request.
const test = require('node:test');
const assert = require('node:assert');
const { requestForSubject } = require('../src/services/artDispatcher.js');

function dbWith({ description = null, notes = [], biome = null, seen = [] } = {}) {
  return {
    query: async (sql) => {
      seen.push(sql);
      if (/art_prompt_descriptions/.test(sql)) return { rows: description ? [description] : [] };
      if (/art_prompt_notes/.test(sql)) return { rows: notes };
      if (/biomes/.test(sql)) return { rows: biome ? [biome] : [] };
      return { rows: [] };
    },
  };
}
const job = (kind) => ({ id: 9, subject_kind: kind, subject_key: 'k', seed: '12345' });
const subject = (extra = {}) => ({ key: 'k', name: 'War Axe', basePrompt: 'a war axe, a fantasy weapon', ...extra });
const OBJECT = { generationKind: 'object' };
const TILE = { generationKind: 'tile' };

test('an object is asked for as a cutout, with a numeric seed and the job as its reference', async () => {
  const req = await requestForSubject(dbWith(), job('item'), subject(), OBJECT);
  assert.match(req.args.prompt, /^a battle axe, .*, the item alone/);
  assert.deepEqual([req.args.transparent, req.args.kind, req.args.seed], [true, 'icon', 12345]);
  assert.deepEqual([req.purpose, req.ref, req.label, req.promptModel], ['art', '9', 'War Axe', null]);
});

test('a creature and a prop are asked for as what they are', async () => {
  const kind = async (row) => (await requestForSubject(dbWith(), job('entity'), subject({ row }), OBJECT)).args.kind;
  assert.equal(await kind({ is_creature: true }), 'creature');
  assert.equal(await kind({ is_creature: false }), 'prop');
});

test('a stored description replaces the catalog phrase and names its writer', async () => {
  const req = await requestForSubject(dbWith({ description: { text: 'gnarled wand with a blue crystal', model: 'a-model' } }),
    job('item'), subject(), OBJECT);
  assert.match(req.args.prompt, /gnarled wand with a blue crystal/);
  assert.doesNotMatch(req.args.prompt, /a fantasy weapon/);
  assert.equal(req.promptModel, 'a-model');
});

test('notes reach the request: corrections in the prompt, exclusions in "avoid"', async () => {
  const req = await requestForSubject(dbWith({ notes: [
    { id: 1, note: 'throwing darts, not a dartboard', kind: 'reshape' }, { id: 2, note: 'ribbons', kind: 'avoid' },
  ] }), job('item'), subject(), OBJECT);
  assert.match(req.args.prompt, /throwing darts, not a dartboard/);
  assert.match(req.args.avoid, /ribbons/);
  assert.doesNotMatch(req.args.prompt, /ribbons/);
});

test('a tile is opaque, takes its biome\'s colours, and does not read notes', async () => {
  const seen = [];
  const req = await requestForSubject(dbWith({ seen, biome: { name: 'forest', palette: ['mossy green'] } }),
    job('tile'), subject({ basePrompt: 'grass', biome: 'forest' }), TILE);
  assert.notEqual(req.args.transparent, true);
  assert.match(req.args.prompt, /mossy green/);
  assert.ok(!seen.some((sql) => /art_prompt_notes/.test(sql)));
});
