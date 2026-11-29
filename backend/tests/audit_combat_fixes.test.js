// Trap / aura damage scale, line of sight for radial and area skills, and other players'
// summons and pets outside hostile relations.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { World } = require('../src/authority/world.js');
const bal = require('../src/authority/skillBalance.js');
const lootFilter = require('../src/authority/lootFilter.js');
const { getSkillById } = require('../seeds/data/skills.js');

const STAFF = { id: 'item_staff', name: 'staff', category: 'weapon', kind: 'melee', damage: 5, reach: 60, arc_width: 1.5, cooldown: 0.1 };
const BOW = { id: 'item_bow', name: 'bow', category: 'weapon', kind: 'projectile', damage: 10, cooldown: 0.05, range: 2000, projectile_speed: 4000, projectile_radius: 40, pierce: 1 };

// `wall`: nothing is walkable for x in [from, to].
function makeWorld({ wall = null, weapon = STAFF } = {}) {
  const map = { isWalkable: (x) => !wall || x < wall[0] || x > wall[1], width: 8000, height: 8000, decorations: [] };
  return new World(map, new Map([[weapon.id, weapon]]), weapon.id);
}
const ATTRS = ['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma'];
function stats() {
  return {
    meleeMult: 1, spellMult: 1, level: 100, ...Object.fromEntries(ATTRS.map((k) => [k, 100])),
    damageMult: { physical: 1, arcane: 1, fire: 1, ice: 1, lightning: 1, shadow: 1, holy: 1 },
    resists: {}, rules: {},
    sources: Object.fromEntries(ATTRS.map((k) => [k, { base: 100, tree: 0, gear: 0 }])),
  };
}
function addPlayer(w, id = 'a', x = 1000, y = 1000) {
  w.addPlayer(id, { x, y }, { items: [], equipment: {} }, { x, y }, 0, stats());
  const p = w.getPlayer(id);
  p.mana = p.maxMana = 5000; p.stamina = p.maxStamina = 5000; p.hp = p.maxHp = 1000;
  return p;
}
const C = { x: 1032, y: 1032 }; // the default player's centre
function addCreature(w, id, cx, cy, over = {}) {
  w.creatures.creatures.set(id, {
    id, type: 'Target', x: cx - 24, y: cy - 24, width: 48, height: 48, hp: 1e6, maxHp: 1e6, effects: new Map(),
    mit: { defense: 0, resistances: {} }, faction: 'hostile', ...over,
  });
  return w.creatures.get(id);
}
const lost = (c) => c.maxHp - c.hp;
function cast(w, id, tx = 1100, ty = 1032, who = 'a') {
  const s = getSkillById(id);
  Object.assign(s, { reqWeapon: 'any', reqQuests: [], reqStr: 0, reqDex: 0, reqCon: 0, reqInt: 0, reqWis: 0, reqCha: 0, reqLevel: 0 });
  w.getPlayer(who)._skillReadyAt = new Map();
  const r = w.castSkill(who, id, tx, ty, 1, 0);
  assert.equal(r.ok, true, `${id}: ${r.reason}`);
  return r;
}
// What a direct damaging cast of this skill's level and cooldown would deal to one target.
function directCast(id) {
  const s = getSkillById(id);
  return bal.skillHitDamage(s, 0).base * bal.skillStatMult(stats(), s);
}

test('one trap is worth TRAP_DAMAGE_SCALE of a direct cast of the same cooldown', () => {
  assert.equal(bal.TRAP_DAMAGE_SCALE, 0.5);
  for (const id of ['arc_bear_trap', 'arc_explosive_trap']) {
    const w = makeWorld();
    addPlayer(w);
    const c = addCreature(w, 'c', C.x + 100, C.y);
    cast(w, id, C.x + 100, C.y);
    w._tickTraps();
    const want = directCast(id) * 0.5;
    assert.ok(Math.abs(lost(c) - want) <= 1.5, `${id}: ${lost(c)} vs ${want}`);
  }
});

test('a full aura duration is worth AURA_DAMAGE_SCALE of a direct cast of the same cooldown', () => {
  assert.equal(bal.AURA_DAMAGE_SCALE, 0.5);
  const w = makeWorld();
  addPlayer(w);
  const c = addCreature(w, 'c', C.x + 50, C.y);
  cast(w, 'mag_immolation_aura');
  const dur = bal.BUFFS.mag_immolation_aura.dur;
  for (let i = 0; i < dur; i += 1) w._tickBuffEffects(1);
  const want = directCast('mag_immolation_aura') * 0.5;
  assert.ok(Math.abs(lost(c) - want) <= dur, `${lost(c)} vs ${want}`);
});

test('the aura and bear trap texts say only what the code does', () => {
  const aura = getSkillById('mag_immolation_aura');
  assert.match(aura.descEn, /half of a direct cast/);
  assert.doesNotMatch(aura.descEn, /your level/);
  assert.doesNotMatch(aura.descUk, /з рівнем,/);
  assert.match(getSkillById('arc_bear_trap').descEn, /half the damage/);
});

test('a radial blast does not reach through a wall, measured from the blast centre', () => {
  // The wall stands between the aim point and `behind`.
  const w = makeWorld({ wall: [1180, 1240] });
  addPlayer(w);
  const near = addCreature(w, 'near', 1140, C.y);
  const behind = addCreature(w, 'behind', 1270, C.y);
  cast(w, 'mag_meteor_shower', 1150, C.y);
  assert.ok(lost(near) > 0, 'the open side is hit');
  assert.equal(lost(behind), 0, 'the far side of the wall is not');
});

test('a caster-centred nova stops at walls too', () => {
  const w = makeWorld({ wall: [1080, 1120] });
  addPlayer(w);
  const open = addCreature(w, 'open', C.x - 70, C.y);
  const behind = addCreature(w, 'behind', 1140, C.y);
  cast(w, 'mag_frost_nova');
  assert.ok(lost(open) > 0);
  assert.equal(lost(behind), 0);
});

test('a blast aimed into a wall goes off on the near side of it', () => {
  const w = makeWorld({ wall: [1180, 1300] });
  addPlayer(w);
  const near = addCreature(w, 'near', 1150, C.y);
  cast(w, 'mag_meteor_shower', 1230, C.y);
  assert.ok(lost(near) > 0);
});

test('a trap is not sprung through a wall', () => {
  const w = makeWorld({ wall: [1140, 1160] });
  addPlayer(w);
  const c = addCreature(w, 'c', 1180, C.y);
  cast(w, 'arc_explosive_trap', 1125, C.y);
  w._tickTraps();
  assert.equal(lost(c), 0);
  assert.equal(w.traps.length, 1);
});

// `mates`: ids that cannot hurt each other (a party), as PartyManager would answer.
const sides = (mates) => ({
  canDamagePlayer: (a, b) => a !== b && !(mates.includes(a) && mates.includes(b)),
  sameParty: (a, b) => mates.includes(a) && mates.includes(b),
});
function petScene(mates, opts) {
  const w = makeWorld(opts);
  w.parties = sides(mates);
  addPlayer(w, 'a');
  addPlayer(w, 'b', 400, 400);
  const pet = addCreature(w, 'pet', C.x + 50, C.y, { faction: 'charmed', charmOwnerUserId: 'b' });
  const foe = addCreature(w, 'foe', C.x + 70, C.y);
  return { w, pet, foe };
}
const ATTACKS = {
  swing: (w) => { w.attack('a', 1, 0); },
  'melee skill': (w) => { cast(w, 'war_crushing_blow'); },
  cone: (w) => { cast(w, 'mag_arcane_beam'); },
  radial: (w) => { cast(w, 'mag_frost_nova'); },
  trap: (w) => { cast(w, 'arc_explosive_trap', C.x + 60, C.y); w._tickTraps(); },
  aura: (w) => { cast(w, 'mag_immolation_aura'); w._tickBuffEffects(1); },
};
for (const [name, run] of Object.entries(ATTACKS)) {
  test(`${name}: a party-mate's pet is left alone, a hostile player's is not`, () => {
    const friendly = petScene(['a', 'b']);
    run(friendly.w);
    assert.ok(lost(friendly.foe) > 0, 'the wild hostile is hit');
    assert.equal(lost(friendly.pet), 0, 'party-mate pet');
    assert.equal(friendly.pet.effects.size, 0, 'no statuses either');

    const hostile = petScene([]);
    run(hostile.w);
    assert.ok(lost(hostile.pet) > 0, 'a hostile player\'s pet can be hit');
  });
}

test('a shot flies past a party-mate\'s pet', () => {
  for (const [mates, hit] of [[['a', 'b'], false], [[], true]]) {
    const { w, pet, foe } = petScene(mates, { weapon: BOW });
    w.attack('a', 1, 0);
    for (let i = 0; i < 20; i += 1) w.tickProjectiles(0.01);
    assert.equal(lost(pet) > 0, hit, `mates ${mates}: pet ${lost(pet)}`);
    assert.equal(lost(foe) > 0, !hit, `mates ${mates}: foe ${lost(foe)}`);
  }
});

test('loot filter: a rule may carry a drop sound, and only a known one', () => {
  const style = (sound) => lootFilter.sanitizeConfig({ presets: [{ rules: [{ action: 'show', style: { sound } }] }] })
    .presets[0].rules[0].style.sound;
  for (const s of ['chime', 'bell', 'drum']) assert.equal(style(s), s);
  for (const s of [undefined, null, '', 'gong', 'CHIME', 3, ['bell']]) assert.equal(style(s), null, String(s));
});
