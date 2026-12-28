// A player's death is announced once, at the place they died, although the same
// pass already heals them and moves them to the respawn point.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { World } = require('../src/authority/world.js');

const stubMap = () => ({ chunkSize: 8, isWalkable: () => true, speedAt: () => 1, getChunk: () => [] });
const DAGGER = { id: 1, name: 'dagger', category: 'weapon', kind: 'melee', damage: 8, cooldown: 0.3, reach: 80, arc_width: 0.6, mana_cost: 0, element: null };

function world() {
  const w = new World(stubMap(), new Map([[1, DAGGER]]), 1);
  w.addPlayer('u1', { x: 400, y: 400 });
  const p = w.getPlayer('u1');
  p.x = 1000; p.y = 1200;
  return { w, p };
}

test('a death is announced where it happened, and only once', () => {
  const { w, p } = world();
  p.hp = 0;
  assert.deepEqual(w.resolveDeaths(), ['u1']);
  assert.deepEqual([p.x, p.y, p.hp], [400, 400, p.maxHp], 'the respawn is unchanged');
  assert.deepEqual(w.drainSfx(), [{ e: 'death', a: 'p:u1', x: 1032, y: 1232 }]);
  assert.deepEqual(w.resolveDeaths(), []);
  assert.deepEqual(w.drainSfx(), []);
});

test('a Blood Rebirth revive is not announced as a death', () => {
  const { w, p } = world();
  const skillBalance = require('../src/authority/skillBalance.js');
  const original = skillBalance.takeRevive;
  skillBalance.takeRevive = () => 0.5;
  try {
    p.hp = 0;
    assert.deepEqual(w.resolveDeaths(), []);
    assert.deepEqual(w.drainSfx().filter((e) => e.e === 'death'), []);
  } finally { skillBalance.takeRevive = original; }
});
