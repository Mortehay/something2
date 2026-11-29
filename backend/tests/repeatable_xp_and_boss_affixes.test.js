'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { repeatableXp } = require('../src/services/questsService.js');
const { xpToNext } = require('../src/services/playerStats.js');

// A daily was worth 20 XP to a level-100 character: its reward is tied to its own required level (1).
test('a daily or weekly is worth a share of the level the character is on', () => {
  const daily = { repeat_kind: 'daily' };
  const weekly = { repeat_kind: 'weekly' };
  assert.equal(repeatableXp(daily, 100, 20), Math.round(xpToNext(100) * 0.15));
  assert.equal(repeatableXp(weekly, 100, 1776), Math.round(xpToNext(100) * 0.5));
  assert.ok(repeatableXp(daily, 150, 20) > 1000, 'the top level still gets a real reward');
});

test('never less than the stored reward, and a one-time quest is unchanged', () => {
  assert.equal(repeatableXp({ repeat_kind: 'daily' }, 1, 500), 500);
  assert.equal(repeatableXp({ repeat_kind: 'none' }, 100, 500), 500);
  assert.equal(repeatableXp({ repeat_kind: 'daily' }, 100, 0), 0, 'a quest that pays no XP still pays none');
});

// A boss drop reached the ground without its affixes, so the loot filter's affix rules could not see it
// (and auto-loot could skip it) until the chunk was re-read.
test('boss loot inserts return the affixes to the ground sim', () => {
  for (const f of ['bossLoot.js', 'worldBoss.js']) {
    const src = fs.readFileSync(path.join(__dirname, '../src/authority', f), 'utf8');
    const statements = src.split('INSERT INTO world_items').slice(1).filter((s) => /affixes\)/.test(s.slice(0, 260)));
    assert.ok(statements.length > 0, `${f}: no affixed insert found`);
    for (const s of statements) assert.match(s.slice(0, 900), /RETURNING[^`]*affixes/, `${f}: RETURNING without affixes`);
  }
});
