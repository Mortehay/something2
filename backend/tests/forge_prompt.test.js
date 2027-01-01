const test = require('node:test');
const assert = require('node:assert');
const { plainSubject, forgeKind, iconPhrase, iconPose, objectArgs, tileArgs } = require('../src/services/forgePrompt.js');

test('the old style words come off a catalog prompt, the subject stays', () => {
  const cases = [
    ['pixel art, a tuft of dune grass, single object, solid transparent background', 'a tuft of dune grass'],
    ['pixel art boss creature, a powerful miniboss, single object, solid transparent background', 'boss creature, a powerful miniboss'],
    ['grey stone, seen from directly above, even soft daylight, pixel art', 'grey stone, seen from directly above, even soft daylight'],
    ['a painter of pixel art posters', 'a painter of pixel art posters'],
    ['', ''], [null, ''],
  ];
  for (const [from, to] of cases) assert.equal(plainSubject(from), to);
});

test('each subject goes to the service kind that fits it', () => {
  assert.equal(forgeKind('tile'), 'background');
  assert.equal(forgeKind('item'), 'icon');
  assert.equal(forgeKind('passive_label'), 'icon');
  assert.equal(forgeKind('character_appearance'), 'character');
  assert.equal(forgeKind('entity', { is_creature: true }), 'creature');
  assert.equal(forgeKind('entity', { is_creature: true, is_playable: true }), 'character');
  assert.equal(forgeKind('entity', { point_kind: 'blacksmith' }), 'character');
  assert.equal(forgeKind('entity', { point_kind: 'chest' }), 'prop');
  assert.equal(forgeKind('entity'), 'prop');
});

test('an object is asked for with a cutout, at 1024, with corrections and exclusions', () => {
  const a = objectArgs({ phrase: 'pixel art, an oak', kind: 'prop', corrections: ['a thicker trunk'], avoid: ['birds'], seed: 7 });
  assert.match(a.prompt, /^an oak, one single object.*, a thicker trunk$/);
  assert.equal(a.avoid, 'birds');
  assert.deepEqual([a.transparent, a.width, a.height, a.seed, a.count], [true, 1024, 1024, 7, 1]);
});

test('an item is drawn alone and an undescribed skill as a wordless symbol', () => {
  assert.equal(iconPhrase('item', { phrase: 'a staff', written: true }), 'a staff, the item alone');
  assert.match(iconPhrase('skill', { name: 'Crushing Blow', phrase: 'Crushing Blow, a Warrior ability' }), /^a wordless symbol for the idea of Crushing Blow:/);
  assert.equal(iconPhrase('skill', { name: 'Crushing Blow', phrase: 'a cracked shield', written: true }), 'a cracked shield');
  assert.equal(iconPhrase('entity', { phrase: 'an oak' }), 'an oak');
  assert.equal(objectArgs({ phrase: 'a staff', kind: 'icon', avoid: ['gems'], seed: 1 }).avoid, 'people, hands, scenery, letters, words, gems');
});

test('an icon is asked for bright and bold, and only long weapons lie diagonally', () => {
  assert.match(objectArgs({ phrase: 'a helm', kind: 'icon', seed: 1 }).prompt, /clear bright colours/);
  assert.doesNotMatch(objectArgs({ phrase: 'an oak', kind: 'prop', seed: 1 }).prompt, /clear bright colours/);
  const pose = iconPose('item', { name: 'crude-sword' });
  assert.match(objectArgs({ phrase: 'a sword', kind: 'icon', pose, seed: 1 }).prompt, /^a sword, lying diagonally/);
  assert.equal(iconPose('item', { name: 'astral-crossbow' }), null);
  assert.equal(iconPose('item', { name: 'astral-helm' }), null);
  assert.equal(iconPose('skill', {}, 'a dripping dagger'), pose);
  assert.equal(iconPose('skill', {}, 'a bear paw'), null);
});

test('an item is described by what its kind looks like, unless it has a written description', () => {
  const ask = (name, written) => iconPhrase('item', { name, phrase: 'as written', written });
  assert.match(ask('astral-band'), /^one finger ring.*, deep blue and violet with small shining stars, the item alone$/);
  assert.match(ask('crude-crossbow'), /^a medieval crossbow/);
  assert.match(ask('stone_of_flame staff'), /magic stone.*flame staff magic/);
  assert.equal(ask('astral-band', true), 'as written, the item alone');
  assert.equal(ask('loot_map'), 'as written, the item alone');
});

test('a creature is not called a single object: the concept has its own text for figures', () => {
  assert.equal(objectArgs({ phrase: 'a wolf', kind: 'creature', seed: 1 }).prompt, 'a wolf');
});

test('a tile is asked for as an even repeating texture and takes colours, not style, from the biome', () => {
  const base = 'dirt ground, seen from directly above, fills the entire frame, pixel art';
  const biome = { palette: ['ochre', '', 'gold'], art_style: 'hand-drawn fantasy', exclusions: 'no snow, no ice' };
  const a = tileArgs({ base, phrase: 'cracked red clay', biome, seed: 3 });
  assert.match(a.prompt, /^flat repeating ground texture of cracked red clay, seen from directly above.*same even brightness.*, ochre, gold palette$/);
  const wall = tileArgs({ base: 'oak planks, flat material surface, straight-on view, pixel art', seed: 3 }).prompt;
  assert.match(wall, /^flat repeating wall texture of oak planks, straight-on view/);
  assert.doesNotMatch(tileArgs({ base: 'clear blue water, seen from directly above', biome, seed: 3 }).prompt, /palette/);
  assert.equal(tileArgs({ base: 'my own words', seed: 3 }).prompt, 'my own words');
  assert.equal(a.avoid, 'snow, ice');
  assert.deepEqual([a.transparent, a.width, a.height], [false, 512, 512]);
  assert.ok(!('avoid' in tileArgs({ base, seed: 3 })), 'nothing to avoid sends no field');
});

test('texts are cut to what the service accepts', () => {
  const a = objectArgs({ phrase: 'x'.repeat(5000), kind: 'creature', avoid: ['y'.repeat(900)], seed: 1 });
  assert.equal(a.prompt.length, 2000);
  assert.equal(a.avoid.length, 500);
});
