// The SQL behind the two things that moved from memory into the database: character_vitals
// (authority/vitalsStore.js) and world_items.player_dropped (loot.js dropItem). DB only.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Pool } = require('pg');
const vitalsStore = require('../src/authority/vitalsStore.js');
const { createCharacter } = require('../src/services/characters.js');
const { dropItem } = require('../src/authority/loot.js');
const { withFixtureWorld } = require('./helpers/fixtureWorld');

const URL_ = process.env.TEST_DATABASE_URL;
const TAG = `audit_persist_${process.pid}_${Date.now().toString(36)}`;

test('vitals round-trip, the drop marker is written, both against the real schema', { skip: URL_ ? false : 'no TEST_DATABASE_URL' }, async () => {
  const pool = new Pool({ connectionString: URL_, max: 2 });
  let userId = null;
  try {
    await withFixtureWorld(pool, async (worldId) => {
      const u = await pool.query("INSERT INTO users (username, password_hash) VALUES ($1, 'x') RETURNING id", [`${TAG}u`]);
      userId = u.rows[0].id;
      const cls = await pool.query("SELECT id FROM entity_types WHERE name = 'Warrior'");
      const character = await createCharacter(pool, userId, `${TAG}c`.slice(0, 24), cls.rows[0].id);

      const at = Date.now();
      assert.equal(await vitalsStore.loadVitals(pool, character.id), null);
      await vitalsStore.saveVitals(pool, character.id, { at, hp: 104, hpFraction: 0.8, mana: 3.5 });
      assert.deepEqual(await vitalsStore.loadVitals(pool, character.id), { at, hp: 104, hpFraction: 0.8, mana: 3.5 });
      await vitalsStore.saveVitals(pool, character.id, { at, dead: true });
      assert.deepEqual(await vitalsStore.loadVitals(pool, character.id), { at, dead: true });
      // Nothing worth keeping removes the row.
      await vitalsStore.saveVitals(pool, character.id, { at });
      assert.equal(await vitalsStore.loadVitals(pool, character.id), null);

      const type = await pool.query("SELECT id FROM item_types WHERE category = 'weapon' LIMIT 1");
      const item = await pool.query('INSERT INTO player_items (character_id, item_type_id) VALUES ($1, $2) RETURNING id', [character.id, type.rows[0].id]);
      const p = { x: 0, y: 0, width: 1, height: 1, dropGrace: new Map(), inv: { items: [{ id: item.rows[0].id }], equipment: {} } };
      const entry = { worldId, world: { getPlayer: () => p, groundItems: { add() {} } } };
      const dropped = await dropItem(pool, entry, '1', character.id, item.rows[0].id, { ttlMs: 60000 });
      assert.equal(dropped.ok, true, dropped.reason);
      const row = await pool.query('SELECT player_dropped FROM world_items WHERE id = $1', [dropped.item.id]);
      assert.equal(row.rows[0].player_dropped, true);
    }, { prefix: `zz${TAG}` });
  } finally {
    if (userId != null) await pool.query('DELETE FROM users WHERE id = $1', [userId]).catch(() => {});
    await pool.end();
  }
});
