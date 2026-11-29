// Drop-table rolling. Pure and rng-injectable so drops are deterministic under
// test; the caller supplies the rows and performs the INSERTs.

const { CREATURE_SIZE } = require('./creatures');
const { freeSlots } = require('./items');
const { rollRarity } = require('./rarity.js');
const { legacyMagicFind, legacyGoldAmount } = require('../services/legacyEffects.js');
const { rollItemInstance } = require('./affixes.js');
const { scrollDropTypeIds, spawnScrollsOnGround } = require('./scrollDrops.js');
const { awardXp, loadProgression } = require('../services/progressionStore.js');
const { xpForKill } = require('../services/playerStats.js');
const { xpShareFactor } = require('./party.js');
const { RESPAWN_DELAY_MS } = require('../services/creatureRespawn');

// Upper bound on a single row's rolled quantity. The DB only constrains
// min_qty <= max_qty (CHECK (min_qty >= 1 AND max_qty >= min_qty)) — nothing
// stops a bad catalog row (min_qty and/or max_qty) from being huge, which
// would push a huge number of entries into `out` and hang/OOM the process.
// Applied to the final rolled quantity (not to `min`/`max` individually), so
// both an oversized max_qty AND an oversized min_qty clamp to something
// finite, and rng is still monotonic (a higher rng never yields fewer items).
const MAX_DROP_QTY = 100;

// Roll each drop row independently. Returns one item_type_id per unit of
// quantity (no stacking this slice — every drop is its own instance).
function rollDrops(dropRows, rng = Math.random) {
  const out = [];
  for (const row of dropRows || []) {
    // `chance` is a numeric column, which pg returns as a string.
    const chance = Number(row.chance);
    if (!Number.isFinite(chance) || chance <= 0) continue;
    if (rng() >= chance) continue;
    const min = Math.max(1, Number(row.min_qty) || 1);
    const max = Math.max(min, Number(row.max_qty) || min);
    const qty = Math.min(MAX_DROP_QTY, min + Math.floor(rng() * (max - min + 1)));
    for (let i = 0; i < qty; i++) out.push(row.item_type_id);
  }
  return out;
}

// Gold amount for a creature death. `range` is {min,max} from entry.creatureGold.
// Returns 0 when the creature drops no gold (max 0 / missing range). Monotonic
// in rng so a higher roll never yields less, matching rollDrops' contract.
function rollGold(range, rng = Math.random) {
  const max = Math.max(0, Math.floor((range && range.max) || 0));
  if (max <= 0) return 0;
  const min = Math.max(0, Math.min(max, Math.floor((range && range.min) || 0)));
  return min + Math.floor(rng() * (max - min + 1));
}

// The single authoritative creature-death commit. rowCount === 1 means THIS
// call finalized the death, which is what licenses the drop roll AND the XP
// award: two damage sources reporting the same creature id in one tick cannot
// double-drop or double-pay, and a death that fails to persist grants nothing
// (so the DB never disagrees with what players received). Any future kill
// site must route through here.
//
// Runs the DELETE, the XP award and the drop roll in ONE transaction — a
// checked-out client, not the bare pool — so all three stand or fall
// together. `awardXp` takes a `SELECT ... FOR UPDATE` row lock that only
// serializes concurrent awards for the same player when it runs inside a
// real transaction (see progressionStore.js); calling it on the bare pool
// would silently lose that guarantee.
//
// `killerUserId` is `null` for a kill with no responsible player (a guard, or
// a riderless effect) — the XP branch is skipped entirely for those, not
// just zeroed, so a guard kill issues no player_progression queries at all.
//
// Returns `null` when the rowCount gate refuses (already finalized elsewhere,
// or the id never existed) — the caller must not treat that as "awarded
// nothing to a real kill", it means no kill was committed here at all.
// Otherwise returns `{ awarded, leveledUp, newLevel, progression,
// killerUserId }`, which server.js's onCreatureDeath uses to move the live
// player's pools (on level-up) and push a wire update to their socket.
// SOMET-481: `rarityAnchors`/`affixPool` are accepted and forwarded rather
// than left to spawnDrops' own entry-defaults. They resolve to the same values
// either way, but naming them here makes the rarity roll a VISIBLE part of the
// kill path -- a caller reading this signature can see that a death rolls
// rarity, and a test can drive the whole commit with an explicit table instead
// of mutating the entry.
// Victor's Boon (the World Boss reward) and any other buff with an xp multiplier: read
// off the player's live buff mods, 1 for everyone else.
function xpBoonOf(entry, userId) {
  const p = userId == null || !entry || !entry.world ? null : entry.world.getPlayer(userId);
  return p && p._buffMods && p._buffMods.xp > 1 ? p._buffMods.xp : 1;
}
function withXpBoon(entry, userId, amount, mult = xpBoonOf(entry, userId)) {
  return mult === 1 ? amount : Math.round(amount * mult);
}

async function commitCreatureDeath(pool, entry, creatureId, {
  rng = Math.random, ttlMs = 180000, killerUserId = null,
  // Party play (partyService.js). `shareWith` is the userIds, killer included,
  // who split this kill's XP; empty/null = solo, and every line below behaves as
  // it did before parties. `reserve()` returns {userId, until} or null once per
  // dropped item (loot modes); null/absent = free for all.
  shareWith = null, reserve = null,
  // OPT-IN scroll drops (see scrollDrops.js): the production world entry carries scrollRng
  // (server.js); a hand-built fixture entry has none, so it rolls none.
  scrollRng = (entry && entry.scrollRng) || null,
  rarityAnchors = (entry && entry.rarityAnchors) || null,
  affixPool = (entry && entry.affixPool) || [],
} = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const r = await client.query(
      'DELETE FROM world_creatures WHERE id = $1 '
      + 'RETURNING type, x, y, level, home_x, blocks_portal_id', [creatureId],
    );
    if (r.rowCount !== 1) {
      await client.query('ROLLBACK');
      return null;
    }
    const dead = r.rows[0];

    // SOMET-309: schedule the replacement inside the SAME transaction that
    // commits this death. The header comment above establishes that the
    // delete, the XP award and the drop roll stand or fall together; the
    // respawn belongs in that set for the same reason. A kill that paid XP
    // and dropped loot but failed to queue its replacement would be a silent,
    // permanent population leak -- precisely the bug this ticket exists to fix.
    //
    // Wild creatures only. home_x is the structural marker every guard kind
    // shares (village, portal and vault guards all leash to a post via
    // home_x/home_y, and populateWorld's own wipe spares them on exactly this
    // column); blocks_portal_id catches a portal guard specifically. Guards
    // have their own lifecycles -- a vault guard is respawned by the chest
    // sweep -- and queueing them here would duplicate them.
    if (dead.home_x === null && dead.blocks_portal_id === null) {
      // SOMET-609: never for a boss-tier type. Dungeon and world bosses have
      // their own respawn owners and no world_creatures row; this guard covers
      // the admin who tiers a type while instances of it are alive.
      await client.query(
        `INSERT INTO creature_respawns (world_id, type, x, y, level, respawn_at)
         SELECT $1::uuid, $2::text, $3::real, $4::real, $5::int,
                now() + ($6::int * interval '1 millisecond')
          WHERE NOT EXISTS (SELECT 1 FROM entity_types WHERE name = $2::text AND boss_tier IS NOT NULL)`,
        [entry.worldId, dead.type, dead.x, dead.y, dead.level, RESPAWN_DELAY_MS],
      );
    }

    const sharing = Array.isArray(shareWith) && shareWith.length > 1;
    const xpFactor = sharing ? xpShareFactor(shareWith.length) : 1;
    // Solo kills are untouched (no rounding, no floor); only a shared kill is scaled.
    const scaleXp = (n) => (xpFactor === 1 ? n : Math.max(1, Math.round(n * xpFactor)));
    let progression = null;
    let leveledUp = false;
    let newLevel = null;
    let awarded = 0;
    // killerUserId stays the IN-MEMORY identity all the way through the kill
    // pipeline (world.js, projectiles.js) -- it is what getPlayer is keyed by.
    // Progression, though, is per-character (SOMET-257), so the id the XP
    // write needs is resolved here from the live player rather than threaded
    // through three more files. A killer who disconnected between the killing
    // blow and this commit has no player object and simply earns nothing,
    // which is the same outcome as before for a vanished killer.
    const killerCharacterId = killerUserId == null
      ? null
      : ((entry.world.getPlayer(killerUserId) || {}).characterId ?? null);
    if (killerCharacterId != null) {
      // Read BEFORE awardXp so the kill's XP is scaled by the killer's level
      // AT THIS MOMENT, not a value awardXp happens to re-derive. This is an
      // unlocked read (awardXp takes its own locked read right after, inside
      // the same transaction) — a small duplication forced by awardXp's
      // fixed signature (amount in, not creature level + player level), not
      // a correctness gap: the actual write is still serialized by awardXp's
      // own row lock.
      const before = await loadProgression(client, killerCharacterId);
      const amount = withXpBoon(entry, killerUserId, scaleXp(xpForKill(Number(dead.level) || 1, before.level)));
      const award = await awardXp(client, killerCharacterId, amount, 'kill');
      progression = award.progression;
      leveledUp = award.leveledUp;
      newLevel = award.newLevel;
      awarded = award.awarded;
    }
    // The rest of the party, in the SAME transaction as the killer's award: the
    // kill, its XP for everyone, and its drops stand or fall together. Each
    // member's share is scaled by THEIR level against the creature, exactly as a
    // solo kill would be, then by the party factor.
    const shared = [];
    if (sharing) {
      for (const uid of shareWith) {
        if (uid === killerUserId) continue;
        const mp = entry.world.getPlayer(uid);
        if (!mp || mp.characterId == null) continue;
        const before = await loadProgression(client, mp.characterId);
        const aw = await awardXp(client, mp.characterId,
          withXpBoon(entry, uid, scaleXp(xpForKill(Number(dead.level) || 1, before.level))), 'kill');
        shared.push({
          userId: uid, awarded: aw.awarded, leveledUp: aw.leveledUp,
          newLevel: aw.newLevel, progression: aw.progression,
        });
      }
    }

    // The killer's Act IV legacy (Elemental Surge: magic find + gold), read off
    // the LIVE player: it is loaded at join and updated when a quest sets it, so
    // a kill costs no extra query (progression_kill_xp pins the statement count).
    const killer = killerUserId == null ? null : entry.world.getPlayer(killerUserId);
    const legacy = (killer && killer.legacyChoice) || null;
    await spawnDrops(client, entry, dead, {
      rng, ttlMs, rarityAnchors, affixPool, legacy, reserve,
    });
    // An enchant scroll, rarely. Inside the same transaction as the rest of the loot, so a
    // kill's drops stand or fall together; at the corpse's centre like every other drop.
    if (scrollRng) {
      await spawnScrollsOnGround(client, entry, scrollDropTypeIds('creature', scrollRng, entry.world && entry.world.weapons),
        dead.x + CREATURE_SIZE / 2, dead.y + CREATURE_SIZE / 2, { ttlMs });
    }
    await client.query('COMMIT');
    return {
      awarded, leveledUp, newLevel, progression, killerUserId, shared,
      // What died and who earned it, for quest tracking (server.js).
      type: dead.type, killerCharacterId,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// SOMET-735. commitCreatureDeath for a creature with no world_creatures row (a world
// boss, its phase minions, a creature's summons): there is no row to DELETE and no
// respawn to queue, and a world boss pays its loot through its manager, so all that
// is left is the killer's XP. `killed` is the sim's snapshot (takeKilled), null on a
// repeat report. `xp` is a fixed reward; left null, the level formula applies. Returns
// commitCreatureDeath's shape, or null when there is nobody to pay.
async function commitRowlessKill(pool, entry, killed, { killerUserId = null, xp = null, capFixed = null } = {}) {
  const killerCharacterId = killerUserId == null
    ? null
    : ((entry.world.getPlayer(killerUserId) || {}).characterId ?? null);
  if (!killed || killerCharacterId == null) return null;
  // The xp multiplier as it stood at the kill, read before the first await like the character
  // above: a world boss's death grants Victor's Boon (+20% xp) to its damagers, and the boon a
  // kill earns must not boost that same kill (owner's ruling, SOMET-787).
  const boon = xpBoonOf(entry, killerUserId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    let baseAmount = xp != null
      ? xp
      : xpForKill(Number(killed.level) || 1, (await loadProgression(client, killerCharacterId)).level);
    // A dungeon boss share is capped at what that boss would be worth at the receiver's own level, so a very
    // low character landing one hit does not take a high floor's reward.
    if (xp != null && capFixed != null) {
      baseAmount = Math.min(xp, dungeonBossXp(capFixed, (await loadProgression(client, killerCharacterId)).level));
    }
    const amount = withXpBoon(entry, killerUserId, baseAmount, boon);
    const award = await awardXp(client, killerCharacterId, amount, 'kill');
    await client.query('COMMIT');
    return {
      awarded: award.awarded, leveledUp: award.leveledUp, newLevel: award.newLevel, progression: award.progression,
      killerUserId, type: killed.type, killerCharacterId,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// SOMET-735. Who gets what from a boss's fixed XP reward: the killer, or evenly over
// the group, meaning everyone who damaged it and is still in this world. The killer
// keeps the remainder of the division, so the shares add up to the reward. Someone
// who left takes no share, and so loses nobody else any XP.
// What a dungeon / Spire gate boss pays. The entity row's xp_reward is one fixed number (120 for the
// Ossuary Warden), but the same boss is placed on floors from level 12 to 114 with hp and damage scaled to
// the floor: on floor 35 (level 72) it paid 120 XP while an ordinary mob there pays 720. A boss is worth
// BOSS_XP_KILLS ordinary kills of its own level, and never less than its authored number.
const BOSS_XP_KILLS = 12;
function dungeonBossXp(fixedXp, level) {
  const lvl = Math.max(1, Math.round(Number(level)) || 1);
  return Math.max(Number(fixedXp) || 0, BOSS_XP_KILLS * xpForKill(lvl, lvl));
}

function shareBossXp(xp, damagers, killerUserId, isPresent) {
  const killer = killerUserId == null ? null : String(killerUserId);
  const ids = [...new Set([...(damagers || []).map(String), ...(killer == null ? [] : [killer])])].filter(isPresent);
  if (!(xp > 0) || ids.length === 0) return [];
  const each = Math.floor(xp / ids.length);
  const rest = xp - each * ids.length;
  const gets = ids.includes(killer) ? killer : ids[0];
  return ids.map((userId) => ({ userId, xp: userId === gets ? each + rest : each }));
}

// SOMET-735. Pays one boss kill to its group. Each share is its own transaction, so
// one member's failure costs the others nothing. Every commitRowlessKill reads its
// player's character before its first await, so all of them see the world as it stood
// at the kill. Returns the shares that were paid.
async function commitBossXp(pool, entry, killed, { killerUserId = null, xp = 0, capFixed = null } = {}) {
  if (!killed) return [];
  const shares = shareBossXp(xp, killed.damagers, killerUserId, (id) => {
    const player = entry.world.getPlayer(id);
    return !!player && player.characterId != null;
  });
  const settled = await Promise.allSettled(shares.map((share) => commitRowlessKill(pool, entry, killed, {
    killerUserId: share.userId, xp: share.xp, capFixed,
  })));
  for (const s of settled) if (s.status === 'rejected') console.error('boss xp share failed:', s.reason);
  return settled.filter((s) => s.status === 'fulfilled' && s.value).map((s) => s.value);
}

// SOMET-481: `rarityAnchors` and `affixPool` default to the entry's cached
// copies (server.js refreshes them on the sweep cadence), and to "no rolling"
// when the entry carries neither. "No rolling" means every drop is a plain
// white item with no affixes -- which is exactly how this function behaved
// before T13, so every hand-built fixture in the test suite keeps its existing
// expectations without being touched.
async function spawnDrops(pool, entry, dead, {
  rng = Math.random, ttlMs = 180000,
  rarityAnchors = (entry && entry.rarityAnchors) || null,
  affixPool = (entry && entry.affixPool) || [],
  legacy = null,
  reserve = null,
} = {}) {
  // Party loot: stamp each freshly dropped row with its reservation (one call per
  // item, so the individual mode can rotate between members).
  const addGround = (rows) => {
    entry.world.groundItems.add(rows);
    if (!reserve) return;
    for (const r of rows) {
      const res = reserve();
      if (res) entry.world.groundItems.reserve(r.id, res.userId, res.until);
    }
  };
  // world_creatures.type stores the entity type NAME; creature_drops keys on
  // entity_type_id. entry.creatureTypeIds is built at world load, so this costs
  // no query. An unknown name yields no drops rather than throwing.
  const entityTypeId = entry.creatureTypeIds.get(dead.type);
  if (entityTypeId == null) return;
  const dr = await pool.query(
    'SELECT item_type_id, chance, min_qty, max_qty FROM creature_drops WHERE entity_type_id = $1',
    [entityTypeId],
  );

  // Rung-level fallback pool (SOMET-253 Task 7): a SEPARATE query, not a
  // UNION with the one above -- rollDrops is applied to each result set
  // independently, so a creature with rows in only ONE of the two tables
  // still gets that one, and a creature with rows in BOTH gets BOTH.
  // entry.behaviorDrops maps creature type NAME -> behavior_id (built by
  // loadCreatureTypes, mirroring entry.creatureTypeIds' name -> entity_type_id
  // role) -- a creature with no assigned profile (NULL behavior_id) has no
  // rung pool to query at all.
  const behaviorId = entry.behaviorDrops && entry.behaviorDrops.get(dead.type);
  const br = behaviorId != null
    ? await pool.query(
      'SELECT item_type_id, chance, min_qty, max_qty FROM behavior_drops WHERE behavior_id = $1',
      [behaviorId],
    )
    : { rows: [] };

  // dead.x/dead.y are world_creatures' stored position, which is the
  // creature's TOP-LEFT corner (creatures.js center() adds half its
  // CREATURE_SIZE box) — but pickup measures from the player's CENTRE. Spawn
  // the drop at the corpse's centre so it isn't offset from where the
  // creature visibly died.
  const dropX = dead.x + CREATURE_SIZE / 2;
  const dropY = dead.y + CREATURE_SIZE / 2;
  const droppedItemTypeIds = [...rollDrops(dr.rows, rng), ...rollDrops(br.rows, rng)];

  // High tier weapons and armor drop from creatures in the wild based on level
  const cLevel = Math.min(150, Math.max(1, Math.round(Number(dead.level)) || 1));
  // 30% unless the world entry says otherwise (tests that pin an exact drop set
  // it to 0 so the wild-gear roll cannot add an item to their count).
  const gearRollChance = (entry && Number.isFinite(entry.gearRollChance)) ? entry.gearRollChance : 0.30;
  if (rng() < gearRollChance) {
    try {
      // The pool is every piece of gear within WILD_GEAR_BAND required levels of the best bracket the
      // creature may drop. It used to be `ORDER BY req_level DESC LIMIT 15` with no tie-break, and
      // the gear ladder has 24 items per bracket: a different 9 of every bracket (about 40 items in
      // all) were never in the 15 and could not be had from the wild at all. Creatures cap at level
      // 140, so the level-150 bracket would never drop either; from level 130 up the cap is 150.
      const gRes = await pool.query(WILD_GEAR_POOL_SQL, [wildGearCapFor(cLevel), WILD_GEAR_BAND]);
      if (gRes.rows && gRes.rows.length > 0) {
        const pickIdx = Math.floor(rng() * gRes.rows.length);
        const picked = gRes.rows[pickIdx];
        if (picked && picked.id) {
          droppedItemTypeIds.push(picked.id);
        }
      }
    } catch {
      // best-effort
    }
  }

  if (droppedItemTypeIds.length) {
    // SOMET-96: ONE multi-row INSERT, not an awaited INSERT per dropped unit.
    // Bounded by MAX_DROP_QTY and off the tick path, so this was never urgent
    // -- but a creature dropping its cap previously cost that many sequential
    // round trips, each holding a pool connection, and every one of them could
    // fail independently and leave a partial pile on the ground.
    //
    // UNNEST rather than building "($1,$2),($3,$4),..." by hand: the value
    // list stays three bound parameters regardless of drop count, so there is
    // no string-built SQL to get wrong and no parameter-count ceiling to trip
    // over if MAX_DROP_QTY is ever raised.
    //
    // quantity is named explicitly (not left to the column default): creature
    // drops stay one-per-unit this slice, and being explicit stops a future
    // edit from silently inheriting whatever the default happens to be.
    //
    // SOMET-481: rarity/item_level/affixes ride the SAME unnest as three more
    // arrays. Item level is the DEAD CREATURE's level (design doc 6.2), so a
    // level-150 kill rolls off the top of the weight table and a level-1 kill
    // off the bottom. Read from `dead` here rather than passed in: the level is
    // already on the row commitCreatureDeath's DELETE ... RETURNING produced,
    // and re-deriving it anywhere else would be a second answer to one
    // question. Clamped to world_items_item_level_check's 1..150 window so a
    // catalog row with an out-of-band level cannot make a whole kill's INSERT
    // throw and cost the player their drops.
    const itemLevel = Math.min(150, Math.max(1, Math.round(Number(dead.level)) || 1));
    const rarities = [];
    const itemLevels = [];
    const affixJson = [];
    for (const typeId of droppedItemTypeIds) {
      // No anchors at all -> white, and NO rng consumed: an entry without a
      // weight table must produce byte-identical drops to the pre-T13 code.
      const rarity = rarityAnchors
        ? rollRarity(itemLevel, rarityAnchors, rng, legacyMagicFind(legacy))
        : 'white';
      const itemType = entry.world && entry.world.weapons
        ? entry.world.weapons.get(typeId) : null;
      const rolled = rollItemInstance({ itemType, itemLevel, rarity, affixPool }, rng);
      rarities.push(rolled.rarity);
      itemLevels.push(rolled.itemLevel);
      // Only affixTypeId/value are persisted: `key` and `effect` are catalog
      // facts claimItem re-joins from affix_types, and snapshotting them here
      // would let a ground item carry a stale copy of an affix an admin edited.
      affixJson.push(JSON.stringify(
        rolled.affixes.map((a) => ({ affixTypeId: a.affixTypeId, value: a.value })),
      ));
    }
    const ins = await pool.query(
      `INSERT INTO world_items (world_id, item_type_id, x, y, expires_at, quantity,
                                rarity, item_level, affixes)
       SELECT $1, t.item_type_id, $2, $3, now() + ($4::int * interval '1 millisecond'), 1,
              t.rarity, t.item_level, t.affixes
         FROM unnest($5::int[], $6::text[], $7::int[], $8::jsonb[])
                AS t(item_type_id, rarity, item_level, affixes)
       RETURNING id, item_type_id, x, y, expires_at, quantity, rarity, item_level, affixes`,
      [entry.worldId, dropX, dropY, ttlMs, droppedItemTypeIds, rarities, itemLevels, affixJson],
    );
    // Straight into the sim so it appears in the next AOI broadcast rather than
    // waiting for a chunk reload.
    addGround(ins.rows);
  }

  // Gold: one coin-pile ground item carrying the whole amount, when this
  // creature type has a gold range and the currency type exists.
  //
  // TYPE range wins when it is set; the RUNG range (entry.behaviorGold, the
  // behaviour's own gold_min/gold_max -- SOMET-253 Task 7) is the fallback.
  // Both `.get()` results default to a real {min:0,max:0} object (never
  // undefined) so the choice below can check `.max > 0` on the NUMBER
  // unconditionally -- `typeRange ? typeRange : rungRange` would always be
  // truthy (the object exists even when its range is empty) and never fall
  // through to the rung, silently disabling the fallback P4 depends on for
  // creatures with no gold range of their own.
  const typeRange = (entry.creatureGold && entry.creatureGold.get(dead.type)) || { min: 0, max: 0 };
  const rungRange = (entry.behaviorGold && entry.behaviorGold.get(dead.type)) || { min: 0, max: 0 };
  const goldAmt = legacyGoldAmount(rollGold(typeRange.max > 0 ? typeRange : rungRange, rng), legacy);
  if (goldAmt > 0 && entry.goldItemTypeId != null) {
    const gi = await pool.query(
      `INSERT INTO world_items (world_id, item_type_id, x, y, expires_at, quantity)
       VALUES ($1, $2, $3, $4, now() + ($5::int * interval '1 millisecond'), $6)
       RETURNING id, item_type_id, x, y, expires_at, quantity`,
      [entry.worldId, entry.goldItemTypeId, dropX, dropY, ttlMs, goldAmt],
    );
    addGround(gi.rows);
  }
}

// Put a bare list of item TYPE ids on the ground at (x, y). The one thing
// spawnDrops cannot do: it rolls a dead creature's drop table, whereas this
// takes ids the caller already decided on -- today, chest loot that would not
// fit in the opener's inventory (SOMET-464). Same INSERT shape and the same
// straight-into-the-sim add as spawnDrops, so the items appear in the next AOI
// broadcast rather than waiting for a chunk reload.
async function spawnGroundItemTypes(pool, entry, itemTypeIds, x, y, { ttlMs = 180000 } = {}) {
  const ids = (itemTypeIds || []).filter((id) => Number.isInteger(Number(id)));
  if (ids.length === 0) return [];
  const ins = await pool.query(
    `INSERT INTO world_items (world_id, item_type_id, x, y, expires_at, quantity)
     SELECT $1, t.item_type_id, $2, $3, now() + ($4::int * interval '1 millisecond'), 1
       FROM unnest($5::int[]) AS t(item_type_id)
     RETURNING id, item_type_id, x, y, expires_at, quantity`,
    [entry.worldId, x, y, ttlMs, ids.map(Number)],
  );
  entry.world.groundItems.add(ins.rows);
  return ins.rows;
}

// The single claim path, shared by the keypress and auto-loot. One
// statement does the DELETE ... RETURNING and the player_items INSERT
// together via a CTE, so Postgres commits or rolls back both as a unit —
// there is no window where the world row is gone but the player_items row
// doesn't exist yet (or vice versa). rowCount === 1 means THIS call both
// deleted the world_items row AND granted it; rowCount 0 means it lost the
// race (another claim, or the expiry sweep, already removed the row) and
// nothing was granted. Correct without any in-memory lock — `claiming` only
// avoids wasted queries.
//
// NOTE: the query is not wrapped in a try/catch, so a DB-level failure (e.g.
// a dropped connection) rejects out of this function. server.js's `pickup`
// handler catches it; any future auto-loot caller must too.
// SOMET-96: how long a ground item is left alone after a claim threw. Auto-loot
// re-attempts every tick (20Hz) for as long as the item is in range and still
// in the sim, so a DB outage turned a bounded N-query batch into ~20N queries
// AND ~20N log lines per second, per looting player -- load amplified onto a
// database that is by definition already struggling. One second is long enough
// to stop the storm and short enough that a blip costs the player nothing they
// would notice.
const CLAIM_BACKOFF_MS = 1000;
// The wild-gear pool (see the comment where it is used): every piece of gear within WILD_GEAR_BAND
// required levels of the best bracket that is <= the cap ($1). Exported so a test can run it over the
// real catalog and prove every item can drop somewhere.
const WILD_GEAR_POOL_SQL = `WITH eligible AS (
          SELECT id, req_level FROM item_types
          WHERE category IN ('weapon', 'armor')
            AND tier IS NOT NULL
            AND req_level <= $1
            AND name NOT LIKE 'resp-%'
            AND name NOT LIKE 'noop-%'
            AND name NOT LIKE 'req-%'
            AND name NOT LIKE 'ok-%'
            AND name NOT LIKE 'dep-%'
            AND name NOT LIKE 'free-%'
            AND name NOT LIKE 'over-%'
            AND name NOT LIKE 'atcap-%'
            AND name NOT LIKE 'circ-%'
            AND name NOT LIKE 's496_%'
            AND name NOT LIKE 's484-%'
            AND name NOT LIKE 's498-%'
            AND name NOT LIKE 's500-%'
            AND name NOT LIKE 'test-%'
            AND name NOT LIKE '%-test-%'
            AND name NOT LIKE 'probe-%'
            AND name NOT LIKE 'zz-%'
        )
        SELECT id FROM eligible
         WHERE req_level >= (SELECT COALESCE(MAX(req_level), 1) FROM eligible) - $2
         ORDER BY req_level DESC, id`;
// A creature drops gear up to its own level; from 130 up the cap is the top bracket (the strongest
// creature is level 140, and the level-150 gear would otherwise never drop).
function wildGearCapFor(creatureLevel) {
  const l = Math.min(150, Math.max(1, Math.round(Number(creatureLevel)) || 1));
  return l >= 130 ? 150 : l;
}

// How many required levels below the best eligible bracket wild gear may still drop from.
const WILD_GEAR_BAND = 30;
// How many player-dropped ground item ids a world remembers unless the entry says otherwise (see dropItem).
const PLAYER_DROPS_MAX = 5000;

// `now` is injectable so the backoff is testable without timers or sleeping.
async function claimItem(pool, entry, userId, characterId, groundItemId, { now = Date.now } = {}) {
  // Capacity is checked BEFORE the claim statement below, which DELETEs the
  // world_items row in the same breath as it grants: a post-hoc check would
  // have to put the item back on the ground. The item simply stays where it
  // is, and the CALLER decides what the player sees -- a toast for a
  // deliberate pickup, silence for the 20Hz auto-loot sweep.
  // Party loot: an item reserved for another member is not ours to take yet.
  // Silent null, like a lost race -- auto-loot retries every tick and must not spam.
  const gi = entry.world.groundItems;
  if (gi && gi.canClaim && !gi.canClaim(groundItemId, userId, now())) return null;
  const holder = entry.world.getPlayer(userId);
  // Slots already promised to claims that are still awaiting the database count as taken.
  // The auto-loot sweep starts one claim per ground item in the same tick, before any of them
  // has pushed into holder.inv.items, so counting only what is already in the inventory let
  // every one of them pass with a single free slot and the player took the whole pile.
  const inFlight = (holder && holder._claimsInFlight) || 0;
  if (holder && holder.inv && freeSlots(holder.inv, entry.world.weapons) - inFlight <= 0) {
    return { full: true };
  }
  // Lazily created so every existing hand-built `entry` fixture keeps working
  // -- there are many, in tests and in server.js's own world entries.
  if (!entry.claimRetryAt) entry.claimRetryAt = new Map();
  const retryAt = entry.claimRetryAt.get(groundItemId);
  if (retryAt != null) {
    if (now() < retryAt) return null;
    // Cooldown served: drop both marks and let this attempt through.
    entry.claimRetryAt.delete(groundItemId);
    entry.claiming.delete(groundItemId);
  }
  if (entry.claiming.has(groundItemId)) return null;
  entry.claiming.add(groundItemId);
  // Reserve the slot NOW, synchronously, so the next claim in this tick sees it as taken.
  // Released in the finally below on every way out (granted, lost race, thrown): on a grant the
  // item is already in holder.inv.items by then, so the two never double count.
  if (holder) holder._claimsInFlight = inFlight + 1;
  try {
    // SOMET-480: one statement still, and it now rebuilds the whole instance
    // -- the world row's deletion, the new player_items row AND its affix rows
    // commit or roll back together. A separate affix INSERT would reopen the
    // window claimItem's original CTE was written to close, in a nastier form:
    // an item granted with its rarity but silently stripped of its affixes.
    //
    // `aff` reads d.affixes with ORDINALITY and writes (ord - 1) into idx, so
    // the affix order dropItem snapshotted is the order that comes back. Its
    // RETURNING is then re-read by the outer projection (joined to affix_types
    // for `key` and `effect`) so the caller can hydrate the in-memory item
    // WITHOUT a second query -- see the push below for why a bare push would
    // make a just-picked-up affixed item inert until the next reconnect.
    //
    // `value` survives jsonb intact because both the column and the cast are
    // double precision: Postgres renders a float8 into jsonb with its
    // shortest round-tripping representation, so the number that went onto the
    // ground is the number that comes back. A `real` column would not have
    // that property (see the migration's note on the column type).
    //
    // SOMET-501: `aff` JOINs affix_types instead of casting the snapshot's id
    // straight into the FK column, so an affixTypeId whose catalog row is GONE
    // is dropped from the INSERT rather than raising 23503 and failing the
    // whole pickup. The snapshot carries a bare id with no foreign key, and
    // two windows can leave one dangling even with the widened admin DELETE
    // guard (index.js) in place: a drop landing between that guard's probe and
    // its DELETE, and each world's affix pool being a 60-second cache
    // (server.js refreshLootTuning), which can roll an affix the admin
    // legitimately deleted a moment earlier. Before this, either window cost
    // the player the ITEM -- unpickable, at 20Hz, until the ground row expired.
    //
    // The player loses one modifier instead of the whole item, and it is NOT
    // silent: `orphaned_affix_type_ids` reports exactly which ids were dropped
    // and the console.error below shouts about it. A tolerance nobody can see
    // is how SOMET-481 shipped a dead feature; this one leaves a trail naming
    // the ground row, the granted instance and the missing catalog ids.
    //
    // `idx` deliberately keeps the SNAPSHOT's ordinal (ord - 1) rather than
    // being renumbered, so a surviving affix comes back at the index it went
    // down with. Gaps are fine: nothing reads idx as dense, and renumbering
    // would make the two carry paths disagree about what idx means.
    const r = await pool.query(
      `WITH d AS (DELETE FROM world_items WHERE id = $1
                  RETURNING item_type_id, quantity, rarity, item_level, affixes, soulbound, enchant_level),
            ins AS (INSERT INTO player_items
                      (character_id, item_type_id, quantity, rarity, item_level, soulbound, enchant_level)
                    SELECT $2, item_type_id, quantity, rarity, item_level, soulbound, enchant_level FROM d
                    RETURNING id, item_type_id, quantity, rarity, item_level, soulbound, enchant_level),
            -- A magic stone is inert without its stone_instances row (socketStone and the
            -- inventory hydration both join to it). Until now only the starting loadout and the
            -- conversion migration wrote one, so a stone picked up off the ground could never be
            -- socketed ("stone not found"). Written in the same statement as the pickup.
            stn AS (INSERT INTO stone_instances (player_item_id)
                    SELECT ins.id FROM ins JOIN item_types it ON it.id = ins.item_type_id
                     WHERE it.category = 'stone'
                    ON CONFLICT DO NOTHING
                    RETURNING player_item_id),
            aff AS (INSERT INTO player_item_affixes (player_item_id, idx, affix_type_id, value)
                    SELECT ins.id, (a.ord - 1)::smallint,
                           live.id, (a.elem->>'value')::double precision
                      FROM ins, d, LATERAL jsonb_array_elements(d.affixes)
                                     WITH ORDINALITY AS a(elem, ord)
                                   JOIN affix_types live
                                     ON live.id = (a.elem->>'affixTypeId')::int
                    RETURNING idx, affix_type_id, value)
       SELECT ins.id, ins.item_type_id, ins.quantity, ins.rarity, ins.item_level, ins.soulbound, ins.enchant_level,
              COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                 'affixTypeId', aff.affix_type_id, 'key', at.key,
                                 'label', at.label,
                                 'value', aff.value, 'effect', at.effect) ORDER BY aff.idx)
                          FROM aff JOIN affix_types at ON at.id = aff.affix_type_id),
                       '[]'::jsonb) AS affixes,
              (SELECT jsonb_agg((a.elem->>'affixTypeId')::int)
                 FROM d, LATERAL jsonb_array_elements(d.affixes) AS a(elem)
                WHERE NOT EXISTS (SELECT 1 FROM affix_types live
                                   WHERE live.id = (a.elem->>'affixTypeId')::int))
                AS orphaned_affix_type_ids
         FROM ins`,
      [groundItemId, characterId],
    );
    if (r.rowCount !== 1) {
      entry.world.groundItems.remove(groundItemId); // stale row, evict
      // Released explicitly. This used to ride a `finally`, which the backoff
      // replaced -- a success or a lost race must still clear the mark, and
      // only a THROWN failure keeps it (with a deadline). Without this the id
      // would stay marked for the life of the world entry.
      entry.claiming.delete(groundItemId);
      return null;
    }
    const {
      id: instanceId, item_type_id: typeId, quantity,
      rarity, item_level: itemLevel, soulbound, affixes, enchant_level: enchantLevel,
      orphaned_affix_type_ids: orphaned,
    } = r.rows[0];
    // SOMET-501: the loud half of the tolerance above. Reaching this line means
    // a ground snapshot named an affix_types row that no longer exists, which
    // the widened admin DELETE guard is supposed to make impossible -- so it is
    // an operational signal, not a normal outcome, and it names everything
    // needed to reconstruct what happened. NULL (not an empty array) is the
    // ordinary case: jsonb_agg over no rows returns NULL, so this costs one
    // null check per pickup.
    if (Array.isArray(orphaned) && orphaned.length > 0) {
      console.error(
        `SOMET-501: ground item ${groundItemId} carried affix type(s) ${orphaned.join(', ')} `
        + `that are no longer in affix_types; granted player_items ${instanceId} WITHOUT them. `
        + 'The item was saved, one modifier was lost -- an affix was deleted while it was on the '
        + "ground (a lost guard race, or a world's 60s cached affix pool rolling a dead entry).",
      );
    }
    // `quantity` is ALWAYS present and always a number. world_items.quantity is
    // NOT NULL DEFAULT 1, so the `?? 1` is a floor for callers with partial
    // rows (tests), not a real production branch. Deliberately NOT conditional:
    // omitting the key when the row lacks one would let a future RETURNING that
    // stopped selecting quantity silently produce stack-less items instead of
    // failing — the same "loads as undefined" class of bug the catalog SELECT
    // guard exists to prevent.
    const qty = Number(quantity ?? 1);
    entry.world.groundItems.remove(groundItemId);
    const p = entry.world.getPlayer(userId);
    // SOMET-480: the in-memory copy carries the rolled identity too, INCLUDING
    // the affix list with its `effect` payloads. The statement above returns it
    // from the very INSERT that wrote the rows, so this costs no extra query.
    //
    // Populating it here is not cosmetic. equipRequirements#gearStatGrants
    // reads THIS object, not the database, so an entry pushed without its
    // affixes would make a just-picked-up item grant nothing until the next
    // loadInventory (a reconnect) -- a feature that is live in the schema and
    // inert in play, which is exactly the failure D1, D2 and C2 each shipped.
    // Defaults are supplied for callers with partial rows (the scripted pools
    // in authorityLoot.test.js), never as a production branch.
    const granted = {
      id: instanceId,
      typeId,
      quantity: qty,
      rarity: rarity || 'white',
      itemLevel: Number(itemLevel ?? 1),
      // A weapon keeps its +N across the ground: dropItem wrote it onto the row.
      enchantLevel: Number(enchantLevel ?? 0),
      soulbound: soulbound === true,
      affixes: Array.isArray(affixes) ? affixes : [],
    };
    // Only into the bag of the character the row was granted to: the session may have been replaced by
    // another character of the account while the claim was in flight.
    if (p && p.inv && (p.characterId == null || characterId == null || Number(p.characterId) === Number(characterId))) {
      p.inv.items.push({ ...granted });
    }
    entry.claiming.delete(groundItemId);
    // The whole instance goes back, not just id/typeId/quantity: the caller sends it to the
    // client as `picked`, and a bare triple made the client show every pickup as a plain
    // white item with no affixes until the next join re-sent the real inventory.
    return granted;
  } catch (err) {
    // Deliberately NOT released here. Leaving the id marked, with a deadline,
    // is the whole backoff: the guard above refuses every further attempt
    // until it expires, so one failure costs one query per second instead of
    // twenty. The error still propagates -- callers (server.js's pickup
    // handler, the auto-loot sweep) decide what the player sees.
    entry.claimRetryAt.set(groundItemId, now() + CLAIM_BACKOFF_MS);
    throw err;
  } finally {
    if (holder) holder._claimsInFlight = Math.max(0, (holder._claimsInFlight || 1) - 1);
  }
}

// Gold pickup: the currency path parallel to claimItem. One statement DELETEs
// the world_items row and credits users.gold, so there is no window where the
// row is gone but the wallet hasn't moved. rowCount === 1 means THIS call both
// removed the row and credited it; 0 means it lost the race (already claimed or
// swept) and nothing was credited. Returns the NEW balance so the caller can
// push a wallet update to the owner.
//
// SOMET-155: carries the SAME CLAIM_BACKOFF_MS discipline as claimItem, and
// shares its `entry.claimRetryAt` map (ground-item ids are unique across both
// paths — one id is either a coin pile or an item, never both). This used to be
// a bare try/finally that always released `claiming`, so the backoff SOMET-96
// added never applied to the currency path at all: a player standing on a coin
// pile with auto-loot on while the DB is unreachable re-issued claimGold on
// every 20Hz tick — ~20 failing queries and ~20 `auto-loot failed:` lines per
// second, per player, aimed at a database already in trouble. `now` is
// injectable for the same reason it is on claimItem: the backoff is testable
// without timers.
async function claimGold(pool, entry, userId, groundItemId, { now = Date.now } = {}) {
  // Lazily created, exactly as in claimItem — hand-built `entry` fixtures
  // (tests, and server.js's own world entries) predate the map.
  if (!entry.claimRetryAt) entry.claimRetryAt = new Map();
  const retryAt = entry.claimRetryAt.get(groundItemId);
  if (retryAt != null) {
    if (now() < retryAt) return null;
    // Cooldown served: drop both marks and let this attempt through.
    entry.claimRetryAt.delete(groundItemId);
    entry.claiming.delete(groundItemId);
  }
  if (entry.claiming.has(groundItemId)) return null;
  entry.claiming.add(groundItemId);
  try {
    const r = await pool.query(
      `WITH d AS (DELETE FROM world_items WHERE id = $1 RETURNING quantity)
       UPDATE users SET gold = gold + (SELECT quantity FROM d)
       WHERE id = $2 AND EXISTS (SELECT 1 FROM d)
       RETURNING gold`,
      [groundItemId, userId],
    );
    entry.world.groundItems.remove(groundItemId);
    // Released explicitly, mirroring claimItem: the `finally` this replaced
    // released the mark on EVERY exit including a thrown one, which is what
    // defeated the backoff. A success or a lost race must still clear it; only
    // a thrown failure keeps it, with a deadline.
    entry.claiming.delete(groundItemId);
    if (r.rowCount !== 1) return null;
    const gold = Number(r.rows[0].gold) || 0;
    const p = entry.world.getPlayer(userId);
    if (p) p.gold = gold;
    return { gold };
  } catch (err) {
    // Deliberately NOT released here — leaving the id marked, with a deadline,
    // IS the backoff: the guard above refuses every further attempt until it
    // expires, so one failure costs one query per second instead of twenty. The
    // error still propagates; callers decide what the player sees.
    entry.claimRetryAt.set(groundItemId, now() + CLAIM_BACKOFF_MS);
    throw err;
  }
}

// How long a just-dropped ground item is exempt from ITS OWN DROPPER's
// auto-loot scan. dropItem spawns the item at the player's exact centre, so
// without this the tick's `within(pcx, pcy, PICKUP_RADIUS)` scan finds it at
// distance 0 and re-claims it inside one tick (<=50ms): the client sees
// `dropped` immediately followed by `picked` with a DIFFERENT instance id,
// the item never actually leaves the inventory, and the client's held id
// goes stale. Deliberately PER PLAYER, not global: another player standing
// on the spot with auto-loot on may still claim it instantly — the item is
// genuinely free-for-all, this only stops the dropper's own scan.
const DROP_GRACE_MS = 3000;

// True if `groundItemId` is still inside `p`'s drop-grace window as of `now`.
// Only the auto-loot tick scan should call this — a manual pickup keypress
// must always be honored regardless of grace, so `claimItem` (the shared
// claim path for both) never consults `dropGrace` itself; the caller decides
// whether grace applies before invoking it.
//
// Opportunistically prunes the entry it looks up, but that alone does not
// bound the map: an item dropped with auto-loot off, or one the player walks
// away from before its grace expires, is never looked up again and would sit
// in `dropGrace` for the rest of the session. `dropItem` is what actually
// bounds the map, by sweeping already-expired entries before every insert.
function dropGraceActive(p, groundItemId, now) {
  const exp = p.dropGrace.get(groundItemId);
  if (exp == null) return false;
  if (exp <= now) { p.dropGrace.delete(groundItemId); return false; }
  return true;
}

async function dropItem(pool, entry, userId, characterId, itemId, { ttlMs = 180000, now = Date.now(), graceMs = DROP_GRACE_MS } = {}) {
  const p = entry.world.getPlayer(userId);
  if (!p || !p.inv) return { ok: false, reason: 'no player' };

  // Guard: dropping an equipped instance would delete the row while a
  // player_equipment row still references it, leaving a dangling paper-doll
  // entry.
  if (Object.values(p.inv.equipment).includes(itemId)) {
    return { ok: false, reason: 'unequip it first' };
  }

  // Guard (Critical #1, SOMET-245 final review): stone_instances.player_item_id
  // is ON DELETE CASCADE, and nothing on any acquisition path (claimItem,
  // buyStock) ever recreates a stone_instances row -- the conversion
  // migration (Task 2) is the only writer in the whole branch. Dropping a
  // stone (socketed or loose in the backpack) would therefore permanently
  // destroy its stone_instances row -- xp/level gone, and a re-acquired copy
  // of the same physical item can never be socketed again (socketStone joins
  // player_items to stone_instances and would report 'stone not found'
  // forever). A stone must leave a socket via unsocketStone, which correctly
  // deletes-or-preserves its row; refuse the drop instead of silently
  // destroying state a normal pickup can never restore. Mirrors the
  // 'unequip it first' guard shape immediately above.
  //
  // Joined against player_items on character_id, the same ownership
  // predicate the DELETE below uses -- NOT a bare stone_instances lookup by
  // itemId alone. Without the join, a caller could pass an itemId they do
  // not own at all and learn whether it happens to be a stone (a distinct
  // 'unsocket it first' vs. the generic 'you do not own that item' the
  // ownership check further down would otherwise give) -- a small
  // information leak about another player's inventory. Scoped, an unowned
  // id (stone or not) always falls through to that same generic rejection.
  const stoneCheck = await pool.query(
    `SELECT 1 FROM stone_instances si
       JOIN player_items pi ON pi.id = si.player_item_id
      WHERE si.player_item_id = $1 AND pi.character_id = $2`,
    [itemId, characterId],
  );
  if (stoneCheck.rowCount > 0) {
    return { ok: false, reason: 'unsocket it first' };
  }

  // SOMET-277 / SOMET-480: soulbound instances USED to be refused here. The
  // refusal existed for exactly one reason, stated verbatim in the original
  // comment: "world_items carries no soulbound column ... claimItem then
  // INSERTs a BRAND NEW player_items row which takes the column default
  // (false), so drop-then-pick-it-back-up would launder a bound item in two
  // keystrokes". T12's migration (1714440507000) adds that column. The flag
  // now RIDES the drop and is restored on the claim, so the item stays bound
  // through the round trip and the drop no longer has to be refused.
  //
  // That is strictly better than the refusal, not merely equivalent: starting
  // gear becomes droppable again (a player who outgrows their granted vest can
  // put it down) without becoming sellable. The sell refusal in trade.js is
  // untouched and is still the whole of what `soulbound` means.
  //
  // Consumption was never blocked and still isn't: ammo.js decrements/deletes
  // player_items rows when a Ranger fires their granted arrows. soulbound
  // restricts MONETIZATION, not use.
  //
  // `a soulbound instance is now DROPPABLE and comes back still bound` in
  // affixes_db.test.js is the replacement for the old refusal's test -- it
  // pins the property that refusal was protecting, through the real
  // dropItem -> claimItem path, rather than pinning the refusal itself.
  //
  // The stone refusal above is NOT relaxed the same way: stone_instances
  // carries xp and level that world_items has no column for, and
  // unsocketStone remains the only sanctioned way to part a stone from its
  // host.

  const cx = p.x + p.width / 2, cy = p.y + p.height / 2;
  // One statement does the DELETE ... RETURNING and the world_items INSERT
  // together via a CTE (mirrors claimItem), so Postgres commits or rolls
  // back both as a unit. Previously this was two independent pool.query
  // calls (two connections, two implicit transactions): a failure between
  // them — a dropped connection, a pool timeout, or world_items.world_id's
  // FK rejecting because an admin deleted the world out from under a live
  // session — committed the DELETE and never ran the INSERT, destroying the
  // item (F-016 / SOMET-196). The character_id predicate IS the ownership check —
  // a forged itemId naming someone else's item deletes (and therefore
  // inserts) nothing.
  // `eject` mirrors services/stoneEject.js's ejectSocketedStone, inlined as
  // its own writable CTE rather than a separate call: dropItem has no
  // checked-out transaction client (the delete+insert pair is already one
  // atomic pool.query statement, per the F-016 comment above), so a second,
  // separate ejectSocketedStone(pool, itemId) call would be a second
  // implicit transaction -- a crash between the two would reopen exactly the
  // dangling-socket window this exists to close. `FROM d` (not `WHERE EXISTS
  // (SELECT ... FROM d)`) deliberately avoids the "select ... from d" text
  // shape the test below pins for the INSERT's own projection -- and ties
  // the UPDATE to d the same way: 0 rows in d (forged/unowned itemId) means
  // the join has no partner, so 0 rows update; the deleted host's real id in
  // d makes it match plain equality on socketed_into_id. Postgres executes
  // every writable CTE in a WITH clause for its side effects even when, as
  // here, nothing downstream reads its output (verified directly against
  // Postgres, including this exact WITH-DELETE-then-INSERT shape, before
  // relying on it).
  //
  // SOMET-480: the statement now also carries the instance's ROLLED IDENTITY
  // -- rarity, item_level, its affixes and soulbound -- onto the ground row.
  // Without that, dropItem's DELETE + claimItem's fresh INSERT silently
  // converts a rolled foxy item into a plain white one, because the only
  // thing world_items used to carry was item_type_id.
  //
  // `snap` reads player_item_affixes for the row `d` is deleting. Every CTE in
  // one statement sees the SAME snapshot taken at statement start, so the
  // ON DELETE CASCADE that removes those affix rows does not race this read --
  // the rows are still visible to `snap` even though `d` has removed their
  // parent. That is a load-bearing Postgres guarantee, not an accident of
  // ordering, and affixes_db.test.js's round-trip test is what pins it.
  //
  // ORDER BY pia.idx inside the aggregate, not merely a stable-looking scan:
  // the affix ORDER is what claimItem reconstructs idx from, so an unordered
  // aggregate would reshuffle a player's affix indices on every drop.
  // player_dropped = true is the same marker as entry.playerDrops below, kept on the row so it
  // survives a restart (server.js rememberPlayerDrops).
  const r = await pool.query(
    `WITH d AS (DELETE FROM player_items WHERE id = $1 AND character_id = $2
                RETURNING id, item_type_id, quantity, rarity, item_level, soulbound, enchant_level),
          snap AS (SELECT d.id,
                          COALESCE(jsonb_agg(
                            jsonb_build_object('affixTypeId', pia.affix_type_id, 'value', pia.value)
                            ORDER BY pia.idx
                          ) FILTER (WHERE pia.player_item_id IS NOT NULL), '[]'::jsonb) AS affixes
                     FROM d LEFT JOIN player_item_affixes pia ON pia.player_item_id = d.id
                    GROUP BY d.id),
          eject AS (UPDATE stone_instances SET socketed_into_id = NULL FROM d WHERE stone_instances.socketed_into_id = $1)
     INSERT INTO world_items (world_id, item_type_id, x, y, expires_at, quantity,
                              rarity, item_level, affixes, soulbound, enchant_level, player_dropped)
     SELECT $3, d.item_type_id, $4, $5, now() + ($6::int * interval '1 millisecond'), d.quantity,
            d.rarity, d.item_level, snap.affixes, d.soulbound, d.enchant_level,
            true
       FROM d JOIN snap ON snap.id = d.id
     RETURNING id, item_type_id, x, y, expires_at, quantity, rarity, item_level, affixes, soulbound, enchant_level`,
    [itemId, characterId, entry.worldId, cx, cy, ttlMs],
  );
  if (r.rowCount !== 1) return { ok: false, reason: 'you do not own that item' };

  entry.world.groundItems.add(r.rows);
  // Bound p.dropGrace: entries only get pruned opportunistically when looked
  // up by dropGraceActive (i.e. while the item is still in pickup range), so
  // an item dropped with auto-loot off, or one the player walks away from,
  // would otherwise linger for the rest of the session. Sweep expired
  // entries here, on every drop, so the map tracks at most a few seconds'
  // worth of recent drops regardless of how auto-loot is used.
  for (const [id, exp] of p.dropGrace) {
    if (exp <= now) p.dropGrace.delete(id);
  }
  p.dropGrace.set(r.rows[0].id, now + graceMs);
  // Remembered on the world (bounded): picking up anything a player dropped must not count as "collecting
  // an item" for a quest, whether the same player takes it back or somebody else does.
  if (!entry.playerDrops) entry.playerDrops = new Set();
  entry.playerDrops.add(r.rows[0].id);
  if (entry.playerDrops.size > (entry.playerDropsMax || PLAYER_DROPS_MAX)) {
    entry.playerDrops.delete(entry.playerDrops.values().next().value);
  }
  p.inv.items = p.inv.items.filter((it) => it.id !== itemId);
  return { ok: true, item: r.rows[0] };
}

module.exports = {
  WILD_GEAR_POOL_SQL, WILD_GEAR_BAND, wildGearCapFor, dungeonBossXp, BOSS_XP_KILLS, xpBoonOf,
  rollDrops, rollGold, withXpBoon, commitCreatureDeath, commitRowlessKill, commitBossXp, shareBossXp, spawnDrops, spawnGroundItemTypes, claimItem, claimGold, dropItem, dropGraceActive, DROP_GRACE_MS,
};
