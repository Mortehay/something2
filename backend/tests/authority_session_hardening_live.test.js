// Session / inventory hardening through the real authority: a fake pool and a real WebSocket client (the
// loot_filter_live.test.js harness). No DB.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');
const { attachAuthority } = require('../src/authority/server.js');
const { claimItem, dropItem, commitBossXp } = require('../src/authority/loot.js');

for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'EMAIL_GATE_FORCE']) delete process.env[k];

const SECRET = 'test-secret-session-hardening';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const open = [];
test.afterEach(() => { while (open.length) { try { open.pop().close(); } catch { /* closed */ } } });

function fakePool({ owed = false, commitDelay = 0 } = {}) {
  const st = { sql: [], ground: [], owed, holder: 'char', equipped: [] };
  async function route(sql, p = []) {
    st.sql.push(sql);
    await wait(2); // every query costs a round trip
    if (/UPDATE character_quests cq SET reward_item_pending = false/i.test(sql)) {
      if (!st.owed) return { rows: [], rowCount: 0 };
      st.owed = false;
      return { rows: [{ quest_id: 1, item: 'dagger' }], rowCount: 1 };
    }
    if (/SET reward_item_pending = true/i.test(sql)) { st.owed = true; return { rows: [], rowCount: 1 }; }
    if (/INSERT INTO world_items/i.test(sql)) {
      const row = { id: `g${st.ground.length}`, item_type_id: 1, x: p[1], y: p[2], quantity: 1 };
      st.ground.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (/INSERT INTO account_items/i.test(sql)) return { rows: [{ id: 'a1', slot: 1, item_type_id: 1, quantity: 1 }], rowCount: 1 };
    if (/SET character_id = NULL, account_item_id/i.test(sql)) return { rows: [], rowCount: 1 };
    if (/INSERT INTO player_equipment/i.test(sql)) {
      // The statement's own ownership predicate, as the database applies it.
      assert.match(sql, /FROM player_items pi WHERE pi\.character_id = \$1 AND pi\.id = \$3/);
      if (st.holder !== 'char') return { rows: [], rowCount: 0 };
      st.equipped.push(p);
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT item_type_id, quantity, soulbound FROM player_items/i.test(sql)) {
      await wait(commitDelay);
      st.holder = 'bank';
      return { rows: [{ item_type_id: 1, quantity: 1 }], rowCount: 1 };
    }
    if (/FROM player_items pi/i.test(sql) && /player_item_affixes/i.test(sql)) {
      return { rows: st.holder === 'char' ? [{ id: 'i1', item_type_id: 1, quantity: 1 }] : [] };
    }
    if (/FROM characters/i.test(sql)) return { rows: [{ id: Number(p[0]), entity_type_id: 1 }], rowCount: 1 };
    if (/FROM worlds w WHERE w\.id/i.test(sql)) return { rows: [{ is_entry: true, allows_fast_travel: true, visited: false, visited_any: false, last_world: null }] };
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
  open.push({ close() { handle.close(); if (server.listening) server.close(); } });
  await new Promise((r) => server.listen(0, r));
  return { handle, url: `ws://127.0.0.1:${server.address().port}/authority` };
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
const join = (ws, world = 'w1', character = 1) => send(ws, { type: 'join', character_id: character, world_id: world });
async function until(what, fn, ms = 3000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await wait(10);
  }
}
const joined = (ws) => until('joined', () => ws.frames.some((f) => f.type === 'joined'));
async function enter(url, world = 'w1', character = 1) {
  const ws = await sock(url);
  join(ws, world, character);
  await joined(ws);
  return ws;
}

test('a burst of join frames delivers an owed reward item once', async () => {
  const pool = fakePool({ owed: true });
  const { url } = await boot(pool);
  const ws = await sock(url);
  for (let i = 0; i < 20; i += 1) join(ws);
  await joined(ws);
  await wait(200);
  assert.equal(pool.st.ground.length, 1);
  assert.equal(pool.st.owed, false);
});

test('a reward whose drop fails stays owed', async () => {
  const pool = fakePool({ owed: true });
  const base = pool.query;
  pool.query = async (sql, p) => {
    if (/INSERT INTO world_items/i.test(sql)) throw new Error('boom');
    return base(sql, p);
  };
  const { url } = await boot(pool);
  await enter(url);
  await wait(200);
  assert.equal(pool.st.owed, true);
});

test('two join frames on one socket leave one player in one world, and none after the close', async () => {
  const { handle, url } = await boot(fakePool());
  const ws = await sock(url);
  join(ws, 'w1', 1);
  join(ws, 'w2', 2);
  await joined(ws);
  await wait(200);
  const players = () => [...handle.worlds.values()].filter((e) => e.world.getPlayer('1')).length;
  assert.equal(players(), 1);
  assert.equal(ws.frames.filter((f) => f.type === 'joined').length, 1);
  ws.close();
  await wait(200);
  assert.equal(players(), 0);
});

test('a rejoin reads the bag after the old session\'s running deposit, and cannot equip the banked item', async () => {
  const pool = fakePool({ commitDelay: 200 });
  const { handle, url } = await boot(pool);
  const a = await enter(url);
  const e = handle.worlds.get('w1');
  const p = e.world.getPlayer('1');
  e.villages = [{ id: 1, bankX: p.x + p.width / 2, bankY: p.y + p.height / 2 }];
  send(a, { type: 'deposit', itemId: 'i1' });
  send(a, { type: 'deposit', itemId: 'i1' }); // queued behind the first: dropped once the session is replaced
  await wait(40);
  const b = await enter(url);
  const n = e.world.getPlayer('1');
  assert.deepEqual(n.inv.items.map((i) => i.id), []);
  await wait(300);
  assert.equal(pool.st.sql.filter((q) => /SELECT item_type_id, quantity, soulbound FROM player_items/i.test(q)).length, 1);
  // Even with a stale bag in memory the equip statement refuses.
  n.inv.items.push({ id: 'i1', typeId: 1, quantity: 1 });
  send(b, { type: 'equip', itemId: 'i1', slot: 'main_hand' });
  await until('the refusal', () => b.frames.some((f) => f.type === 'error' && f.message === 'you do not own that item'));
  assert.deepEqual(n.inv.equipment, {});
  assert.equal(pool.st.equipped.length, 0);
});

test('a claim that finishes after the session changed character stays out of the new bag', async () => {
  const player = { characterId: 2, inv: { items: [], equipment: {} } };
  const entry = {
    claiming: new Set(),
    world: { weapons: new Map(), getPlayer: () => player, groundItems: { remove() {} } },
  };
  const pool = { query: async () => ({ rowCount: 1, rows: [{ id: 'i9', item_type_id: 1, quantity: 1 }] }) };
  assert.ok(await claimItem(pool, entry, '1', 1, 'g1'));
  assert.deepEqual(player.inv.items, []);
});

test('reconnecting keeps hp and mana; a full pool comes back full', async () => {
  const { handle, url } = await boot(fakePool());
  let ws = await enter(url);
  const p = handle.worlds.get('w1').world.getPlayer('1');
  p.hp = 3; p.mana = 0;
  ws.close();
  await wait(200);
  ws = await enter(url);
  const q = handle.worlds.get('w1').world.getPlayer('1');
  assert.ok(q.hp < q.maxHp / 2, `hp ${q.hp}`);
  assert.ok(q.mana < q.maxMana / 2, `mana ${q.mana}`);
});

test('the remembered pools expire', async () => {
  const { handle, url } = await boot(fakePool(), { vitalsMemoryMs: 50 });
  let ws = await enter(url);
  handle.worlds.get('w1').world.getPlayer('1').hp = 3;
  ws.close();
  await wait(200);
  ws = await enter(url);
  const q = handle.worlds.get('w1').world.getPlayer('1');
  assert.equal(q.hp, q.maxHp);
});

test('leaving while dying does not skip the death', async () => {
  const { handle, url } = await boot(fakePool(), { tickMs: 500 });
  let ws = await enter(url);
  const first = handle.worlds.get('w1').world;
  // Between two ticks: dead, and gone before resolveDeaths sees it.
  await until('a tick', () => ws.frames.some((f) => f.type === 'state'), 2000);
  first.getPlayer('1').hp = 0;
  ws.terminate();
  await wait(150);
  const seen = [];
  ws = await sock(url);
  join(ws);
  await joined(ws);
  const world = handle.worlds.get('w1').world;
  const resolve = world.resolveDeaths.bind(world);
  world.resolveDeaths = () => { const died = resolve(); seen.push(...died); return died; };
  await until('the death', () => seen.includes('1'), 2000);
});

test('an unused travel arrival expires: it is not a recall', async () => {
  const pool = fakePool();
  const base = pool.query;
  // No fast travel, never visited: only a pending arrival can authorize w2.
  pool.query = async (sql, p) => {
    if (/FROM worlds w WHERE w\.id/i.test(sql)) {
      return { rows: [{ is_entry: p.includes('w1'), allows_fast_travel: false, visited: false, visited_any: true, last_world: 'w1' }] };
    }
    return base(sql, p);
  };
  const { handle, url } = await boot(pool, { arrivalTtlMs: 150 });
  const doorway = async () => {
    const ws = await enter(url);
    const e = handle.worlds.get('w1');
    // An east doorway under the player.
    e.links = new Map([['E', { toWorldId: 'w2', toWidth: 8, toHeight: 8 }]]);
    e.row.width = 8; e.row.height = 8;
    const p = e.world.getPlayer('1');
    p._arrivalTile = null;
    p.x = 7 * 100 + 10; p.y = 4 * 100 + 10;
    e.world.map.getTileAt = () => 'map_doorway';
    await until('transition', () => ws.frames.some((f) => f.type === 'transition'));
    ws.close();
  };
  await doorway();
  await wait(400);
  const late = await sock(url);
  join(late, 'w2');
  await until('the refusal', () => late.frames.some((f) => f.message === 'you cannot travel there'));
});

test('an item any player dropped earns no collect credit, for anyone', async () => {
  const row = { id: 'ground-1', item_type_id: 1 };
  const pool = { query: async (sql) => (/INSERT INTO world_items/i.test(sql) ? { rowCount: 1, rows: [row] } : { rowCount: 0, rows: [] }) };
  const players = {
    1: { x: 0, y: 0, width: 1, height: 1, dropGrace: new Map(), inv: { items: [{ id: 'i1' }], equipment: {} } },
  };
  const entry = { worldId: 'w', world: { getPlayer: (id) => players[id], groundItems: { add() {} } } };
  assert.ok((await dropItem(pool, entry, '1', 1, 'i1')).ok);
  assert.ok(entry.playerDrops.has('ground-1'));

  const { handle, url } = await boot(fakePool());
  const ws = await enter(url);
  const live = handle.worlds.get('w1');
  live.playerDrops.add('ground-1');
  handle._flushAndPrune(live).catch(() => {});
  ws.close();
  await wait(200);
  assert.equal(handle.worlds.has('w1'), false, 'fixture premise: the empty world was evicted');
  await enter(url);
  assert.ok(handle.worlds.get('w1').playerDrops.has('ground-1'), 'the memory outlives the world entry');
});

test('a dungeon boss share is capped by the receiver\'s own level', async () => {
  const paid = [];
  const query = async (sql, p) => {
    if (/FROM player_progression/i.test(sql) && !/^\s*INSERT/i.test(sql)) {
      return { rowCount: 1, rows: [{ experience: '0', level: 1, strength: 5, dexterity: 5, constitution: 5, intelligence: 5, wisdom: 5, charisma: 5 }] };
    }
    if (/UPDATE player_progression/i.test(sql)) return { rowCount: 1, rows: [{ character_id: p[0], experience: String(p[1]), level: p[2] }] };
    return { rowCount: 1, rows: [] };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const entry = { world: { getPlayer: () => ({ characterId: 7 }) } };
  const [capped] = await commitBossXp(pool, entry, { damagers: ['1'] }, { killerUserId: '1', xp: 13680, capFixed: 120 });
  const [free] = await commitBossXp(pool, entry, { damagers: ['1'] }, { killerUserId: '1', xp: 13680 });
  assert.equal(capped.awarded, 120);
  assert.equal(free.awarded, 13680);
});
