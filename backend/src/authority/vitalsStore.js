'use strict';
// The durable half of server.js's "reconnecting is not a heal" memory: one row per character
// with the pools it left with, so a server restart inside the window does not refill them.
// A null pool means "was full". Rows are consumed by the next join.

async function saveVitals(pool, characterId, v) {
  const nothing = !v.dead && v.hp === undefined && v.mana === undefined && v.stamina === undefined;
  if (nothing) return deleteVitals(pool, characterId);
  await pool.query(
    `INSERT INTO character_vitals (character_id, hp, hp_fraction, mana, stamina, dead, saved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (character_id) DO UPDATE SET hp = EXCLUDED.hp, hp_fraction = EXCLUDED.hp_fraction,
       mana = EXCLUDED.mana, stamina = EXCLUDED.stamina, dead = EXCLUDED.dead, saved_at = EXCLUDED.saved_at`,
    [characterId, v.hp ?? null, v.hpFraction ?? null, v.mana ?? null, v.stamina ?? null, v.dead === true, new Date(v.at)],
  );
}

// The stored entry in server.js's own shape ({ at, hp?, hpFraction?, mana?, stamina?, dead? }), or null.
async function loadVitals(pool, characterId) {
  const r = await pool.query(
    'SELECT hp, hp_fraction, mana, stamina, dead, saved_at FROM character_vitals WHERE character_id = $1',
    [characterId],
  );
  const row = r && r.rows && r.rows[0];
  const at = row && row.saved_at ? new Date(row.saved_at).getTime() : NaN;
  if (!Number.isFinite(at)) return null;
  const v = { at };
  if (row.dead === true) v.dead = true;
  if (row.hp != null) v.hp = Number(row.hp);
  if (row.hp_fraction != null) v.hpFraction = Number(row.hp_fraction);
  if (row.mana != null) v.mana = Number(row.mana);
  if (row.stamina != null) v.stamina = Number(row.stamina);
  return v;
}

async function deleteVitals(pool, characterId) {
  await pool.query('DELETE FROM character_vitals WHERE character_id = $1', [characterId]);
}

module.exports = { saveVitals, loadVitals, deleteVitals };
