// Through the real authority (fake pool, real WebSocket; the authority_session_hardening_live
// harness): buffed hp across a rejoin, pools across a server restart, the answer to a refused
// cast, the travel arrival window and the player-drop marker. No DB.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');
const { attachAuthority, ARRIVAL_TTL_MS } = require('../src/authority/server.js');
const { dropItem } = require('../src/authority/loot.js');
const bal = require('../src/authority/skillBalance.js');
const { applyStun } = require('../src/authority/effects.js');

for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_GATE_FORCE']) delete process.env[k];

const SECRET = 'test-secret-audit-session';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const open = [];
// The buff carrier is module state keyed by character, so every test plays its own character:
// otherwise one test's bear form arrives in the next, where casting it again takes it OFF.
let characterId = 100;
test.beforeEach(() => { characterId += 1; });
test.afterEach(() => { while (open.length) { try { open.pop().close(); } catch { /* closed */ } } });

// `vitals` stands in for the character_vitals table and outlives a server "restart".
function fakePool({ vitals = new Map(), groundRows = [], travel = true } = {}) {
  const st = { vitals };
  async function route(sql, p = []) {
    await wait(1);
    if (/INSERT INTO character_vitals/i.test(sql)) {
      const [id, hp, hp_fraction, mana, stamina, dead, saved_at] = p;
      vitals.set(id, { hp, hp_fraction, mana, stamina, dead, saved_at });
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE FROM character_vitals/i.test(sql)) { vitals.delete(p[0]); return { rows: [] }; }
    if (/FROM character_vitals/i.test(sql)) return { rows: vitals.has(p[0]) ? [vitals.get(p[0])] : [] };
    if (/FROM world_items/i.test(sql)) return { rows: groundRows };
    if (/FROM characters/i.test(sql)) return { rows: [{ id: Number(p[0]), entity_type_id: 1 }], rowCount: 1 };
    if (/FROM worlds w WHERE w\.id/i.test(sql)) {
      return { rows: [travel
        ? { is_entry: true, allows_fast_travel: true, visited: false, visited_any: false, last_world: null }
        : { is_entry: p.includes('w1'), allows_fast_travel: false, visited: false, visited_any: true, last_world: 'w1' }] };
    }
    if (/FROM worlds WHERE id/i.test(sql)) return { rows: [{ id: p[0], seed: '1', chunk_size: 8, name: p[0] }] };
    if (/FROM tile_types/i.test(sql)) return { rows: [{ name: 'grass', walkable: true, speed: 1 }] };
    if (/token_version.*FROM users WHERE/i.test(sql)) return { rows: [{ token_version: 1 }] };
    if (/FROM item_types/i.test(sql)) {
      return { rows: [{ id: 1, name: 'dagger', category: 'weapon', slot: 'main_hand', two_handed: false, kind: 'melee', damage: 8, cooldown: 0.3, reach: 80, arc_width: 6.3, mana_cost: 0 }] };
    }
    if (/SELECT gold FROM users/i.test(sql)) return { rows: [{ gold: 0 }] };
    if (/FROM player_progression/i.test(sql) && !/^\s*INSERT/i.test(sql)) {
      return { rows: [{ experience: '0', level: 1, strength: 5, dexterity: 5, constitution: 5, intelligence: 5, wisdom: 5, charisma: 5 }] };
    }
    return { rows: [], rowCount: 0 };
  }
  return { st, query: route, connect: async () => ({ query: route, release() {} }) };
}

async function boot(pool, opts = {}) {
  const server = http.createServer();
  const handle = attachAuthority(server, pool, { jwtSecret: SECRET, tickMs: 20, creatureBroadcastEvery: 2, creatureFlushMs: 100000, ...opts });
  const stop = () => { handle.close(); if (server.listening) server.close(); };
  open.push({ close: stop });
  await new Promise((r) => server.listen(0, r));
  return { handle, stop, url: `ws://127.0.0.1:${server.address().port}/authority` };
}
async function until(what, fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await wait(10);
  }
}
async function sock(url) {
  const ws = new WebSocket(`${url}?token=${jwt.sign({ user_id: 1, tv: 1 }, SECRET)}`);
  const frames = [];
  ws.on('message', (d) => frames.push(JSON.parse(d)));
  open.push({ close() { ws.terminate(); } });
  await new Promise((r) => ws.on('open', r));
  ws.frames = frames;
  return ws;
}
const send = (ws, o) => ws.send(JSON.stringify(o));
async function enter(url, world = 'w1') {
  const ws = await sock(url);
  send(ws, { type: 'join', character_id: characterId, world_id: world });
  await until('joined', () => ws.frames.some((f) => f.type === 'joined'));
  return ws;
}
const player = (handle, world = 'w1') => handle.worlds.get(world).world.getPlayer('1');
// No regeneration, so the numbers read back are the numbers carried.
const still = (p) => { p.stats = { ...p.stats, hpRegen: 0, manaRegen: 0 }; };
const bearForm = (handle) => {
  const p = player(handle);
  bal.castBuff(p, { id: 'dru_bear_form', nameEn: 'Bear Form' }, handle.worlds.get('w1').world.now);
  assert.equal(bal.activeForm(p), 'bear', 'fixture premise');
  return p;
};
const near = (a, b, slack, label) => assert.ok(Math.abs(a - b) <= slack, `${label}: ${a} vs ${b}`);

for (const [label, destination] of [['a rejoin', 'w1'], ['crossing to another world', 'w2']]) {
  test(`${label} keeps a buffed form's hp and fraction`, async () => {
    const { handle, url } = await boot(fakePool());
    const ws = await enter(url);
    const p = bearForm(handle);
    const buffedMax = p.maxHp;
    still(p);
    p.hp = Math.round(buffedMax * 0.8);
    const hp = p.hp;
    ws.close();
    await wait(150);
    await enter(url, destination);
    const q = player(handle, destination);
    assert.equal(q.maxHp, buffedMax, 'the form came back');
    near(q.hp, hp, 2, 'hp (a regen tick of slack)');
    assert.ok(q.hp < q.maxHp * 0.85, `not healed: ${q.hp}/${q.maxHp}`);
  });
}

test('a second session replacing the first keeps the form and the hp', async () => {
  const { handle, url } = await boot(fakePool());
  await enter(url);
  const p = bearForm(handle);
  const buffedMax = p.maxHp;
  p.hp = Math.round(buffedMax * 0.5);
  await enter(url);
  const q = player(handle);
  assert.equal(q.maxHp, buffedMax);
  near(q.hp / q.maxHp, 0.5, 0.05, 'fraction');
});

test('full hp in a form comes back full', async () => {
  const { handle, url } = await boot(fakePool());
  const ws = await enter(url);
  const p = bearForm(handle);
  p.hp = p.maxHp;
  ws.close();
  await wait(150);
  await enter(url);
  const q = player(handle);
  assert.equal(q.hp, q.maxHp);
});

test('the carried pools survive a server restart, once', async () => {
  const vitals = new Map();
  const first = await boot(fakePool({ vitals }));
  const ws = await enter(first.url);
  const p = player(first.handle);
  p.hp = 3; p.mana = 0; p.stamina = 1;
  ws.close();
  await until('the row', () => vitals.has(characterId));
  first.stop();

  const second = await boot(fakePool({ vitals }));
  await enter(second.url);
  const q = player(second.handle);
  assert.ok(q.hp < q.maxHp / 2, `hp ${q.hp}/${q.maxHp}`);
  assert.ok(q.mana < q.maxMana / 2, `mana ${q.mana}`);
  assert.ok(q.stamina < q.maxStamina / 2, `stamina ${q.stamina}`);
  await until('the row consumed', () => !vitals.has(characterId));
});

test('a drain writes the pools of the players still connected', async () => {
  const vitals = new Map();
  const { handle, url } = await boot(fakePool({ vitals }));
  await enter(url);
  player(handle).hp = 3;
  await handle.drain();
  const row = vitals.get(characterId);
  assert.ok(row && row.hp_fraction < 0.5, JSON.stringify(row));
});

test('a stored row older than the window is ignored', async () => {
  const vitals = new Map([[characterId, { hp: 3, hp_fraction: 0.01, mana: 0, stamina: 0, dead: false, saved_at: new Date(Date.now() - 11 * 60 * 1000) }]]);
  const { handle, url } = await boot(fakePool({ vitals }));
  await enter(url);
  const q = player(handle);
  assert.equal(q.hp, q.maxHp);
});

test('every refused cast is answered with skillRefused carrying the skill id', async () => {
  const { handle, url } = await boot(fakePool());
  const ws = await enter(url);
  const world = handle.worlds.get('w1').world;
  const p = player(handle);
  const refusal = async (skillId) => {
    const seen = ws.frames.filter((f) => f.type === 'skillRefused').length;
    send(ws, { type: 'castSkill', skillId, targetX: 0, targetY: 0, ax: 1, ay: 0 });
    await until(`refusal of ${skillId}`, () => ws.frames.filter((f) => f.type === 'skillRefused').length > seen);
    const f = ws.frames.filter((x) => x.type === 'skillRefused').pop();
    assert.equal(f.skillId, skillId);
    return f;
  };
  p.ownedGems = new Set();
  const unlearned = await refusal('war_battle_shout');
  assert.equal(unlearned.reason, 'not_learned');
  assert.equal(unlearned.error, 'You have not learned that skill');
  p.ownedGems = null;
  assert.equal((await refusal('no_such_skill')).reason, 'refused');
  applyStun(p, 60000, world.now);
  assert.equal((await refusal('war_battle_shout')).reason, 'interrupted');
  p.effects.clear();
  p.hp = 0; p._owedDeath = false;
  world.resolveDeaths = () => [];
  assert.equal((await refusal('war_battle_shout')).reason, 'dead');
});

test('a travel arrival outlives a slow load', async () => {
  assert.equal(ARRIVAL_TTL_MS, 5 * 60 * 1000);
  const { handle, url } = await boot(fakePool({ travel: false }));
  const ws = await enter(url);
  const e = handle.worlds.get('w1');
  e.links = new Map([['E', { toWorldId: 'w2', toWidth: 8, toHeight: 8 }]]);
  e.row.width = 8; e.row.height = 8;
  const p = player(handle);
  p._arrivalTile = null;
  p.x = 7 * 100 + 10; p.y = 4 * 100 + 10;
  e.world.map.getTileAt = () => 'map_doorway';
  await until('transition', () => ws.frames.some((f) => f.type === 'transition'));
  ws.close();
  await wait(100);
  const realNow = Date.now;
  Date.now = () => realNow() + 4 * 60 * 1000;
  try {
    const late = await sock(url);
    send(late, { type: 'join', character_id: characterId, world_id: 'w2' });
    for (let i = 0; i < 300 && !late.frames.some((f) => f.type === 'joined' || f.type === 'error'); i += 1) await wait(10);
    assert.ok(late.frames.some((f) => f.type === 'joined'), JSON.stringify(late.frames.filter((f) => f.type === 'error')));
  } finally { Date.now = realNow; }
});

test('a drop marks its row, and a freshly loaded chunk remembers the marker', async () => {
  const seen = [];
  const pool = { query: async (sql, p) => { seen.push({ sql, p }); return /INSERT INTO world_items/i.test(sql) ? { rowCount: 1, rows: [{ id: 'g1', item_type_id: 1 }] } : { rowCount: 0, rows: [] }; } };
  const players = { 1: { x: 0, y: 0, width: 1, height: 1, dropGrace: new Map(), inv: { items: [{ id: 'i1' }], equipment: {} } } };
  const entry = { worldId: 'w', world: { getPlayer: (id) => players[id], groundItems: { add() {} } } };
  assert.ok((await dropItem(pool, entry, '1', 1, 'i1')).ok);
  // Written by the same statement that moves the item to the ground.
  const insert = seen.find((s) => /INSERT INTO world_items/.test(s.sql));
  assert.match(insert.sql, /player_dropped\)[\s\S]*d\.enchant_level,\s*true\s+FROM d/);

  // A new process: nothing in memory, the rows say who was dropped.
  const groundRows = [
    { id: 'dropped', item_type_id: 1, x: 150, y: 150, player_dropped: true },
    { id: 'found', item_type_id: 1, x: 160, y: 160, player_dropped: false },
  ];
  const { handle, url } = await boot(fakePool({ groundRows }));
  await enter(url);
  await until('the markers', () => handle.worlds.get('w1').playerDrops.has('dropped'));
  assert.equal(handle.worlds.get('w1').playerDrops.has('found'), false);
});
