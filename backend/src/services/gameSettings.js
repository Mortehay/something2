// Admin-tunable game constants. One jsonb row per key.
//
// DEFAULTS is BOTH the fallback and the write whitelist. An unknown key is an
// error, never a silent insert: a typo'd key that inserts successfully is a
// setting nothing reads, and it would sit in the admin table looking correct
// forever.
//
// THE XP CURVE IS DELIBERATELY NOT HERE (design doc section 3.5). Changing it
// re-levels every character in the database on the next read; that must be a
// code change with a migration attached, not a number in a form.

const DEFAULTS = Object.freeze({
  passive_points_per_level: 1,
  ground_item_ttl_seconds: 180,
  respec_base_gold: 50,
  // Several buffs at once: the main one draws at this opacity, every other at the second.
  buff_visual_main_opacity: 0.85,
  buff_visual_other_opacity: 0.45,
  // Amber Stance: the hard cap from arrival, and how long the seal lasts once
  // the client reports ready (0 = ready ends it at once).
  amber_max_seconds: 30,
  amber_after_ready_seconds: 10,
  // Images tab: prepare a web copy of new/regenerated art automatically.
  image_auto_shrink: true,
  // Forge Assets: the concept (rendering style) sent with every request.
  forge_concept: 'gothic-horror-in-colour',
  // What a concept sounds like, by concept id. Forge Assets' concepts describe pictures only.
  forge_sound_styles: {
    'gothic-horror-in-colour': {
      voices: 'dark gothic horror creature, guttural unearthly voice, eerie and menacing',
      effects: 'dark gothic horror mood, heavy and ominous',
      music: 'dark gothic fantasy mood, haunting undertone',
    },
  },
  rarity_weights: [
    { item_level: 1, white: 90, blue: 9, yellow: 1, foxy: 0 },
    { item_level: 50, white: 70, blue: 21, yellow: 8, foxy: 1 },
    { item_level: 150, white: 45, blue: 30, yellow: 20, foxy: 5 },
  ],
});

const SOUND_STYLE_TEXTS = ['voices', 'effects', 'music'];
const MAX_SOUND_STYLE = 200;
const CONCEPT_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isConceptId = (v) => typeof v === 'string' && v.length <= 64 && CONCEPT_ID.test(v);
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

const RARITIES = ['white', 'blue', 'yellow', 'foxy'];

function bad(message) {
  const err = new Error(message);
  err.status = 400; // the route turns this into a 400 instead of a 500
  return err;
}

function isKnownKey(key) {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(DEFAULTS, key);
}

function isCount(v, min) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min;
}

// Validation lives here rather than in the route so the store and the HTTP
// surface can never disagree about what a legal value is.
function assertValid(key, value) {
  if (key === 'passive_points_per_level' && !isCount(value, 0)) {
    throw bad('passive_points_per_level must be an integer >= 0');
  }
  if (key === 'ground_item_ttl_seconds' && !isCount(value, 1)) {
    throw bad('ground_item_ttl_seconds must be an integer >= 1');
  }
  if (key === 'respec_base_gold' && !isCount(value, 0)) {
    throw bad('respec_base_gold must be an integer >= 0');
  }
  if ((key === 'buff_visual_main_opacity' || key === 'buff_visual_other_opacity')
    && !(typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1)) {
    throw bad(`${key} must be a number between 0 and 1`);
  }
  if (key === 'amber_max_seconds' && !(isCount(value, 1) && value <= 300)) {
    throw bad('amber_max_seconds must be an integer between 1 and 300');
  }
  if (key === 'amber_after_ready_seconds' && !(isCount(value, 0) && value <= 300)) {
    throw bad('amber_after_ready_seconds must be an integer between 0 and 300');
  }
  if (key === 'image_auto_shrink' && typeof value !== 'boolean') {
    throw bad('image_auto_shrink must be true or false');
  }
  if (key === 'forge_concept' && !isConceptId(value)) {
    throw bad('forge_concept must be a concept id, like gothic-horror-in-colour');
  }
  if (key === 'forge_sound_styles') {
    const ok = isPlain(value) && Object.entries(value).every(([id, style]) => isConceptId(id) && isPlain(style)
      && Object.entries(style).every(([k, text]) => SOUND_STYLE_TEXTS.includes(k)
        && typeof text === 'string' && text.length <= MAX_SOUND_STYLE));
    if (!ok) throw bad(`A sound style has ${SOUND_STYLE_TEXTS.join(', ')}: texts of at most ${MAX_SOUND_STYLE} characters.`);
  }
  if (key === 'rarity_weights') {
    if (!Array.isArray(value) || value.length === 0) {
      throw bad('rarity_weights must be a non-empty array of anchor rows');
    }
    for (const row of value) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !isCount(row.item_level, 1)) {
        throw bad('rarity_weights rows need an integer item_level >= 1');
      }
      for (const r of RARITIES) {
        // A weight that does not sum to 100 is fine -- the roller normalises.
        // A negative one is not: it makes the distribution unrepresentable.
        if (typeof row[r] !== 'number' || !Number.isFinite(row[r]) || row[r] < 0) {
          throw bad(`rarity_weights rows need a finite, non-negative ${r} weight`);
        }
      }
    }
  }
}

// Every requested known key comes back, defaults filled in first and then
// overwritten by whatever rows exist. A caller therefore never has to handle
// "the row is missing", which is the state a fresh database and a deleted row
// share.
async function getSettings(pool, keys) {
  const wanted = (Array.isArray(keys) && keys.length ? keys : Object.keys(DEFAULTS)).filter(isKnownKey);
  const out = {};
  for (const k of wanted) out[k] = DEFAULTS[k];
  if (wanted.length === 0) return out;
  const r = await pool.query(
    'SELECT key, value FROM game_settings WHERE key = ANY($1::text[])',
    [wanted],
  );
  for (const row of r.rows) out[row.key] = row.value;
  return out;
}

async function getSetting(pool, key) {
  if (!isKnownKey(key)) throw bad(`unknown setting: ${key}`);
  const bundle = await getSettings(pool, [key]);
  return bundle[key];
}

async function setSetting(pool, key, value) {
  if (!isKnownKey(key)) throw bad(`unknown setting: ${key}`);
  assertValid(key, value);
  const r = await pool.query(
    `INSERT INTO game_settings (key, value, updated_at) VALUES ($1, $2::jsonb, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
     RETURNING key, value, updated_at`,
    [key, JSON.stringify(value)],
  );
  return r.rows[0];
}

module.exports = { DEFAULTS, getSetting, getSettings, setSetting, assertValid, isKnownKey };
