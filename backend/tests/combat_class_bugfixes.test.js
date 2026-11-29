// Regression tests for a batch of verified combat / class bugs: skills and the tree's
// defences, crowd control against casts, spell range / line of sight / friendly targets,
// free healing from max-life buffs, traps and auras, Life Transfusion, dashes.
const test = require('node:test');
const assert = require('node:assert/strict');
const { World } = require('../src/authority/world.js');
const { PartyManager } = require('../src/authority/party.js');
const E = require('../src/authority/effects.js');
const bal = require('../src/authority/skillBalance.js');
const { applyDamage } = require('../src/authority/damage.js');
const { getSkillById } = require('../seeds/data/skills.js');
const { DOT_SHARE } = require('../seeds/data/skillEffects.js');

// What the catalog says before any test below opens a skill's requirements.
const BOW_BASH_WEAPON = getSkillById('arc_bow_bash').reqWeapon;

function makeWorld() {
  const map = { isWalkable: () => true, width: 8000, height: 8000, decorations: [] };
  const staff = { id: 'item_staff', name: 'staff', category: 'weapon', kind: 'melee', damage: 5, reach: 60, arc_width: 1.5, cooldown: 0.5 };
  return new World(map, new Map([[staff.id, staff]]), staff.id);
}
function stats(over = {}) {
  return {
    meleeMult: 1, spellMult: 1, level: 100, strength: 100, dexterity: 100, constitution: 100,
    intelligence: 100, wisdom: 100, charisma: 100,
    damageMult: { physical: 1, arcane: 1, fire: 1, ice: 1, lightning: 1, shadow: 1, holy: 1 },
    resists: {}, rules: {},
    sources: Object.fromEntries(['strength', 'dexterity', 'constitution', 'intelligence', 'wisdom', 'charisma']
      .map((k) => [k, { base: 100, tree: 0, gear: 0 }])),
    ...over,
  };
}
// Centre of a player at (x, y) is (x + 32, y + 32).
function addPlayer(w, id = 'a', x = 1000, y = 1000, over = {}) {
  w.addPlayer(id, { x, y }, { items: [], equipment: {} }, { x, y }, 0, stats(over));
  const p = w.getPlayer(id);
  p.mana = p.maxMana = 5000; p.stamina = p.maxStamina = 5000; p.hp = p.maxHp = 1000;
  return p;
}
// A 64px creature whose CENTRE is at (cx, cy).
function addCreature(w, id, cx, cy, over = {}) {
  w.creatures.creatures.set(id, {
    id, type: 'Target', x: cx - 32, y: cy - 32, width: 64, height: 64, hp: 1e6, maxHp: 1e6, effects: new Map(),
    mit: { defense: 0, resistances: {} }, faction: 'hostile', ...over,
  });
  // creature boxes are read with CREATURE_SIZE (48) by the spell geometry
  const c = w.creatures.get(id);
  c.x = cx - 24; c.y = cy - 24; c.width = 48; c.height = 48;
  return c;
}
const guard = (w, id, cx, cy) => addCreature(w, id, cx, cy, { faction: 'guard', behavior: { chaseStyle: 'guard' } });
const pet = (w, id, cx, cy, owner = 'a') => addCreature(w, id, cx, cy, { faction: 'charmed', charmOwnerUserId: owner });
const lost = (c) => c.maxHp - c.hp;
function open(id) {
  const s = getSkillById(id);
  Object.assign(s, { reqWeapon: 'any', reqQuests: [], reqStr: 0, reqDex: 0, reqCon: 0, reqInt: 0, reqWis: 0, reqCha: 0, reqLevel: 0 });
  return s;
}
const cast = (w, id, tx = 1100, ty = 1032, ax = 1, ay = 0, who = 'a') => { open(id); return w.castSkill(who, id, tx, ty, ax, ay); };
const recast = (w, id, ...rest) => { w.getPlayer('a')._skillReadyAt = new Map(); return cast(w, id, ...rest); };
const C = { x: 1032, y: 1032 }; // the default player's centre

// 1
test('tree dodge, reflect and "when hit" affixes work with no buff running', () => {
  const w = makeWorld();
  const p = addPlayer(w, 'a', 1000, 1000, { rules: { dodgeChance: 0.5, reflectShare: 0.2 }, triggers: [{ on: 'hurt' }] });
  assert.ok(!p.buffs || p.buffs.size === 0);
  bal.setRng(() => 0);
  try {
    applyDamage(p, 50, 'physical', { defense: 0, resistances: {} }, w.now, 'c:x');
    assert.equal(p.hp, 1000, 'dodged');
    bal.setRng(() => 0.99);
    applyDamage(p, 50, 'physical', { defense: 0, resistances: {} }, w.now, 'c:x');
  } finally { bal.setRng(Math.random); }
  assert.equal(p.hp, 950);
  assert.equal(p._pendingReflect.length, 1, 'reflected');
  assert.equal(p._pendingHurt, 2, 'the hurt trigger heard both blows');
});

// 2 + 12 (the dead)
test('a stunned, silenced, shocked or dead player cannot cast, and pays nothing', () => {
  const states = {
    stun: (p, now) => E.applyStun(p, 5000, now),
    silence: (p, now) => E.applySilence(p, 5000, now),
    shock: (p, now) => E.applyShockInterrupt(p, now),
    dead: (p) => { p.hp = 0; },
  };
  for (const [name, apply] of Object.entries(states)) {
    const w = makeWorld();
    const p = addPlayer(w);
    const c = addCreature(w, 'c', C.x + 70, C.y);
    w.now = 1000;
    apply(p, w.now);
    const res = cast(w, 'war_crushing_blow');
    assert.equal(res.ok, false, name);
    assert.equal(lost(c), 0, name);
    assert.equal(p.stamina, 5000, name);
  }
});

// 3
test('an aimed spell and a trap cannot be placed past their range', () => {
  const w = makeWorld();
  addPlayer(w);
  const far = addCreature(w, 'far', C.x + 5000, C.y);
  assert.equal(cast(w, 'mag_meteor_shower', C.x + 5000, C.y).ok, true);
  assert.equal(lost(far), 0);
  cast(w, 'arc_explosive_trap', C.x + 5000, C.y);
  assert.ok(w.traps[0].x - C.x <= getSkillById('arc_explosive_trap').range + 150 + 1e-6, `${w.traps[0].x - C.x}`);
  const near = addCreature(w, 'near', C.x + 480 + 40, C.y); // at the edge of range, plus latency
  recast(w, 'mag_meteor_shower', C.x + 520, C.y);
  assert.ok(lost(near) > 0, 'a cast a little past the range still lands where aimed');
});

// 4
test('spells, traps and melee skip village guards and the caster\'s own pet', () => {
  for (const id of ['mag_fireball', 'mag_arcane_beam', 'war_crushing_blow', 'mag_frost_nova']) {
    const w = makeWorld();
    addPlayer(w);
    const foe = addCreature(w, 'foe', C.x + 70, C.y);
    const g = guard(w, 'g', C.x + 80, C.y + 10);
    const mine = pet(w, 'pet', C.x + 80, C.y - 10);
    assert.equal(cast(w, id, C.x + 75, C.y).ok, true, id);
    assert.ok(lost(foe) > 0, `${id}: the hostile is hit`);
    assert.equal(lost(g), 0, `${id}: guard`);
    assert.equal(lost(mine), 0, `${id}: own pet`);
    assert.equal(g.effects.size + mine.effects.size, 0, `${id}: no statuses either`);
  }
  const w = makeWorld();
  addPlayer(w);
  const g = guard(w, 'g', C.x + 120, C.y);
  const mine = pet(w, 'pet', C.x + 130, C.y);
  cast(w, 'arc_bear_trap', C.x + 125, C.y);
  w._tickTraps();
  assert.equal(w.traps.length, 1, 'neither springs the trap');
  assert.equal(lost(g) + lost(mine), 0);
});

test('a weapon swing does not hit your own pet', () => {
  const w = makeWorld();
  addPlayer(w);
  const mine = pet(w, 'pet', C.x + 50, C.y);
  const foe = addCreature(w, 'foe', C.x + 55, C.y);
  w.attack('a', 1, 0);
  assert.ok(lost(foe) > 0);
  assert.equal(lost(mine), 0);
});

// 5
test('toggling a form or recasting a max-life buff creates no life', () => {
  for (const id of ['dru_bear_form', 'dru_mark_of_the_wild', 'war_colossus_stance']) {
    const w = makeWorld();
    const p = addPlayer(w);
    p.hp = 100;
    for (let i = 0; i < 6; i += 1) {
      assert.equal(recast(w, id).ok, true);
      assert.ok(p.hp / p.maxHp <= 0.1 + 1e-9, `${id} cast ${i}: ${p.hp}/${p.maxHp}`);
    }
  }
});

test('a buff carried to another world keeps the life fraction', () => {
  const a = { hp: 100, maxHp: 1000, buffs: new Map() };
  bal.castBuff(a, getSkillById('dru_bear_form'), 0);
  const b = { hp: 100, maxHp: 1000, buffs: new Map() };
  bal.importBuffs(b, bal.exportBuffs(a, 10), 0);
  assert.ok(Math.abs(b.hp / b.maxHp - 0.1) < 1e-9, `${b.hp}/${b.maxHp}`);
});

// 6
test('respawn clears a stun', () => {
  const w = makeWorld();
  const p = addPlayer(w);
  w.now = 1000;
  E.applyStun(p, 10000, w.now);
  p.hp = 0;
  w.resolveDeaths();
  assert.equal(E.isStunned(p, w.now), false);
  assert.equal(E.canAct(p, w.now), true);
});

// 7
test('Primal Metamorphosis ends with the shape, but survives a change of shape', () => {
  const w = makeWorld();
  const p = addPlayer(w);
  cast(w, 'dru_bear_form');
  recast(w, 'dru_primal_metamorphosis');
  recast(w, 'dru_wolf_form');
  assert.equal(p.buffs.has('dru_primal_metamorphosis'), true, 'bear to wolf keeps it');
  recast(w, 'dru_wolf_form');
  assert.equal(bal.activeForm(p), null);
  assert.equal(p.buffs.has('dru_primal_metamorphosis'), false);
});

// 8
function trapHit(id, over = {}, skillLevel = 0) {
  const w = makeWorld();
  const p = addPlayer(w, 'a', 1000, 1000, over);
  if (skillLevel) p.skillLevels = new Map([[id, skillLevel]]);
  const c = addCreature(w, 'c', C.x + 100, C.y);
  assert.equal(cast(w, id, C.x + 100, C.y).ok, true);
  if (id === 'mag_immolation_aura') { c.x = C.x + 50; w._tickBuffEffects(1); } else w._tickTraps();
  return lost(c);
}
test('trap and aura damage follows level, attribute and skill level', () => {
  const spec = require('../seeds/data/skillSpec.js');
  for (const [id, attr] of [['arc_bear_trap', 'dexterity'], ['arc_explosive_trap', 'dexterity'], ['mag_immolation_aura', 'intelligence']]) {
    const s = getSkillById(id);
    const base = trapHit(id);
    const weak = trapHit(id, { [attr]: 10 });
    const levelled = trapHit(id, {}, 20);
    assert.ok(base > weak, `${id}: ${attr} ${base} > ${weak}`);
    assert.ok(levelled > base, `${id}: skill level ${levelled} > ${base}`);
    const perUnit = id === 'mag_immolation_aura'
      ? (spec.castDamage(s) * bal.AURA_DAMAGE_SCALE) / bal.BUFFS[id].dur : spec.castDamage(s) * bal.TRAP_DAMAGE_SCALE;
    assert.ok(weak >= perUnit * 0.8, `${id}: on the level curve (${weak} vs ${perUnit})`);
  }
});

// 9
test('Life Transfusion heals only a wounded party-mate, and is free when it cannot work', () => {
  const w = makeWorld();
  w.parties = new PartyManager();
  const p = addPlayer(w, 'a');
  const stranger = addPlayer(w, 'x', 1050, 1000);
  stranger.hp = 10;
  const alone = cast(w, 'cul_life_transfusion');
  assert.equal(alone.ok, false);
  assert.equal(p.hp, 1000, 'no life paid');
  assert.equal(stranger.hp, 10, 'a non-party player is not an ally');
  assert.ok(!(p._skillReadyAt && p._skillReadyAt.has('cul_life_transfusion')), 'no cooldown');

  const mate = addPlayer(w, 'b', 1200, 1000);
  mate.hp = 10;
  w.parties.invite('a', 'b');
  w.parties.accept('b');
  p.hp = 250;
  assert.equal(cast(w, 'cul_life_transfusion').ok, false, 'too little life: cost plus price');
  assert.equal(p.hp, 250);
  p.hp = 1000;
  assert.equal(cast(w, 'cul_life_transfusion').ok, true);
  assert.equal(mate.hp, mate.maxHp);
  assert.ok(p.hp < 800);
});

// 10
test('a dash stops at a wall thinner than the dash', () => {
  const w = makeWorld();
  const p = addPlayer(w);
  w.map.isWalkable = (x) => !(x > C.x + 60 && x < C.x + 160);
  assert.equal(cast(w, 'mag_blink', C.x + 250, C.y).ok, true);
  assert.ok(p.x + 32 <= C.x + 60, `centre at +${p.x + 32 - C.x}`);
  assert.ok(p.x > 1000, 'still moved up to the wall');
});

test('cone and beam spells do not pass through walls', () => {
  const w = makeWorld();
  addPlayer(w);
  w.map.isWalkable = (x) => !(x > C.x + 60 && x < C.x + 160);
  const c = addCreature(w, 'c', C.x + 220, C.y);
  assert.equal(cast(w, 'mag_arcane_beam', C.x + 220, C.y).ok, true);
  assert.equal(lost(c), 0);
});

// 11
test('a multi-hit burn is worth its share of the whole cast and a weak burn does not erase it', () => {
  const w = makeWorld();
  addPlayer(w);
  const c = addCreature(w, 'c', C.x + 100, C.y);
  assert.equal(cast(w, 'mag_meteor_shower', C.x + 100, C.y).ok, true);
  const total = lost(c);
  const per = c.effects.get(E.BURN).magnitude;
  assert.ok(Math.abs(per * 4 - DOT_SHARE * total) < DOT_SHARE * total * 0.05, `${per * 4} vs ${DOT_SHARE * total}`);
  E.applyElementEffect(c, 'fire', w.now + 10, 'a');
  assert.equal(c.effects.get(E.BURN).magnitude, per);
});

// 12
test('spells put their element status on creatures', () => {
  // Neither skill has a status of its own in the effects table: only the element rider can add one.
  for (const id of ['mag_chain_lightning', 'mag_deep_comet']) {
    const w = makeWorld();
    addPlayer(w);
    const c = addCreature(w, 'c', C.x + 100, C.y);
    assert.equal(cast(w, id, C.x + 100, C.y).ok, true);
    const spec = E.ELEMENT_EFFECTS[bal.skillElementOf(getSkillById(id))];
    assert.ok(c.effects.has(spec.key), id);
  }
});

test('refused casts do not ramp a channel', () => {
  const w = makeWorld();
  const p = addPlayer(w);
  assert.equal(cast(w, 'war_whirlwind').ok, true);
  for (let i = 0; i < 20; i += 1) assert.equal(cast(w, 'war_whirlwind').reason, 'cooldown');
  assert.equal(p._channelTicks, 0);
  w.now += 250;
  assert.equal(cast(w, 'war_whirlwind').ok, true);
  assert.equal(p._channelTicks, 1);
});

test('leech does not heal on a miss', () => {
  for (const id of ['cul_sacrificial_brand', 'cul_sacrificial_stab']) {
    const w = makeWorld();
    const p = addPlayer(w);
    p._buffMods = { dealt: 1, speed: 1, atk: 1, leech: 0.3, crit: 0, critDmg: 0, critNext: 0, nextMult: 1, reach: 1, range: 0 };
    p.hp = 500;
    const s = getSkillById(id);
    assert.equal(cast(w, id, C.x + 100, C.y).ok, true);
    assert.equal(p.hp, 500 - Math.round(p.maxHp * s.cost / 100), id);
  }
});

test('Bow Bash needs a bow', () => {
  assert.equal(BOW_BASH_WEAPON, 'bow');
});

test('Flowing Strike hits what it dashes through', () => {
  const w = makeWorld();
  const p = addPlayer(w);
  const passed = addCreature(w, 'passed', C.x + 200, C.y); // beyond the old reach from the departure point
  assert.equal(cast(w, 'mnk_flowing_strike', C.x + 100, C.y).ok, true);
  assert.ok(p.x > 1100, 'dashed');
  assert.ok(lost(passed) > 0);
});
