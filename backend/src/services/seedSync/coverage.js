// Classification of every base table in the schema, so a new admin table can
// never be silently forgotten by seed sync. Each table is in exactly one of:
//   - a registry group TableSpec (synced now),
//   - EXCLUDED (never synced; short, specific reason),
//   - SPEC_SYNCED (synced by an adapter group as files, not rows: the maps
//     group's .map.json specs, plan 4a),
//   - PENDING (admin content that a named future plan will sync; empty since
//     plan 4a, kept so the next unsynced table has a place to wait).
// A grouped table has one full TableSpec plus any number of slices (registry
// `slice`): the full spec omits every slice column, and every column it omits
// as ART sits in exactly one slice (sliceProblems).
const { GROUPS, tableSpecs } = require('./registry.js');

const EXCLUDED = {
  // machine-local job / history / queue state
  art_jobs: 'machine-local art job queue',
  forge_sprites: 'machine-local record of sprites being made with forge-assets',
  forge_jobs: 'machine-local record of work sent to forge-assets',
  art_generations: 'machine-local generation history',
  sprite_sets: 'machine-local sprite job queue; approved atlases travel in the sprite columns (art group)',
  sprite_concepts: 'machine-local kept concept images; box paths are valid only for the box that drew them',
  sprite_box_cancels: 'machine-local history of cancels sent to the GPU box',
  effect_sprite_jobs: 'machine-local effect job queue; approved sheets travel in the vfx_effects/aura_effects/buff_visuals/status_visuals sprite columns (art group)',
  audio_jobs: 'machine-local audio job queue',
  audio_misses: 'machine-local log of unbound audio lookups',
  image_operations: 'local audit log',
  // runtime / world state
  world_creatures: 'runtime: live creature instances',
  world_items: 'runtime: items lying in the world',
  world_players: 'runtime: player positions in worlds',
  creature_respawns: 'runtime: respawn timers',
  engine_mobs: 'runtime: engine (Go) mob state',
  engine_players: 'runtime: engine (Go) player state',
  world_boss_state: 'runtime: the single-row world boss spawn countdown; per-server schedule, not content',
  world_chunks: 'cache: regenerable from world seed',
  map_spec_state: 'seed sync per-PC map spec state',
  tunnel_sessions: 'runtime dev data: this PC\'s public tunnel history (Tunnels tab), kept 30 days',
  tunnel_session_players: 'runtime dev data: accounts seen through a tunnel session',
  tunnel_session_events: 'runtime dev data: tunnel drops and errors seen through a tunnel session',
  tunnel_helper_events_seen: 'runtime dev data: tunnel helper event ids the recorder already applied',
  // dead tables
  ai_providers: 'retired: replaced by forge-assets, kept until it is dropped',
  ai_provider_templates: 'retired: replaced by forge-assets, kept until it is dropped',
  maps: 'dead: discrete-map system of the paused Go engine (0 rows, no writer)',
  map_entities: 'dead: discrete-map system of the paused Go engine (0 rows, no writer)',
  // player / account data
  users: 'player accounts and credentials',
  invite_codes: 'account invite codes',
  invite_requests: 'account invite requests (requester emails); per-server, never seeded or exported',
  email_tokens: 'account email verification / password reset tokens; per-server secrets, never seeded or exported',
  characters: 'player characters',
  character_passives: 'player progression state',
  character_gems: 'player-owned skill gems (bought, or claimed once from the old browser list)',
  character_skill_levels: 'player-purchased skill levels',
  character_quests: 'player quest progress',
  character_quest_nodes: 'player quest step progress',
  character_boss_clears: 'player boss clear records',
  character_chest_opens: 'player chest open records',
  character_reputation: 'player village standing',
  character_counters: 'player achievement counters',
  character_achievements: 'player unlocked achievements',
  character_summons: 'player runtime summons',
  character_vitals: 'player runtime hp/mana/stamina carried over a reconnect',
  character_visited_worlds: 'player exploration state',
  character_waypoints: 'player unlocked waypoints',
  player_binds: 'player hotbar bindings',
  player_game_stats: 'player lifetime kills, deaths and play time (written by the authority)',
  player_equipment: 'player equipment',
  player_item_affixes: 'rolled affixes on player items',
  player_items: 'player inventory instances',
  player_progression: 'player level/xp state',
  account_items: 'player account stash',
  account_loot_filters: 'player loot filter rules, per account (5aa63e6d)',
  stone_instances: 'player-owned stone instances',
  // derived
  merchant_stock: 'derived: regenerated per village from item_types',
  // lookups referenced by name (code/spec-defined, not edited as content)
  elements: 'lookup referenced by name (nameRefs)',
  attack_origins: 'lookup referenced by name (nameRefs)',
  impact_behaviors: 'lookup referenced by name (nameRefs)',
  projectile_shapes: 'lookup referenced by name (nameRefs)',
  // infrastructure
  seed_export_runs: 'seed sync own run history',
  seed_row_hashes: 'seed sync own baselines',
  seed_asset_hashes: 'seed sync per-PC asset hash cache',
  pgmigrations: 'node-pg-migrate ledger',
};

const PENDING = {};

const SPEC = 'synced as map spec files (maps group)';
const SPEC_SYNCED = {
  worlds: SPEC,
  map_links: SPEC,
  waypoints: SPEC,
  world_chests: SPEC,
  villages: SPEC,
};

// The art-group omit reason of the plan-2 specs; plan 3 slices own those columns.
const ART = 'art group (plan 3)';

const allSpecs = () => GROUPS.flatMap((g) => tableSpecs(g));

// Tables of the full (non-slice) specs: one entry per full spec, so a table
// two groups both own fully shows up twice (a problem).
function groupTables(specs = allSpecs()) {
  return specs.filter((s) => !s.slice).map((s) => s.table);
}

// Slice coverage, sorted problem strings: every sliced table has a full
// spec, no column is in two slices, every slice column is omitted by the full
// spec, and every column a full spec omits as ART is in a slice -- for EVERY
// full spec, so a table whose slice was never registered is caught too.
function sliceProblems(specs) {
  const out = [];
  const artOmitting = specs.filter((s) => !s.slice && Object.values(s.omit || {}).includes(ART)).map((s) => s.table);
  const tables = [...new Set([...specs.filter((s) => s.slice).map((s) => s.table), ...artOmitting])].sort();
  for (const t of tables) {
    const full = specs.find((s) => s.table === t && !s.slice);
    if (!full) { out.push(`slices of ${t} have no full spec`); continue; }
    const omit = full.omit || {};
    const n = new Map();
    for (const s of specs.filter((x) => x.table === t && x.slice)) {
      for (const c of s.columns) n.set(c, (n.get(c) || 0) + 1);
    }
    for (const [c, k] of n) {
      if (k > 1) out.push(`column ${t}.${c} is in ${k} slices`);
      if (!Object.prototype.hasOwnProperty.call(omit, c)) out.push(`column ${t}.${c} is in a slice but the full spec of ${t} exports it`);
    }
    for (const [c, why] of Object.entries(omit)) {
      if (why === ART && !n.has(c)) out.push(`column ${t}.${c} is omitted as art but in no slice`);
    }
  }
  return out.sort();
}

// Pure checker (injectable lists for tests). Returns problem strings; [] = ok.
// lists.specs (TableSpecs) drives both the grouped tables and the slice
// checks; lists.groupTables alone (no slices) is the plan-1/2 form.
function coverageProblems(dbTables, lists = {}) {
  const specs = lists.specs || (lists.groupTables ? [] : allSpecs());
  // A table with slices only is still classified (sliceProblems flags it).
  const full = groupTables(specs);
  const sliceOnly = [...new Set(specs.filter((s) => s.slice && !full.includes(s.table)).map((s) => s.table))];
  const grouped = lists.groupTables || [...full, ...sliceOnly];
  const excluded = lists.excluded || EXCLUDED;
  const pending = lists.pending || PENDING;
  // Injected lists (lists.excluded given) describe a whole schema of their
  // own: the real SPEC_SYNCED would name tables it does not have.
  const specSynced = lists.specSynced || (lists.excluded ? {} : SPEC_SYNCED);
  const where = new Map();
  const add = (t, w) => where.set(t, [...(where.get(t) || []), w]);
  grouped.forEach((t) => add(t, 'group'));
  Object.keys(excluded).forEach((t) => add(t, 'EXCLUDED'));
  Object.keys(specSynced).forEach((t) => add(t, 'SPEC_SYNCED'));
  Object.keys(pending).forEach((t) => add(t, 'PENDING'));
  const db = new Set(dbTables);
  const out = [];
  for (const t of [...db].sort()) {
    if (!where.has(t)) out.push(`unclassified table: ${t}`);
  }
  for (const [t, w] of [...where].sort()) {
    if (w.length > 1) out.push(`table ${t} is in several lists: ${w.join(', ')}`);
    if (!db.has(t)) out.push(`${w.join('/')} names a table that does not exist: ${t}`);
  }
  for (const [t, r] of Object.entries(excluded)) if (!r) out.push(`EXCLUDED ${t} has no reason`);
  for (const [t, r] of Object.entries(specSynced)) if (!r) out.push(`SPEC_SYNCED ${t} has no reason`);
  out.push(...sliceProblems(specs));
  return out;
}

module.exports = { EXCLUDED, PENDING, SPEC_SYNCED, groupTables, sliceProblems, coverageProblems };
