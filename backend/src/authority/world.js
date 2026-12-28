const { resolveMove } = require('./collision');
const { MAP_TILE_SIZE } = require('./coords');
const { villageContaining } = require('../services/mapService');
const { CreatureSim, CREATURE_SIZE, shoveCreature, effectiveMit, pierceMit, NO_BUFF } = require('./creatures');
const { shoveAwayFrom } = require('./knockback');
const { normalizeAim, inArc, hasLineOfSight, weaponStaminaCost, hitRadius } = require('./weapons');
const { resolveEffectName, momentForAttack, blockedImpact } = require('./vfx.js');
const { attackLift, bodyLift } = require('./attackOrigin.js');
const { ProjectileSim } = require('./projectiles');
const {
  weaponUse, weaponHit, creatureUse, creatureHurt, creatureSkillSfx, skillUse, skillAttackKind, attackKindOf,
  playerDeath, pushSfxEvent,
} = require('./sfxEvents.js');
const { applyDamageWithEffects, drainMana, playerKey } = require('./damage');
const triggers = require('./triggers');
const {
  tickEffects, effectMagnitude, applyElementEffect, applyHitStatuses,
  canAct, clearInterrupt, activeEffectKeys,
  applyCharm, charmerOf, applyEffect, applyStun, isStunned, MARKED,
  BURN, CHILL, SHOCK, SHOCK_MANA_DRAIN, BLEED, POISON, WEAKEN, SUNDER,
} = require('./effects');
const { activeWeaponType, mitigation, equip: equipItem, unequip: unequipItem, activeEquippedId } = require('./items');
const { unequipBlockers } = require('./equipRequirements.js');
const { loadProgression } = require('../services/progressionStore.js');
const { GroundItemSim } = require('./groundItems');
const { derivePlayerStats, DEFAULT_PROGRESSION } = require('../services/playerStats.js');
const {
  STAMINA_BASE, PROJECTILE_FAN_RAD,
  AURA_BASE_RADIUS, AURA_MAX_TARGETS, AURA_INTERVAL_S,
  MIN_MELEE_REACH, MIN_MELEE_ARC,
  WAVE_DURATION_S, WAVE_MAX_STACKS, WAVE_INTERVAL_S,
} = require('../services/progressionConstants.js');
const { lifeCostFor, skillLifeCostFor, canPayLife } = require('../services/lifeCost.js');
const { getSkillById, checkGemRequirements } = require('../../seeds/data/skills.js');
const skillLeveling = require('../services/skillLeveling.js');
const { levelOf: enchantLevelOf } = require('../services/enchant.js');
const skillBalance = require('./skillBalance.js');
const skillEffectsApply = require('./skillEffectsApply.js');
const { mayHit } = skillEffectsApply;
const skillSynergy = require('./skillSynergy.js');
const amber = require('./amber.js');

// Bounds concurrent creature-owned projectiles per world. A swarm-density
// world can hold 12-creature packs; twelve Ranged creatures on a 1.8s cooldown
// sustain roughly seven shots per second, and ProjectileSim.step is
// O(projectiles x creatures) per sub-step. Excess shots are DROPPED, not
// queued -- a queued shot arrives after its target has moved and reads worse
// than no shot at all.
const MAX_CREATURE_PROJECTILES = 120;

const PLAYER_W = 64;
const PLAYER_H = 64;
// A1. Movement is budgeted in SERVER time. The client reports a per-input `dt`
// and may send many inputs per tick; trusting either let a modified client move
// at many times PLAYER_SPEED and step clean over a one-tile wall (resolveMove only
// tests the destination face). Each player earns MOVE_CREDIT_RATE seconds of
// movement per second of tick, banks at most MOVE_CREDIT_CAP, and every moving
// input spends from it. The rate is slightly above 1 so a tick that fires a
// little late does not rubber-band an honest client; the cost is that a cheater
// can run at most that much faster than legal, not 100x.
const MOVE_CREDIT_RATE = 1.1;
const MOVE_CREDIT_CAP = 0.5;
// resolveMove assumes a sub-tile step. 0.05 s * 200 px/s = 10 px per call (times
// the tile speed multiplier), far inside one tile.
const MOVE_SUBSTEP = 0.05;
// Hard bound on queued inputs per player between ticks.
const MAX_PENDING_INPUTS = 256;
const PLAYER_SPEED = 200; // client: this.speed(100) * speedMultiplier(2)

// SPRINT (hold Shift). The server decides it, per input: the input frame carries a
// boolean `sprint`, and it counts only while the player could really run -- not
// stunned, not rooted, not channelling, with stamina. It moves the player
// SPRINT_MULT x faster THROUGH p.speed, the one place chill, auras, buffs and tile
// speed already compose, so a slow and a sprint multiply instead of fighting. The
// movement credit (anti-speedhack) is TIME, so it needs no change: a forged client
// that sends sprint on every frame still gets at most SPRINT_MULT x PLAYER_SPEED x
// the credit, and only until its stamina runs out.
//   start needs SPRINT_START stamina; running dry locks it until SPRINT_UNLOCK;
//   it costs SPRINT_DRAIN stamina per second actually moved, and while it runs the
//   stamina does not regenerate. The client mirrors these numbers (core/sprint.js).
const SPRINT_MULT = 1.5;
const SPRINT_DRAIN = 8;
const SPRINT_START = 10;
const SPRINT_UNLOCK = 20;
// A chill this strong is a root (skill effect 'root' is CHILL at ~0): no running.
const SPRINT_ROOT_BELOW = 0.05;
// A channelled skill counts as active this long after its last tick (castSkill
// tracks _lastChannelAt; the client ticks every 250 ms).
const SPRINT_CHANNEL_WINDOW_MS = 600;
// SOMET-520. A full turn, the ceiling on a widened melee arc. inArc compares
// against cos(arc/2), so half a turn already reaches behind the attacker and
// anything past a full turn is meaningless -- but an unclamped arc would keep
// growing and read as if more stacking still helped.
const TAU = Math.PI * 2;
const PLAYER_MAX_HP = 100;
const PLAYER_MAX_MANA = 100;
const PLAYER_MANA_REGEN = 10; // per second
// An ALIAS for progressionConstants.STAMINA_BASE, not a second copy of 100
// (SOMET-495). derivePlayerStats now computes maxStamina from that constant
// plus the tree's `stamina` grants, and a player joins at `stats.maxStamina`;
// two independent hundreds here would let a tree grant and the join value
// disagree the moment either moved. Still exported under the old name because
// several tests import it.
const PLAYER_MAX_STAMINA = STAMINA_BASE;
const PLAYER_STAMINA_REGEN = 10; // per second

// How fast the charm pushes a pacified player away from their charmer, in world
// px per second. Small on purpose: spec 8.2 calls it a SOFT repel, and this
// runs every tick for four seconds. A quarter of PLAYER_SPEED, so a player
// walking toward the druid still closes -- slowly. It is a nudge, not a leash:
// the player's own input is resolved first and is never overridden.
const CHARM_REPEL_SPEED = 50;

// A level-1 (all-base-stat, NO CLASS) character's derived bundle.
// playerStats.js guarantees this is an identity on the pre-A2 constants above
// -- maxHp 100, maxMana 100, manaRegen 10, x1.0 damage, x1.0 cooldown -- so a
// player who joins with no progression behaves exactly as before A2.
//
// Deliberately class-blind (SOMET-486 passes no classPools here): this is the
// addPlayer default for callers that have no character at all, i.e. tests and
// synthetic players. The real join path always passes a class-derived bundle.
const BASE_STATS = derivePlayerStats(DEFAULT_PROGRESSION);

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
function sign(v) { return v > 0.3 ? 1 : v < -0.3 ? -1 : 0; }

// SOMET-606 (S4). The enemy-aura debuff a player is living with this tick,
// stamped by CreatureSim.tick (p._buff, the same field and the same NO_BUFF
// default creatures use). Two readers, ONE definition each:
//  - playerSpeedMult: chill x aura. tick() moves with it and selfAuraFields
//    sends it to the owning client, which predicts with it -- two copies is
//    how prediction and authority drift into a rubber-band.
//  - debuffDamageMult: every outgoing player damage number (weaponDamage, skills,
//    and an augment stone's bonus packet).
//
// The 0.5 floor (ENEMY_AURA_FLOOR) is applied to the AURA product only, inside
// applyEnemyAuras. Chill multiplies on top of the already-floored aura factor,
// so chill x aura CAN go below 0.5 (e.g. a 0.5 aura with a 0.7 chill = 0.35).
// That is accepted (controller ruling Q8); tuning is SOMET-613.
function playerSpeedMult(p, now) {
  const chill = effectMagnitude(p, CHILL, now);
  return (chill || 1) * (p._buff || NO_BUFF).speedMult * (p._buffMods ? p._buffMods.speed : 1);
}
function debuffDamageMult(p) {
  // _weaken: a skill's "deals less damage" status, folded in each tick by stepEffects.
  return (p._buff || NO_BUFF).damageMult * (p._buffMods ? p._buffMods.dealt : 1) * (1 - (p._weaken || 0));
}

// SOMET-606. The OWNER's aura state for its own `state` frame (server.js adds
// it per socket). Never on the shared players[] rows: those go to every nearby
// recipient by reference, and nobody but the owner has a use for them.
// {} when clear, so a quiet frame costs no bytes and the client clears.
function selfAuraFields(p, now) {
  const out = {};
  const b = p._buff;
  if (b && Array.isArray(b.auras) && b.auras.length > 0) {
    out.debuffs = b.auras.map((a) => (a.dotDps > 0
      ? { n: a.name, d: a.damageMult, f: a.defenseMult, s: a.speedMult, dps: a.dotDps, el: a.dotElement }
      : { n: a.name, d: a.damageMult, f: a.defenseMult, s: a.speedMult }));
  }
  const sm = playerSpeedMult(p, now);
  if (sm !== 1) out.speedMult = sm;
  // Sprint state for the owner's prediction: running now, and locked out until the
  // stamina has recovered. Omitted when neither (a quiet frame costs nothing).
  if (p._sprintActive) out.sprint = 1;
  if (p._sprintLock) out.sprintLock = 1;
  return out;
}

// STR scales physical weapons, INT scales every other element. The split is
// the weapon catalog's existing `element` column -- no new field, and it
// gives the element system weight it currently lacks.
//
// Called at all THREE damage sites: melee-vs-creature, melee-vs-player, and
// projectile spawn. The projectile takes its value once, at launch (see
// projectiles.js `spawn`), so a respec mid-flight cannot change a shot
// already in the air.
// The enchant level (+N) of the weapon a player holds in their main hand, 0 for
// none. Reads the live inventory, so a scroll's result shows on the very next frame.
function equippedEnchantLevel(p) {
  const id = p.inv && p.inv.equipment && activeEquippedId(p.inv, 'main_hand');
  if (!id) return 0;
  const item = p.inv.items.find((it) => it.id === id);
  return enchantLevelOf(item);
}

// The stun a `stunChance` node adds to every hit: the same rider shape a mace
// carries ({ status, chance, ms }), so applyHitStatuses needs no new branch.
const TREE_STUN_MS = 700;
function withStunRider(statuses, chance) {
  const c = Number(chance);
  if (!(c > 0)) return statuses;
  return [...(statuses || []), { status: 'stun', chance: Math.min(1, c), ms: TREE_STUN_MS }];
}

function weaponDamage(p, w) {
  const mult = (w.element && w.element !== 'physical') ? p.stats.spellMult : p.stats.meleeMult;
  // SOMET-527. THE CONSUMER of `meleeDamageMult`: the price a shape node pays
  // for its coverage, so a full circle is a trade rather than a strict upgrade.
  //
  // Branched on w.kind, NOT on element -- the same reading applyAttackCooldown
  // uses. The cost is for swinging in a wide arc; a stone-augmented sword is
  // still a sword. Note this deliberately differs from the `mult` line above,
  // which IS element-based because it is asking a different question (does STR
  // or INT scale this?).
  //
  // Identity is 1, so every weapon with no shape node allocated is unmoved.
  const shape = w.kind === 'melee' ? (p.stats.rules.meleeDamageMult || 1) : 1;
  return w.damage * mult * elementDamageMult(p.stats, w.element) * shape * debuffDamageMult(p)
    * skillBalance.rollCrit(p, { weapon: w });
}

// How far past a skill's range a cast's target point may be before it is pulled back. The
// client clamps from the player's top-left corner, not the centre (up to ~45 px), and its
// predicted position runs a little ahead of the server's.
const TARGET_RANGE_SLACK_PX = 150;
// Life Transfusion reaches this far for an ally.
const TRANSFUSE_RADIUS = 400;

// SOMET-495. The passive tree's `damage` grants, as a PER-ELEMENT multiplier.
//
// "+35% fire damage" is a percentage, not a flat number, and composeStats has
// already summed every grant on an element and turned the total into one
// multiplier (x1.40 for +35 and +5) -- so grants stack ADDITIVELY with each
// other and MULTIPLICATIVELY against the weapon, which is what the labels
// promise. Doing the sum here instead would make two grants x1.4175.
//
// A weapon with a null element is physical, matching applyDamage's own default
// -- the two must agree, or a bare weapon would be boosted as one element and
// mitigated as another.
//
// The fallback is 1, never undefined: `w.damage * undefined` is NaN, and NaN
// damage never satisfies hp <= 0, i.e. an unkillable target. Every real bundle
// carries all five keys (playerStats.js's NO_DAMAGE_MULT covers the rest).
function elementDamageMult(stats, element) {
  const table = stats && stats.damageMult;
  const v = table ? table[element || 'physical'] : undefined;
  return Number.isFinite(v) ? v : 1;
}

// The ONLY place the weapon's cooldown field is read. Both attack branches
// (melee and projectile) call this; a test asserts the source contains
// exactly one reference to that field so a third site cannot silently
// reappear.
// SOMET-522. This player's aura radius in pixels, or 0 when they have no aura
// node allocated. ONE definition, read by the tick that applies the heal and by
// the snapshot that tells the client what ring to draw -- two copies is how the
// drawn ring stops matching the healed area.
function auraRadiusOf(p) {
  const rules = p.stats.rules;
  if (!(rules.auraLeech > 0)) return 0;
  return AURA_BASE_RADIUS + (rules.auraRadius || 0);
}

// SOMET-528. Damage one wave deals per second: a share of the swing that made
// it. Derived from weaponDamage so every multiplier the swing itself respected
// -- STR/INT scaling, the tree's element multipliers, SOMET-527's shape
// penalty -- is already inside it, rather than being re-derived here and
// drifting from the swing it is supposed to echo.
function waveTickDamage(p, w) {
  return weaponDamage(p, w) * (p.stats.rules.meleeWaveShare || 0);
}

function applyAttackCooldown(p, w) {
  // SOMET-519. The tree's attack-rate rules, applied at the ONE site that
  // reads w.cooldown (a test asserts there is exactly one).
  //
  // THE BRANCH IS THE FEATURE. `kind` is always the WEAPON's own -- items.js's
  // activeWeaponType spreads `...type` and overrides only element, mana_cost,
  // damage and cooldown, so a socketed spell stone on a sword is still
  // kind:'melee'. That is the intended reading: the weapon decides whether you
  // are swinging or shooting, so a Warrior's attack-speed cluster speeds up
  // that stone-augmented sword, and a Mage's Quickcast does not.
  //
  // Without the branch these would be one stat wearing two labels.
  const speed = w.kind === 'melee'
    ? p.stats.rules.attackSpeedMult
    : p.stats.rules.castSpeedMult;
  const buffRate = p._buffMods ? p._buffMods.atk : 1;
  const scaled = p.stats.cooldownMult / ((speed > 0 ? speed : 1) * buffRate);
  // FLOORED HERE, not in derivePlayerStats. cooldownMult arrives already
  // floored, but `floor / speed` is unbounded below -- flooring one factor
  // does not bound a product, and a stack of speed nodes would otherwise drive
  // the attack interval toward zero. stats.cooldownFloor is the SAME resolved
  // number derivePlayerStats used, so a player's cooldownFloor node is honored
  // here rather than being replaced by the bare constant.
  //
  // SOMET-531: THE CARRY. `_attackCd` is <= 0 whenever this runs -- both
  // callers gate on `_attackCd > 0` and return early -- and how far BELOW zero
  // it sits is the overshoot: the part of the last cooldown that expired
  // between ticks. Adding it (a non-positive number) hands that remainder to
  // the next cooldown instead of discarding it.
  //
  // Without this, every interval is independently rounded UP to a whole tick,
  // so any speed bonus too small to cross a 50ms boundary buys NOTHING. That
  // was a dead passive node, not a rounding curiosity: a 0.25s knife wasted
  // three of Whirlwind's four satellites, and on the live stack a Mage's
  // second Quickcast satellite measured an identical 552ms to the first.
  //
  // Individual gaps still land on tick boundaries -- the server only acts on
  // ticks -- but they no longer all round the same way, so the AVERAGE rate
  // converges on cd/mult and every authored multiplier does something. The
  // credit is bounded to one tick by tick()'s own clamp, so idling cannot bank
  // a burst -- tick() rests on the first value at or below zero, so the carry
  // is the true overshoot and never more; see authority_player_stats.test.js.
  p._attackCd = w.cooldown * Math.max(p.stats.cooldownFloor, scaled) + Math.min(0, p._attackCd);
}

// THE ONE ATTACK RESOURCE GATE (SOMET-472; spec 8.3: "the check lives in the
// same place the mana check does today, so there is one cost gate, not two").
//
// Both canAttack -- the pre-check server.js runs BEFORE it spends ammo -- and
// attack itself call this. Two hand-written copies of the rule is exactly how a
// class could end up unable to fire but still losing an arrow.
//
// Returns null when the attack is affordable, or the name of the resource that
// refused it. A refusal costs NOTHING: no resource is touched, no cooldown is
// stamped. That has always been mana's rule here and it now covers life too.
function resourceRefusal(p, w) {
  const staminaCost = weaponStaminaCost(w);
  if (p.stamina < staminaCost) return 'stamina';
  const manaCost = w.mana_cost || 0;
  if (manaCost <= 0) return null;
  if (p.usesLifeCost) {
    // p.stats is the bundle derivePlayerStats produced, and it carries the
    // passive tree's lifeCostMultiplier (playerStats.js). Reading it off
    // `stats` rather than off the player is what makes an allocated Blood
    // Pact take effect the instant applyDerivedStats runs.
    return canPayLife(p.hp, lifeCostFor(manaCost, p.stats.lifeCostMultiplier)) ? null : 'life';
  }
  return p.mana < manaCost ? 'mana' : null;
}

// The matching spend. Called ONLY after resourceRefusal returned null, and
// deliberately adjacent to it: a spend that could pick a different pool from
// the check is a way to cast for free.
function spendResources(p, w) {
  const staminaCost = weaponStaminaCost(w);
  if (staminaCost > 0) p.stamina = Math.max(0, p.stamina - staminaCost);
  const manaCost = w.mana_cost || 0;
  if (!manaCost) return;
  if (p.usesLifeCost) p.hp -= lifeCostFor(manaCost, p.stats.lifeCostMultiplier);
  else p.mana -= manaCost;
}

// Burn is fire damage, so a fire resistance mitigates the DOT exactly as it
// mitigates the hit that applied it. Routing it through applyDamage (rather
// than subtracting hp directly) keeps damage.js the single mitigation path.
const BURN_ELEMENT = 'fire';
// Bleed and poison (skill DOTs) hurt as plain physical damage.
const DOT_PHYSICAL = 'physical';

// The ONE per-entity effect step, shared by players AND creatures. Two
// implementations would drift the way melee and ranged line-of-sight drifted
// before MAX_SUB was unified.
//
// `dealBurn(target, magnitude, sourceId)` is the only thing that differs
// between the two entity kinds, and it returns true when the target died: a
// player's burn damage is applied in place and their death is left to
// resolveDeaths(), while a creature's must go through the creature sim so the
// creature is removed exactly once and its id (plus the effect's sourceId,
// i.e. whoever applied the burn) can be reported to the caller for the death
// commit (loot, and — Task 6 — XP). Burn must not become a fourth way to die
// that skips that path. `sourceId` is threaded straight from the effect
// entry's own `sourceId` (see effects.js's applyEffect/tickEffects) — it is
// NOT the currently-attacking player, which may have walked away or changed
// entirely since the burn was applied.
function stepEffects(target, dtMs, now, dealBurn) {
  let died = false;
  for (const ev of tickEffects(target, dtMs, now)) {
    if (ev.key === SHOCK) {
      // Shock's mana drain. Uses the module constant rather than ev.magnitude
      // because the shock entry's magnitude is already spoken for by the
      // damage-vulnerability fraction — see effects.js's note on the split.
      //
      // Deliberately unconditional across BOTH entity kinds: drainMana no-ops
      // on a target with no mana pool, which is every creature. Guarding here
      // instead would put the "creatures have no mana" rule in two places.
      drainMana(target, SHOCK_MANA_DRAIN);
      continue;
    }
    // Burn, and the skill DOTs (bleed, poison), all tick the same way; the callback
    // gets the key so it can pick the element (fire for burn, physical otherwise).
    if (ev.key !== BURN && ev.key !== BLEED && ev.key !== POISON) continue;
    if (dealBurn(target, ev.magnitude, ev.sourceId, ev.key)) died = true;
  }
  // Weaken and sunder are recomputed from the live effects every tick, the same way
  // chill's speed is, so a refresh is idempotent and an expiry restores the base.
  target._weaken = Math.min(0.9, effectMagnitude(target, WEAKEN, now) || 0);
  if (target.mit && target.userId === undefined) {
    if (target._baseDefense === undefined) target._baseDefense = target.mit.defense;
    const sunder = effectMagnitude(target, SUNDER, now) || 0;
    if (sunder) target.mit.defense = target._baseDefense * (1 - Math.min(0.9, sunder));
    else if (target.mit.defense !== target._baseDefense) target.mit.defense = target._baseDefense;
  }
  // Chill RECOMPUTES the effective speed from a stored base every tick. It
  // must never multiply on apply and divide on expire: that accumulates float
  // drift and leaves an entity permanently a fraction slower after enough
  // apply/expire cycles. Recomputing also makes a refresh idempotent for free.
  //
  // The base is captured lazily so this one function serves both entity kinds
  // without either constructor having to opt in (and therefore without either
  // being able to forget).
  if (target.baseSpeed === undefined) target.baseSpeed = target.speed;
  const chill = effectMagnitude(target, CHILL, now);
  target.speed = chill ? target.baseSpeed * chill : target.baseSpeed;

  // Expire player buffs and pay out their over-time effects
  skillBalance.tickBuffs(target, dtMs, now);

  return died;
}

// 8-way facing string from an input vector; null when idle (keep last facing).
function facingFromInput(dx, dy) {
  if (dx === 0 && dy === 0) return null;
  const v = dy < 0 ? 'n' : dy > 0 ? 's' : '';
  const h = dx < 0 ? 'w' : dx > 0 ? 'e' : '';
  return (v + h) || null;
}

class World {
  constructor(map, weaponsById = new Map(), defaultWeaponId = null, chunkSize = 64) {
    this.map = map;
    this.players = new Map(); // userId -> state
    this.creatures = new CreatureSim(map);
    this.weapons = weaponsById;
    this.defaultWeaponId = defaultWeaponId;
    this.projectiles = new ProjectileSim();
    // A swing or an arc asks this before it touches somebody's summon or charmed pet.
    this.creatures.friendlyPet = (attackerId, c) => this.friendlyPet(attackerId, c);
    // Party system: the server-wide PartyManager (set by server.js), or null in
    // a bare World. canHurtPlayer() is the ONE friendly-fire gate.
    this.parties = null;
    // Skill casts since the last drain -- the network event other clients draw
    // a caster's skill from (see drainCasts).
    this.casts = [];
    // Delayed repeats of skill casts (the `echo` effect), resolved in tick().
    this.pendingEchoes = [];
    // SOMET-737. This world's villages, which are PvE-only: see pvpBlocked. A
    // world built without any (every hand-built test world) has no such zone.
    this.villages = [];
    // SOMET-528. Lingering melee waves, world-wide, oldest first.
    //
    // A plain array rather than a Sim class: a wave has no per-chunk identity,
    // never moves, and lives about two seconds, so the indexing a Sim buys is
    // not worth the surface. Ordered by spawn time, which is what lets the
    // per-owner cap drop the STALEST wave rather than an arbitrary one.
    this.waves = [];
    // Traps laid by Archer skills, and kills made outside a player attack
    // (reflected damage, auras, traps) waiting to be handed to the next tick.
    this.traps = [];
    this._extraKills = [];
    // SOMET-608 (S6). Active skill telegraphs, world-wide, same "plain array,
    // no per-chunk identity" reasoning as waves above -- purely a client
    // rendering aid (the actual damage resolves independently, inside
    // CreatureSim, off the caster's own `_pendingSkill`). New ones are
    // appended from CreatureSim.tick()'s own `telegraphs` output each tick;
    // see snapshot() for the expiry-by-remaining-ms convention.
    this.activeTelegraphs = [];
    // Delayed explosions riding on players (a boss's Ember Mark / Static Charge): like telegraphs,
    // appended from the sim's `marks` and decayed by remaining ms in snapshot().
    this.activeMarks = [];
    this.groundItems = new GroundItemSim(chunkSize);
    // Game audio slice 3: the world's own `sfx` events (player swings, shots,
    // melee hits, skill casts). CreatureSim and ProjectileSim keep their own
    // buffers; drainSfx() takes all three at once. Capped by pushSfxEvent.
    this.sfx = [];
    // Monotonic world clock in ms, advanced only by tick(). effects.js is pure
    // and never reads a clock itself, so this is the single source of `now`
    // for every effect apply/expiry in the world.
    this.now = 0;
    // Amber Stance: whether arrivals (addPlayer) and respawns (resolveDeaths)
    // seal the player. OFF by default so the hundreds of World tests that join
    // and act at once keep meaning what they say; server.js turns it on for
    // every live world when attachAuthority is given `amber: true` (index.js).
    this.sealOnArrival = false;
  }

  // `stats` defaults to BASE_STATS (the level-1 identity bundle) so every
  // existing caller -- tests included -- that doesn't pass one keeps
  // behaving exactly as before A2. p.stats is NEVER optional past this
  // point: every read site can assume it exists rather than falling back to
  // a module constant, which is precisely how a missed call site would stay
  // green.
  // characterId is what every DATABASE write for this player is keyed by
  // (SOMET-257 re-keyed inventory, equipment, progression and position off
  // user_id). The in-memory map stays keyed by userId -- one live session per
  // account -- so both ids live on the player object and are not
  // interchangeable: userId owns gold, characterId owns everything else.
  // `bind` (SOMET-294) is the player_binds row this character actually holds --
  // { worldId, x, y } -- or null for a character that has never entered a
  // village. It is NOT the same fact as `respawn`/`p.spawn`: p.spawn is where
  // resolveDeaths() snaps them WITHIN THIS WORLD and is always a point in this
  // world, while p.bind may name a different one. When they agree, the two are
  // the same coordinates and nothing downstream can tell them apart; when they
  // disagree, server.js's onPlayerDeath is what notices and relocates. Defaulted
  // to null so every existing caller -- and every test that builds a player --
  // keeps behaving exactly as before.
  //
  // `classPools` (SOMET-486) is `{ maxHp, maxMana }` -- this character's
  // CLASS base pools, carried on the player so every later re-derive
  // (level-up, chest XP, socket, respec) starts from the same base the join
  // did. Without it those paths would recompute pools class-blind and quietly
  // snap a Ranger back to 100/100 on its first level-up: the same shape of
  // defect as the buff-stone overwrite SOMET-245 Task 6 fixed. Defaults to
  // null so a test that builds a player unchanged still gets HP_BASE/
  // MANA_BASE via derivePlayerStats' own fallback.
  //
  // `usesLifeCost` (SOMET-472) is the Cultist's resource substitution: every
  // item_types.mana_cost is paid in HP instead. Resolved ONCE at join from the
  // character's class name (server.js) and read ONLY by resourceRefusal /
  // spendResources above, so no other site in the sim branches on class.
  // Defaults false, so every existing caller -- and every test that builds a
  // player -- behaves exactly as before. HOW MUCH it costs is not here: that
  // is stats.lifeCostMultiplier, which the tree owns and applyDerivedStats
  // refreshes.
  addPlayer(userId, spawn, inv = { items: [], equipment: {} }, respawn = spawn, gold = 0, stats = BASE_STATS, characterId = null, bind = null, classPools = null, usesLifeCost = false, className = null, appearanceVariant = 1) {
    this.players.set(userId, {
      userId,
      characterId,
      x: spawn.x,
      y: spawn.y,
      width: PLAYER_W,
      height: PLAYER_H,
      speed: PLAYER_SPEED,
      // Chill scales `speed` down from this base and back up to it; `speed` is
      // derived state from here on, recomputed every tick in stepEffects.
      baseSpeed: PLAYER_SPEED,
      effects: new Map(),
      facing: 's',
      input: { dx: 0, dy: 0 },
      pendingInputs: [],
      pendingSeq: 0,
      ackSeq: 0,
      hp: (spawn && spawn.hp !== undefined && Number.isFinite(spawn.hp)) ? clamp(spawn.hp, 1, stats.maxHp) : stats.maxHp,
      maxHp: stats.maxHp,
      mana: (spawn && spawn.mana !== undefined && Number.isFinite(spawn.mana)) ? clamp(spawn.mana, 0, stats.maxMana) : stats.maxMana,
      maxMana: stats.maxMana,
      // SOMET-495: from the derived bundle, like hp and mana, so a tree
      // `+30 stamina` node is live at join rather than only after the next
      // re-derive. `?? PLAYER_MAX_STAMINA` covers a hand-built stats object in
      // a test that predates the field.
      stamina: (spawn && spawn.stamina !== undefined && Number.isFinite(spawn.stamina)) ? clamp(spawn.stamina, 0, stats.maxStamina ?? PLAYER_MAX_STAMINA) : (stats.maxStamina ?? PLAYER_MAX_STAMINA),
      maxStamina: stats.maxStamina ?? PLAYER_MAX_STAMINA,
      inv,
      // SOMET-495: armour resistances AND the tree's, merged on one scale by
      // mitigation() itself. Rebuilt by _rebuildMit at every point either half
      // can change -- equip, unequip, and any re-derive of `stats`.
      mit: mitigation(inv, this.weapons, stats.resists),
      spawn: { x: respawn.x, y: respawn.y },
      // Read only by server.js (the tick loop refreshes it on village entry,
      // onPlayerDeath compares its worldId against the world the death happened
      // in). Nothing on the synchronous death path in this file consults it --
      // resolveDeaths() still knows only about p.spawn.
      bind,
      gold: Number(gold) || 0,
      _attackCd: 0,
      // The creature this player's summons follow them onto (spec 8.2).
      // Written only by attack(), read only by CreatureSim's charmed branch.
      _charmTargetId: null,
      _doorwayCdUntil: 0,
      autoLoot: false,
      // Recently-dropped GROUND ITEM ids -> grace expiry (ms, same clock as
      // the `now` passed to dropItem/dropGraceActive). Lets the auto-loot
      // scan skip an item this player JUST dropped (dropItem spawns it at
      // their exact centre, i.e. distance 0 from the pickup-radius scan) so
      // it isn't instantly re-vacuumed. Manual pickup ignores this entirely.
      // See loot.js `dropGraceActive`.
      dropGrace: new Map(),
      // The derived stat bundle this player is currently living with. Read at
      // every damage, cooldown and regen site -- see weaponDamage,
      // applyAttackCooldown and tick()'s mana-regen line.
      stats,
      // The class base pools `stats` was derived FROM. Read only by
      // server.js's liveStats() when it re-derives; nothing in this file
      // consults it, because every pool number this file needs is already
      // baked into `stats`.
      classPools,
      // Strict boolean: a truthy string off the join path must not silently
      // enrol a Warrior in life casting.
      usesLifeCost: usesLifeCost === true,
      className,
      appearanceVariant: Number(appearanceVariant) || 1,
    });
    // Amber Stance: every arrival (login, map crossing, portal -- all of them
    // are a reconnect + join) starts sealed.
    if (this.sealOnArrival) amber.seal(this.players.get(userId), this.now);
  }

  // Amber Stance frames. `arrival` must match the current seal, so a late
  // frame from a previous map cannot shorten or break a new seal.
  amberReady(userId, arrival) {
    const p = this.players.get(userId);
    return !!p && amber.markReady(p, arrival, this.now);
  }

  amberBreak(userId, arrival) {
    const p = this.players.get(userId);
    return !!p && amber.breakOut(p, arrival, this.now);
  }

  // Applies a NEW derived bundle to a live player. Deliberately distinct from
  // addPlayer, which joins at full: here the current pools move by the DELTA.
  //
  // AC6 -- level-up must not heal to full. Raising max hp by D raises current
  // hp by D. Healing to max would make levelling mid-fight a free full heal,
  // and the optimal play would become hoarding a nearly-dead creature for
  // emergencies.
  applyDerivedStats(userId, stats) {
    const p = this.players.get(userId);
    if (!p) return { hpDelta: 0, manaDelta: 0 };
    const buffHp = p._buffHpAdd || 0;
    const hpDelta = stats.maxHp + buffHp - p.maxHp;
    const manaDelta = stats.maxMana - p.maxMana;
    // SOMET-495: stamina moves by the same DELTA rule as hp and mana, so
    // allocating a stamina node mid-fight is a bonus, not a refill. Guarded
    // with ?? for the same reason addPlayer is -- a hand-built bundle with no
    // maxStamina must leave the pool alone rather than NaN it.
    const staminaDelta = (stats.maxStamina ?? p.maxStamina) - p.maxStamina;
    p.maxHp = stats.maxHp + buffHp;
    p.maxMana = stats.maxMana;
    p.maxStamina = stats.maxStamina ?? p.maxStamina;
    // Lower bound 1, not 0: a respec that shrinks CON must not kill the
    // player it is being applied to.
    p.hp = clamp(p.hp + hpDelta, 1, p.maxHp);
    p.mana = clamp(p.mana + manaDelta, 0, p.maxMana);
    p.stamina = clamp(p.stamina + staminaDelta, 0, p.maxStamina);
    p.stats = stats;
    // SOMET-495. THE line that makes a `resist` grant live. Without it an
    // allocated +8 fire resist would sit in `stats` and never reach `p.mit`
    // until the player happened to re-equip something -- displayed on the
    // sheet, inert in play, which is the exact failure this ticket exists to
    // end. Every re-derive path (join, level-up, chest XP, socket, allocate,
    // respec) funnels through here, so this one call covers all of them.
    this._rebuildMit(p);
    return { hpDelta, manaDelta };
  }

  // p.mit = equipped armour + the tree's resist aggregate, on the ONE scale
  // mitigation() owns. Called wherever either half can change; a site that
  // rebuilt only from the inventory would silently drop the tree half.
  _rebuildMit(p) {
    p.mit = mitigation(p.inv, this.weapons, p.stats && p.stats.resists);
  }

  removePlayer(userId) { this.players.delete(userId); }
  getPlayer(userId) { return this.players.get(userId); }

  // SOMET-737: is this player's centre inside a village box? The wall ring and
  // the skill house count, and it is the same tile arithmetic and the same
  // villageContaining the tick loop's village bind uses, so "the village that
  // just became your home" and "the village that protects you" cannot disagree.
  inVillage(entity) {
    if (this.villages.length === 0) return false;
    const gRow = Math.floor((entity.y + entity.height / 2) / MAP_TILE_SIZE);
    const gCol = Math.floor((entity.x + entity.width / 2) / MAP_TILE_SIZE);
    return villageContaining(gRow, gCol, this.villages) != null;
  }

  // SOMET-737: THE rule. Villages are PvE-only, whichever side of the wall the
  // attacker is on: protecting only the target would let someone stand behind
  // the gate and hit people outside with nothing able to answer them. Creatures
  // are not part of this, on purpose -- a hostile that follows you through the
  // gate still bites (safeRegion.js: safety here is earned, not enforced).
  pvpBlocked(attacker, target) {
    return this.inVillage(attacker) || this.inVillage(target);
  }
  isEmpty() { return this.players.size === 0; }

  // Moves `p` for up to `want` seconds, limited by the player's banked movement
  // credit and cut into sub-tile steps. See MOVE_CREDIT_RATE.
  _spendMove(p, dx, dy, want) {
    const credit = p._moveCredit === undefined ? MOVE_CREDIT_CAP : p._moveCredit;
    let left = Math.min(want, credit);
    if (!(left > 0)) return 0;
    p._moveCredit = credit - left;
    const spent = left;
    while (left > 1e-9) {
      const step = Math.min(left, MOVE_SUBSTEP);
      const r = resolveMove(this.map, p, dx, dy, step);
      p.x = r.x;
      p.y = r.y;
      left -= step;
    }
    return spent;
  }

  // May this player sprint right now? (Stamina is judged separately, per input.)
  _sprintBlocked(p) {
    if (p.hp <= 0 || isStunned(p, this.now)) return true;
    const chill = effectMagnitude(p, CHILL, this.now);
    if (chill && chill < SPRINT_ROOT_BELOW) return true;
    if (p._channelSkillId && this.now - (p._lastChannelAt || 0) <= SPRINT_CHANNEL_WINDOW_MS) return true;
    return false;
  }

  // One input's sprint decision, and its cost. Returns the speed multiplier to move
  // with (1 when not sprinting) and records p._sprintActive / p._sprintLock.
  _sprintFor(p, inp) {
    if (!inp.sprint || (inp.dx === 0 && inp.dy === 0) || this._sprintBlocked(p)) return 1;
    if (p._sprintLock) {
      if (p.stamina < SPRINT_UNLOCK) return 1;
      p._sprintLock = false;
    } else if (!(p._sprintActive || p._sprintPrev) && p.stamina < SPRINT_START) {
      return 1;
    }
    if (!(p.stamina > 0)) { p._sprintLock = true; return 1; }
    return SPRINT_MULT;
  }

  setInput(userId, seq, dx, dy, dt = null, sprint = false) {
    const p = this.players.get(userId);
    if (!p) return;
    // Sealed in amber: the input is acknowledged and dropped, so the client's
    // prediction reconciles back to where the server holds them.
    if (amber.isSealed(p, this.now)) {
      p.input = { dx: 0, dy: 0 };
      p.pendingInputs = [];
      p.pendingSeq = seq;
      p.ackSeq = seq;
      return;
    }
    const clampedDx = clamp(dx, -1, 1);
    const clampedDy = clamp(dy, -1, 1);
    // Strict boolean, like auto-loot: a truthy string from the wire is not a sprint.
    const sprinting = sprint === true;
    p.input = { dx: clampedDx, dy: clampedDy };
    p.pendingSeq = seq;
    if (!p.pendingInputs) p.pendingInputs = [];
    if (p.pendingInputs.length >= MAX_PENDING_INPUTS) p.pendingInputs.shift();
    if (typeof dt === 'number' && dt > 0) {
      p.hasExplicitDt = true;
      p.pendingInputs.push({
        seq,
        dx: clampedDx,
        dy: clampedDy,
        dt: Math.min(1.0, dt),
        sprint: sprinting,
      });
    } else if (p.hasExplicitDt) {
      p.pendingInputs.push({
        seq,
        dx: clampedDx,
        dy: clampedDy,
        dt: null,
      });
    } else {
      p.pendingInputs.push({
        seq,
        dx: clampedDx,
        dy: clampedDy,
        dt: null,
      });
    }
  }

  // Strict boolean: a truthy string from the wire must not enable auto-loot.
  setAutoLoot(userId, on) {
    const p = this.players.get(userId);
    if (!p) return;
    p.autoLoot = on === true;
  }

  // Advances the world clock, ticks status effects for every entity, then
  // resolves movement. Returns the creatures killed by a burn tick, in the
  // same { kills } shape attack() and tickProjectiles() already use, so the
  // caller can route them through the one creature death commit (loot + XP).
  tick(dt) {
    const dtMs = dt * 1000;
    this.now += dtMs;
    const kills = [];

    // Amber Stance: a seal whose time is up ends before this tick's inputs.
    for (const p of this.players.values()) amber.expire(p, this.now);

    // Effects resolve BEFORE movement so a chill applied during this tick
    // slows THIS tick's movement rather than lagging a frame behind.
    for (const p of this.players.values()) {
      // SOMET-737: a burn, shock, chill or pacify another player applied outside
      // ends at the gate, or a village would only be PvE until the first tick.
      // Before stepEffects, so a burn cannot tick once more and chill's speed
      // is recomputed without it this same tick. Keyed on the source being a
      // player in this world: a creature's effect keeps running, and so does
      // one whose player has left, which lasts seconds at most.
      if (p.effects && p.effects.size > 0 && this.inVillage(p)) {
        for (const [key, e] of p.effects) {
          if (e.sourceId !== p.userId && this.players.has(e.sourceId)) p.effects.delete(key);
        }
      }
      // A player killed by burn is deliberately left at hp<=0 for
      // resolveDeaths(), the single player-death path. Player deaths never
      // feed `kills` — that array is creature deaths only.
      stepEffects(p, dtMs, this.now, (t, m, sourceId, key) => {
        // SOMET-290: a burn is still someone's damage. The rider carries the
        // applier's userId for kill attribution already, so naming it here
        // costs nothing and keeps every damage site attributed rather than
        // leaving one that stamps "hit by nobody".
        t._dotTick = true;
        applyDamageWithEffects(t, m, key === BURN ? BURN_ELEMENT : DOT_PHYSICAL, effectiveMit(t), this.now, playerKey(sourceId));
        t._dotTick = false;
        return false;
      });
      // SOMET-606: stepEffects set speed = base x chill; fold in the enemy-aura
      // slow from the SAME function the client is told about. Recomputed from
      // baseSpeed every tick, so it can never compound. p._buff was stamped by
      // the PREVIOUS CreatureSim.tick (it runs after World.tick), so a new
      // debuff slows movement from the next 50 ms tick (ruling G11, accepted).
      p.speed = p.baseSpeed * playerSpeedMult(p, this.now);
    }
    // Snapshot: damageCreatureById deletes from the live map on a kill.
    for (const c of this.creatures.all()) {
      stepEffects(c, dtMs, this.now, (t, m, sourceId, key) => {
        // SOMET-290: `playerKey(sourceId)` is the provoker, the same actor the
        // kill below is credited to.
        //
        // `playerKey` unconditionally, and that is correct BY CONTRACT rather
        // than by luck: a rider's sourceId is a userId or null, never a
        // creature id — projectiles.js applies every rider with
        // killerUserIdFor(p), which erases a creature shooter to null before it
        // reaches the effect. So a creature-owned burn arrives here as null and
        // provokes nobody (isProvokedBy: an unattributed record matches no
        // actor), which is the intended reading — a creature that set you on
        // fire is not a player you can retaliate against.
        //
        // If a future rider path ever DID carry a creature id, this would build
        // `p:<uuid>` — a tag that matches no actor either, so the failure mode
        // is the same "provokes nobody", not a bystander being blamed. The fix
        // then is at the rider's source (tag it with creatureKey), not here.
        if (!this.creatures.damageCreatureById(t.id, m, key === BURN ? BURN_ELEMENT : DOT_PHYSICAL, this.now, playerKey(sourceId))) return false;
        // Normalized at construction: an effect applied with no sourceId
        // (there is none today, but a future riderless path could) must
        // report `null`, never `undefined`, so no consumer needs `?? null`.
        kills.push({ id: t.id, killerUserId: sourceId ?? null });
        return true;
      });
    }

    for (const p of this.players.values()) {
      // SOMET-531: no Math.max. Clamping at zero threw away the overshoot --
      // the part of the cooldown that expired between ticks -- which is what
      // applyAttackCooldown's carry now spends.
      //
      // The `> 0` guard is what bounds it, and it does so exactly: the
      // countdown is stepped only while it is still positive, so it comes to
      // rest on the FIRST value at or below zero and stays there. That value
      // is the true overshoot, always in (-dt, 0].
      //
      // An earlier draft floored at -dt instead. That kept draining a countdown
      // that had already expired, so a player standing still drifted to a full
      // -dt and banked a tick of credit they never earned -- a real refusal
      // test caught it (`a refusal still costs nothing, cooldown included`),
      // which is the whole reason that assertion is written as an equality.
      if (p._attackCd > 0) p._attackCd = p._attackCd - dt;
      // SOMET-514. THE CONSUMER of the tree's `regenLifeShare` rule, which
      // RULE_KEYS has named this tick as since the rule was introduced -- while
      // no such read existed. ks_wis_clarity ("mana regeneration also restores
      // 20% as much life") did nothing, and neither did the MONK'S START NODE,
      // whose only grant is regenLifeShare 0.1: every Monk began the game with
      // no class identity at all.
      //
      // The share is taken on the mana ACTUALLY regenerated this tick, not on
      // the nominal manaRegen rate. That is what the label promises -- no
      // regeneration, no life -- and it means a Monk sitting at full mana
      // gains nothing, which is the difference between a regen rider and a
      // free second health regen.
      if (p.mana < p.maxMana) {
        const manaBefore = p.mana;
        p.mana = Math.min(p.maxMana, p.mana + p.stats.manaRegen * dt);
        const share = p.stats.rules.regenLifeShare;
        if (share > 0 && p.hp < p.maxHp) {
          p.hp = Math.min(p.maxHp, p.hp + (p.mana - manaBefore) * share);
        }
      }
      if (p.hp > 0 && p.hp < p.maxHp) {
        const hpRegenRate = p.stats.hpRegen ?? 1;
        if (hpRegenRate > 0) {
          p.hp = Math.min(p.maxHp, p.hp + hpRegenRate * dt);
        }
      }
      if (p.stamina < p.maxStamina && !p._sprintActive) {
        const stamRegenRate = p.stats.staminaRegen ?? (PLAYER_STAMINA_REGEN + ((p.stats.rules && p.stats.rules.staminaRegen) || 0));
        p.stamina = Math.min(p.maxStamina, p.stamina + stamRegenRate * dt);
      }
      // SOMET-522. THE LEECH AURA -- the Cultist's Sanguine Aura cluster.
      //
      // Resolved once a SECOND, not once a frame: the numbers are authored as
      // life-per-enemy-per-second, so a per-frame heal would scale with tick
      // rate and quietly become sixty times stronger on a faster server.
      //
      // Always on. Allocating the hub turns it on permanently -- no toggle, no
      // new input, no toggle state on the wire.
      //
      // It HEALS and never drains, so there is no path by which it can kill
      // its owner while they stand idle, and nothing here can lower hp.
      const leech = p.stats.rules.auraLeech;
      if (leech > 0 && p.hp > 0) {
        p._auraAcc = (p._auraAcc || 0) + dt;
        // EPSILON, and it is not cosmetic. dt arrives as a float and ten
        // 0.1s frames sum to 0.9999999999999999, so a bare `>=` never fires
        // on an exact-second boundary -- at 60Hz the aura would land a frame
        // late every second and read as slightly slower than advertised. A
        // test that ticks 10x0.1s caught this; it is left in place below.
        if (p._auraAcc >= AURA_INTERVAL_S - 1e-9) {
          // Whole seconds only; the remainder carries so a 0.4s tick rate
          // still fires exactly once per second rather than drifting.
          const seconds = Math.max(1, Math.floor(p._auraAcc / AURA_INTERVAL_S + 1e-9));
          p._auraAcc -= seconds * AURA_INTERVAL_S;
          if (p.hp < p.maxHp) {
            const counted = this.creatures.countHostilesWithin(
              p.x + p.width / 2, p.y + p.height / 2,
              auraRadiusOf(p), AURA_MAX_TARGETS, this.now, p.userId,
            );
            if (counted > 0) {
              p.hp = Math.min(p.maxHp, p.hp + leech * counted * seconds);
            }
          }
        }
      }
      const creditCap = Math.max(MOVE_CREDIT_CAP, dt * MOVE_CREDIT_RATE);
      p._moveCredit = Math.min(creditCap, (p._moveCredit === undefined ? creditCap : p._moveCredit) + dt * MOVE_CREDIT_RATE);
      // Re-decided below for every moving input; a tick with none (standing still, stunned)
      // is not a sprint, so the stamina regenerates again and the frame stops saying so.
      p._sprintPrev = p._sprintActive;
      p._sprintActive = false;
      if (isStunned(p, this.now) || amber.isSealed(p, this.now)) {
        // Stunned or sealed in amber: input is consumed, nothing moves. (A
        // respawn seals at the END of a tick, after inputs may have queued.)
        if (p.pendingInputs && p.pendingInputs.length > 0) {
          p.ackSeq = p.pendingInputs[p.pendingInputs.length - 1].seq;
          p.pendingInputs = [];
        }
      } else if (p.pendingInputs && p.pendingInputs.length > 0) {
        const inputs = p.pendingInputs;
        p.pendingInputs = [];
        p._sprintActive = false;
        for (const inp of inputs) {
          const stepDt = (typeof inp.dt === 'number' && inp.dt > 0) ? inp.dt : dt;
          if (inp.dx !== 0 || inp.dy !== 0) {
            const sprintMult = this._sprintFor(p, inp);
            if (sprintMult !== 1) {
              const base = p.speed;
              p.speed = base * sprintMult;
              const moved = this._spendMove(p, inp.dx, inp.dy, stepDt);
              p.speed = base;
              p.stamina = Math.max(0, p.stamina - SPRINT_DRAIN * moved);
              if (p.stamina <= 0) { p._sprintLock = true; p._sprintActive = false; } else p._sprintActive = true;
            } else {
              this._spendMove(p, inp.dx, inp.dy, stepDt);
            }
          }
          const f = facingFromInput(inp.dx, inp.dy);
          if (f && !(p._attackCd > 0)) p.facing = f;
          p.ackSeq = inp.seq;
        }
      } else if (!p.hasExplicitDt && (p.input.dx !== 0 || p.input.dy !== 0) && !amber.isSealed(p, this.now)) {
        const r = resolveMove(this.map, p, p.input.dx, p.input.dy, dt);
        p.x = r.x;
        p.y = r.y;
        const f = facingFromInput(p.input.dx, p.input.dy);
        if (f && !(p._attackCd > 0)) p.facing = f;
        p.ackSeq = p.pendingSeq;
      }
    }

    // The charm's soft repel (spec 8.2). Applied AFTER each player's own
    // movement step, deliberately: this NUDGES, it does not steer. The target's
    // input has already moved them exactly as it always did, which is what
    // "keeps their own movement input -- no control transfer" means, and is the
    // whole difference between the player pacify and the creature charm.
    //
    // shoveAwayFrom is the same wall-aware primitive knockback and the portal
    // bounce use, so a repel can never push anyone into terrain.
    for (const p of this.players.values()) {
      const charmerId = charmerOf(p, this.now);
      if (charmerId == null) continue;
      const src = this.players.get(charmerId);
      // The charmer left the world (or was never in it). The pacify itself
      // stays -- it is a timed effect, not a tether -- but there is nothing to
      // be repelled from.
      if (!src || src === p) continue;
      shoveAwayFrom(this.map, src.x + src.width / 2, src.y + src.height / 2, p,
        CHARM_REPEL_SPEED * dt);
    }
    // SOMET-528. Lingering waves resolve LAST in the tick, after movement:
    // a creature that walked into a wave this frame is standing in it by the
    // time the wave is applied, which is the whole point of a wave that
    // persists. Their kills join the same list every other death uses, so
    // credit and cleanup need no special case.
    kills.push(...this._tickWaves(dt));
    kills.push(...skillEffectsApply.tickEchoes(this));
    kills.push(...this._tickBuffEffects(dt));
    if (this._extraKills.length > 0) kills.push(...this._extraKills.splice(0));
    return { kills };
  }

  // What buffs do in the world, once per tick: damage thrown back (Karma,
  // Thorns, a dodge counter), the Immolation aura, and the traps on the ground.
  // Returns the creatures these killed, credited to whoever caused it.
  _tickBuffEffects(dt) {
    const kills = [];
    const credit = (ids, userId) => { for (const id of ids) kills.push({ id, killerUserId: userId }); };
    for (const p of this.players.values()) {
      // "When you are hit" trigger affixes, once per tick however many blows landed.
      if (p._pendingHurt) triggers.drainHurt(p, this.now);
      if (p._pendingReflect && p._pendingReflect.length > 0) {
        const queue = p._pendingReflect;
        p._pendingReflect = [];
        const dmg = new Map();
        for (const r of queue) dmg.set(r.source, (dmg.get(r.source) || 0) + r.amount);
        for (const [source, amount] of dmg) {
          const hit = Math.max(1, Math.round(amount));
          if (source.startsWith('c:')) {
            if (this.creatures.damageCreatureById(source.slice(2), hit, 'physical', this.now, playerKey(p.userId))) {
              kills.push({ id: source.slice(2), killerUserId: p.userId });
            }
          } else if (source.startsWith('p:')) {
            const other = this.players.get(source.slice(2));
            // SOMET-737: a reflect is a hit like any other. Its queue can hold a
            // blow landed outside by someone who has since stepped into a village.
            if (other && other !== p && !this.pvpBlocked(p, other) && this.canHurtPlayer(p.userId, other.userId)) applyDamageWithEffects(other, hit, 'physical', effectiveMit(other), this.now, playerKey(p.userId));
          }
        }
      }
      const aura = skillBalance.auraOf(p);
      if (aura) {
        p._auraBuffAcc = (p._auraBuffAcc || 0) + dt;
        if (p._auraBuffAcc >= 1) {
          p._auraBuffAcc -= 1;
          // aura.dmg was fixed at cast time (level, attribute, skill level), see castSkill.
          const dmg = Math.max(1, Math.round((aura.dmg || 0) * debuffDamageMult(p)));
          credit(this.creatures.applyMeleeArc(
            p.x + p.width / 2, p.y + p.height / 2, 1, 0, aura.radius, Math.PI * 2,
            dmg, aura.element, this.now, p.userId, null, charmerOf(p, this.now) ?? p.userId,
          ), p.userId);
        }
      }
    }
    for (const k of this._tickTraps()) kills.push(k);
    return kills.filter((k, i) => kills.findIndex((o) => o.id === k.id) === i);
  }

  // A trap springs when a creature walks within its trigger radius.
  _tickTraps() {
    if (this.traps.length === 0) return [];
    const killed = [];
    const alive = [];
    const dist = (c, t) => Math.hypot(c.x + CREATURE_SIZE / 2 - t.x, c.y + CREATURE_SIZE / 2 - t.y);
    // A wall between the trap and a creature hides it, as from any other blast centre.
    const sees = (c, t) => hasLineOfSight(this.map, t.x, t.y, c.x + CREATURE_SIZE / 2, c.y + CREATURE_SIZE / 2);
    for (const t of this.traps) {
      if (this.now >= t.expiresAt) continue;
      if (t.kind === 'tar') {
        // A tar pool slows everything standing in it until it dries.
        for (const c of this.creatures.all()) {
          if (this.mayHit(c, t.ownerId) && dist(c, t) <= t.radius && sees(c, t)) {
            applyEffect(c, CHILL, { durationMs: 600, magnitude: 0.25, sourceId: t.ownerId, now: this.now });
          }
        }
        alive.push(t);
        continue;
      }
      const near = this.creatures.all().filter((c) => this.mayHit(c, t.ownerId) && dist(c, t) <= t.triggerRadius && sees(c, t));
      if (near.length === 0) { alive.push(t); continue; }
      const owner = this.players.get(t.ownerId);
      // t.damage already carries level, attribute, element and skill level (castSkill).
      const mult = owner ? debuffDamageMult(owner) : 1;
      if (t.kind === 'bear') {
        for (const c of near) {
          applyStun(c, 4000, this.now);
          if (this.creatures.damageCreatureById(c.id, Math.max(1, Math.round(t.damage * mult)), 'physical', this.now, playerKey(t.ownerId))) {
            killed.push({ id: c.id, killerUserId: t.ownerId });
          }
        }
      } else if (t.kind === 'explosive') {
        const dmg = Math.max(1, Math.round(t.damage * mult));
        for (const id of this.creatures.applyMeleeArc(t.x, t.y, 1, 0, t.radius, Math.PI * 2, dmg, 'fire', this.now, t.ownerId, null, t.ownerId)) {
          killed.push({ id, killerUserId: t.ownerId });
        }
      }
    }
    this.traps = alive;
    return killed;
  }

  // Skills that lay something on the ground, mark enemies or heal an ally.
  _castSpecial(p, spec, targetX, targetY, damage = 0) {
    if (amber.isSealed(p, this.now)) return;
    if (spec.trap) {
      const mine = this.traps.filter((t) => t.ownerId === p.userId);
      if (mine.length >= 3) this.traps.splice(this.traps.indexOf(mine[0]), 1);
      // A trap aimed into a wall lies on the near side of it, so it can see what walks up.
      const at = this._openAim(p.x + p.width / 2, p.y + p.height / 2, targetX, targetY);
      const base = { ownerId: p.userId, x: at.x, y: at.y, kind: spec.trap, expiresAt: this.now + 60000 };
      if (spec.trap === 'bear') Object.assign(base, { triggerRadius: 60, damage });
      else if (spec.trap === 'explosive') Object.assign(base, { triggerRadius: 60, radius: 130, damage });
      else Object.assign(base, { radius: 120, expiresAt: this.now + 12000 });
      this.traps.push(base);
    }
    if (spec.mark) {
      const px = p.x + p.width / 2;
      const py = p.y + p.height / 2;
      for (const c of this.creatures.all()) {
        if (this.mayHit(c, p.userId) && Math.hypot(c.x + CREATURE_SIZE / 2 - px, c.y + CREATURE_SIZE / 2 - py) <= spec.mark.radius
            && hasLineOfSight(this.map, px, py, c.x + CREATURE_SIZE / 2, c.y + CREATURE_SIZE / 2)) {
          applyEffect(c, MARKED, { durationMs: spec.mark.ms, magnitude: spec.mark.vuln, sourceId: p.userId, now: this.now });
        }
      }
    }
    if (spec.transfuse) {
      // Life Transfusion: pay a share of your life to restore the nearest wounded ally.
      const best = this._transfuseTarget(p);
      if (best) {
        const price = Math.round(p.maxHp * spec.transfuse);
        if (p.hp > price + 1) {
          p.hp -= price;
          best.hp = best.maxHp;
        }
      }
    }
  }

  // The nearest wounded ally within reach, or null. An ally is a party-mate (a bare World with
  // no PartyManager has no notion of sides, so anyone else counts there).
  _transfuseTarget(p) {
    let best = null;
    let bestD = TRANSFUSE_RADIUS;
    for (const o of this.players.values()) {
      if (o === p || !(o.hp > 0) || !(o.hp < o.maxHp)) continue;
      if (this.parties && !this.parties.sameParty(p.userId, o.userId)) continue;
      const d = Math.hypot(o.x - p.x, o.y - p.y);
      if (d < bestD) { best = o; bestD = d; }
    }
    return best;
  }

  // Tick creatures with the live players (aggro/chase/contact damage). Death
  // resolution (respawn) now happens once for all damage sources in
  // resolveDeaths(), not here.
  // `catalogRows` (SOMET-608, S6): name -> full entity_types row, so a
  // `summon`-kind skill can hydrate its summon at resolve time -- see
  // loadCreatureTypes's own comment on rowsByName. Optional; a tick with no
  // catalog in hand simply cannot resolve a summon (same "unknown name is a
  // no-op" trade-off entity_types.vfx/auras already carry).
  tickCreatures(dt, activeKeys, catalogRows = null) {
    // `this.now` is threaded through so contact damage reads the same clock
    // every other damage site does — a shocked player must take +25% from a
    // creature's bite too, not only from weapons.
    //
    // SOMET-254: CreatureSim.tick always ends `return { killed, shots };` --
    // no early return, nothing else in its body returns -- so the `|| {
    // killed: [], shots: [] }` fallback here could never fire. Removed.
    const {
      killed: killedIds, killCredits, shots,
      attacks: creatureAttacks, impacts: creatureImpacts, telegraphs, marks,
    } = this.creatures.tick(dt, activeKeys, [...this.players.values()], this.now, catalogRows);
    this.activeMarks = this.activeMarks.filter((m) => this.now < m.expiresAt);
    if (marks && marks.length > 0) {
      for (const m of marks) this.activeMarks.push({ ...m, expiresAt: this.now + m.telegraphMs });
    }
    // SOMET-608: new telegraphs this tick are appended; expired ones are
    // dropped here (nothing periodic needs to happen while one is active,
    // unlike waves' per-second damage tick, so there is no separate
    // _tickTelegraphs -- just prune-then-append, every tick).
    this.activeTelegraphs = this.activeTelegraphs.filter((t) => this.now < t.expiresAt);
    if (telegraphs && telegraphs.length > 0) {
      for (const t of telegraphs) {
        this.activeTelegraphs.push({ ...t, expiresAt: this.now + t.telegraphMs });
      }
    }

    for (const s of shots) {
      if (this.projectiles.countByOwnerKind('creature') >= MAX_CREATURE_PROJECTILES) break;
      // Game audio slice 3: the shot is heard only if it actually spawns --
      // past the cap above, nothing leaves the creature. SOMET-610 (S7):
      // a skill-sourced shot (CreatureSim._resolveSkill's projectile
      // branch stamps `s.skillName`) plays that SKILL's own cast cue
      // instead of the creature's generic attack sound.
      pushSfxEvent(this.sfx, s.skillName
        ? creatureSkillSfx('skill_cast', s.skillName, { id: s.ownerId }, s.x, s.y)
        : creatureUse({ id: s.ownerId, type: s.ownerType }, s.x, s.y));
      this.projectiles.spawn({
        ownerId: s.ownerId,
        ownerKind: 'creature',
        ownerFaction: s.ownerFaction,
        ownerType: s.ownerType,
        x: s.x, y: s.y, nx: s.nx, ny: s.ny,
        damage: s.damage,
        originLift: s.originLift,
        // ProjectileSim reads its flight parameters off a weapon-shaped
        // object; a creature's profile supplies the same four fields.
        weapon: {
          projectile_speed: s.speed,
          projectile_radius: s.radius,
          range: s.range,
          pierce: 1,
          aoe_radius: 0,
          element: s.element,
          damage: s.damage,
          // SOMET-253 Task 6: the ability's own knockback rides along on the
          // weapon-shaped object ProjectileSim.spawn reads, same as every
          // other flight parameter here.
          knockback: s.knockback,
        },
      });
    }

    // A guard's kill has no player behind it — always null, never omitted.
    // SOMET-473: a Druid's PET is the one creature-owned kill that does have a
    // player behind it, and CreatureSim reports that in `killCredits`. Read
    // through `?? null` so every other path is byte-identical to before and a
    // sim double that predates the field still works.
    // Slice D: creature attacks ride the SAME frame keys player swings do, so
    // server.js pushes them through the same two helpers and the client draws
    // them through the same path. Defaulted to [] because several tests build
    // a CreatureSim-shaped double that predates these fields.
    return {
      kills: killedIds.map((id) => ({ id, killerUserId: (killCredits && killCredits.get(id)) ?? null })),
      attacks: creatureAttacks || [],
      impacts: creatureImpacts || [],
    };
  }

  activeWeapon(userId) {
    const p = this.players.get(userId);
    if (!p) return null;
    return activeWeaponType(p.inv, this.weapons, this.defaultWeaponId);
  }

  // SOMET-478 (T10). The requirement context is read from the DATABASE here,
  // once per equip action, rather than cached on the player object.
  //
  // Two reasons. (1) The spec's own risk table says requirements are validated
  // on equip only, never per attack -- so one read on a player-initiated
  // action is affordable, and the combat hot path is untouched. (2) A cached
  // copy would have to be invalidated by every level-up, respec, passive
  // allocation and buff-stone socket; the second one of those anybody forgets
  // is a player wearing gear they no longer qualify for, silently.
  //
  // A player with no characterId is not a real session (addPlayer's default,
  // used by pure fixtures -- server.js always passes character.id). It gets
  // the level-1 base-stat context rather than a skipped gate: falling back to
  // "no requirements" would make the gate inert for exactly the callers least
  // likely to be noticed.
  async _requirementContext(pool, characterId) {
    if (characterId == null) {
      return { level: DEFAULT_PROGRESSION.level, base: { ...DEFAULT_PROGRESSION } };
    }
    const progression = await loadProgression(pool, characterId);
    return {
      level: progression.level,
      base: {
        strength: progression.strength,
        dexterity: progression.dexterity,
        constitution: progression.constitution,
        intelligence: progression.intelligence,
        wisdom: progression.wisdom,
        charisma: progression.charisma,
      },
    };
  }

  async setEquipment(pool, userId, itemId, slot) {
    const p = this.players.get(userId);
    if (!p) return { ok: false, reason: 'no player' };
    const req = await this._requirementContext(pool, p.characterId);
    const r = await equipItem(pool, p.characterId, p.inv, this.weapons, itemId, slot, req);
    if (r.ok) this._rebuildMit(p);
    return r;
  }

  async clearEquipment(pool, userId, slot) {
    const p = this.players.get(userId);
    if (!p) return { ok: false, reason: 'no player' };
    // Refused BEFORE unequipItem's in-memory mutation, so the SOMET-77
    // ordering inside it is never entered on a refusal and there is nothing to
    // roll back. Naming B is the whole point: "unequip it first" with no
    // subject is unactionable when eight slots could be the cause.
    const req = await this._requirementContext(pool, p.characterId);
    const blockers = unequipBlockers(p.inv, this.weapons, req.base, req.level, slot);
    if (blockers.length > 0) {
      const names = blockers.map((b) => b.name).join(', ');
      return { ok: false, reason: `${names} would no longer meet its requirements` };
    }
    const r = await unequipItem(pool, p.characterId, p.inv, slot);
    if (r.ok) this._rebuildMit(p);
    return r;
  }

  // The pure, side-effect-free half of `attack`'s gating: cooldown, mana and
  // stamina. Exposed so a caller can check BEFORE spending something
  // irreversible (ammo), since an attack refused for cooldown must not have
  // already destroyed an arrow. `attack` keeps performing these same checks
  // itself — this is additive, and attack() stays correct called directly.
  // SOMET-494 added `reason`. A caller that only asks "may this fire?" reads
  // `ok` exactly as before; the reason exists because holding the mouse to
  // attack has to tell two refusals apart that used to look identical from
  // outside: `cooldown` is the normal rhythm of holding and the hold must
  // continue through it, while `resource` means the player has run out and the
  // hold must stop.
  //
  // `resource` covers mana, life AND stamina as ONE value on purpose. SOMET-472
  // AC2 requires a Cultist's life refusal to be indistinguishable from a mana
  // refusal ("or a client would have to learn a second shape"), and that
  // invariant is pinned by a test that deep-equals the two answers. Splitting
  // them here to make a prettier message would quietly break it, and nothing
  // downstream needs the distinction: every resource refusal stops the hold.
  canAttack(userId) {
    const p = this.players.get(userId);
    if (!p) return { ok: false, weapon: null, reason: 'unknown' };
    if (amber.isSealed(p, this.now)) return { ok: false, weapon: null, reason: 'amber' };
    if (p._attackCd > 0) return { ok: false, weapon: null, reason: 'cooldown' };
    // Interrupted: refused BEFORE the weapon is even resolved, so the caller
    // never spends ammo on a swing the interrupt is about to eat.
    if (!canAct(p, this.now)) return { ok: false, weapon: null, reason: 'interrupted' };
    const w = activeWeaponType(p.inv, this.weapons, this.defaultWeaponId);
    if (!w) return { ok: false, weapon: null, reason: 'unarmed' };
    if (resourceRefusal(p, w)) return { ok: false, weapon: w, reason: 'resource' };
    return { ok: true, weapon: w, reason: null };
  }

  // SOMET-528. Lay a lingering wave for this swing, if the player has one.
  //
  // THE CAP IS THE BALANCE. Waves STACK -- a deliberate product decision taken
  // with its risk stated: attackSpeedMult is itself a tree option, so a fast
  // attacker lays waves faster than they expire and wave damage would scale
  // with attack speed without bound. WAVE_MAX_STACKS is the only thing that
  // bounds it, which is why the oldest wave is DROPPED rather than the new one
  // refused: a player who keeps swinging keeps their newest ground, but never
  // holds more than the cap. Refusing the new one instead would make a fast
  // attacker's later swings silently free of effect, which reads as a bug.
  //
  // `override` ({ damage, element }) is how a melee SKILL lays the same wave: its
  // damage is a share of the skill hit instead of a share of the weapon swing.
  // Everything after that line -- the cap, the lifetime, the ticking -- is shared.
  _spawnWave(p, cx, cy, nx, ny, reach, arc, w, override = null) {
    const damage = override ? override.damage : waveTickDamage(p, w);
    if (!(damage > 0)) return;                       // no node allocated: no wave
    const mine = this.waves.filter((v) => v.ownerId === p.userId);
    if (mine.length >= WAVE_MAX_STACKS) {
      // Oldest first, so [0] is the stalest of THIS owner's waves.
      const stalest = mine[0];
      this.waves.splice(this.waves.indexOf(stalest), 1);
    }
    this.waves.push({
      ownerId: p.userId,
      x: cx, y: cy, nx, ny, reach, arc,
      damage,
      element: override ? override.element : (w.element || null),
      // A skill's `zone` effect sets its own lifetime (override.ms); a weapon swing
      // keeps the shared WAVE_DURATION_S.
      expiresAt: this.now + (override && override.ms > 0 ? override.ms : WAVE_DURATION_S * 1000),
      acc: 0,
    });
  }

  // The `summon` effect. Allies are built by the creature sim (a later change adds
  // CreatureSim.summonAllies); until a sim offers it this is a deliberate no-op, so a
  // table entry for a summon can never crash a cast.
  _applySummon(p, eff, skill, at) {
    if (this.creatures && typeof this.creatures.summonAllies === 'function') {
      this.creatures.summonAllies(p, eff, skill, at, this.now);
    }
  }

  // Resolved once a SECOND, not once a frame -- the share is authored as
  // damage-per-second, and a per-frame application would scale with tick rate
  // and be sixty times stronger on a faster server.
  //
  // The epsilon is not cosmetic and is the same one the aura needs: dt is a
  // float and ten 0.1s frames sum to 0.9999999999999999, so a bare `>=` never
  // fires on an exact-second boundary.
  _tickWaves(dt) {
    if (this.waves.length === 0) return [];
    const kills = [];
    const alive = [];
    for (const v of this.waves) {
      v.acc += dt;
      if (v.acc >= WAVE_INTERVAL_S - 1e-9) {
        const seconds = Math.max(1, Math.floor(v.acc / WAVE_INTERVAL_S + 1e-9));
        v.acc -= seconds * WAVE_INTERVAL_S;
        // The wave's OWN frozen geometry, never the owner's current facing or
        // position -- the owner may have moved, turned, respecced or died.
        const killed = this.creatures.applyMeleeArc(
          v.x, v.y, v.nx, v.ny, v.reach, v.arc,
          v.damage * seconds, v.element, this.now, v.ownerId, null, v.ownerId,
        );
        for (const id of killed) kills.push({ id, killerUserId: v.ownerId });
      }
      // Expiry is checked AFTER the tick, so a wave always gets the second it
      // was alive for rather than being dropped a frame early.
      if (this.now < v.expiresAt) alive.push(v);
    }
    this.waves = alive;
    return kills;
  }

  // Attack in the aim direction with the equipped weapon. Melee resolves an arc
  // hit against creatures + other players; projectile spawns a mana-gated
  // projectile. Returns the killed creatures (id + killer) for the caller to
  // DELETE and credit.
  attack(userId, ax, ay) {
    const p = this.players.get(userId);
    if (!p || p._attackCd > 0) return { kills: [], attacks: [], impacts: [], stoneHit: null };
    if (amber.isSealed(p, this.now)) return { kills: [], attacks: [], impacts: [], stoneHit: null };
    // Shock's interrupt. Checked alongside the cooldown and BEFORE any resource
    // is deducted or any cooldown is stamped, matching the existing rule that a
    // refused attack costs nothing: an interrupt that silently ate the mana or
    // started the cooldown would punish the player twice for one hit.
    if (!canAct(p, this.now)) return { kills: [], attacks: [], impacts: [], stoneHit: null };
    const w = activeWeaponType(p.inv, this.weapons, this.defaultWeaponId);
    if (!w) return { kills: [], attacks: [], impacts: [], stoneHit: null };

    // Both resources are checked BEFORE either is deducted, and a denied
    // attack does NOT consume the cooldown — matching mana's existing rule,
    // now covering the melee branch too (melee weapons can carry a cost).
    // resourceRefusal is the same call canAttack makes, so the pre-check that
    // guards ammo and the real check cannot disagree.
    if (resourceRefusal(p, w)) return { kills: [], attacks: [], impacts: [], stoneHit: null };

    const { nx, ny } = normalizeAim(ax, ay, p.facing);
    const cx = p.x + p.width / 2, cy = p.y + p.height / 2;
    // SOMET-326: how far up THIS attacker's body this weapon launches from,
    // in screen pixels, resolved here and carried on the wire so the client
    // never needs the weapon catalog. Computed from the attacker's own height
    // rather than a tile constant -- that substitution is the whole fix.
    // Render-only: nothing below reads it for reach, arc or line-of-sight.
    const originLift = attackLift(w, p.height);
    // The charm pacify (spec 8.2). Resolved ONCE per attack, exactly like
    // originLift above, so the melee arc, the player sweep and the spawned
    // projectile all consult one value rather than three copies of the lookup.
    // null for everyone who is not currently charmed, i.e. every attack in the
    // game today.
    const pacifiedFrom = charmerOf(p, this.now);

    // SOMET-495: this attacker's tree-granted on-hit riders ("your hits burn"),
    // resolved ONCE for the whole attack and threaded to every site the swing
    // or the shot can land — exactly like `pacifiedFrom` above, and for the
    // same reason: a shot snapshots what was true when it was fired.
    const hitStatuses = withStunRider(skillBalance.weaponHitStatuses(w, p.stats.hitStatuses || null), p.stats.rules && p.stats.rules.stunChance);
    skillBalance.noteAction(p, this.now);
    // SOMET-495: an augment stone's bonus is damage in the augment's OWN
    // element, so the tree's multiplier for THAT element applies to it. Scaled
    // once, here, rather than at each of the three sites that consume the
    // packet — the melee arc, the melee-vs-player branch and the projectile
    // snapshot — because three copies of the same multiply is how one of them
    // ends up missing it.
    const augment = w.augment
      ? {
        ...w.augment,
        // SOMET-606 (ruling Q3): the enemy-aura damage debuff lowers TOTAL
        // outgoing damage, so the bonus packet is scaled here too -- once, for
        // the same three consumers (creature arc, PvP branch, projectile).
        bonusDamage: w.augment.bonusDamage * elementDamageMult(p.stats, w.augment.element)
          * debuffDamageMult(p),
      }
      : null;

    if (w.kind === 'melee') {
      const f = facingFromInput(sign(nx), sign(ny));
      if (f) p.facing = f;
      spendResources(p, w);
      // Game audio slice 3: the swing is committed (resources spent), so it
      // is heard -- landed or not, like the attack descriptor below.
      const sfxKind = attackKindOf(w);
      pushSfxEvent(this.sfx, weaponUse(w, userId, cx, cy));
      // SOMET-520. This swing's geometry, resolved ONCE, exactly like
      // originLift and pacifiedFrom above and for a stronger reason: these two
      // numbers are read at FOUR sites below -- the creature arc scan, the
      // damage application, the player sweep, and the attack DESCRIPTOR the
      // client draws the swing from.
      //
      // The descriptor is the one that matters. If the server hit-tests a
      // widened arc while the client draws the catalog's, the swing connects
      // outside its own animation: invisible to every unit test and obvious to
      // the first human who plays it. Resolving once and passing `reach`/`arc`
      // everywhere makes that mismatch impossible rather than merely unlikely,
      // which is why w.reach and w.arc_width must not appear below this line.
      //
      // Bonuses are in PIXELS and RADIANS -- the units w.reach and w.arc_width
      // already use. A tile is 64px, so the brief's "+0.5m" is +32.
      // FLOORED (SOMET-527). The bonus is a `sum`, so a shape node can author a
      // NEGATIVE to trade reach away -- Sweep does. Without the floor, enough
      // negatives give a swing that reaches nothing at all.
      const reach = Math.max(MIN_MELEE_REACH, w.reach + (p.stats.rules.meleeReachBonus || 0))
        * (p._buffMods ? p._buffMods.reach : 1);
      // Clamped at a full turn: past 2*PI a wider arc means nothing (inArc
      // compares against cos(arc/2), and half a turn already reaches behind
      // the attacker), but an unclamped value would keep growing and read as
      // if further stacking still helped.
      // Clamped at BOTH ends (SOMET-527). The upper bound is a full turn: past
      // it a wider arc means nothing, but an unclamped value would keep growing
      // and read as if more stacking still helped. The lower bound matters more
      // -- Spearpoint narrows the arc deliberately, and a negative half-angle
      // makes inArc's `dot >= cos(arc/2)` test meaningless rather than merely
      // tight, which is a swing that behaves inexplicably rather than narrowly.
      const arc = Math.min(TAU,
        Math.max(MIN_MELEE_ARC, w.arc_width + (p.stats.rules.meleeArcBonus || 0)));
      // Queried BEFORE applyMeleeArc, which deletes whatever it kills: after
      // the fact a one-shot kill would look like a miss.
      // SOMET-286: one scan, two lists -- what the swing may damage, and what
      // it physically reached but a rule refused (guards). `blocked` feeds the
      // client's block cue ONLY; it deliberately touches neither the damage,
      // the riders, the knockback nor `hit`, so the immunity itself is exactly
      // as it was.
      const {
        hit: creatureTargets, blocked: blockedTargets,
      } = this.creatures.meleeArcScan(cx, cy, nx, ny, reach, arc, pacifiedFrom ?? userId, userId);
      // Slice C (SOMET-160): where each impact happened. Captured HERE, before
      // applyMeleeArc, for exactly the reason creatureTargets is -- a
      // one-shot kill removes the creature, and reading its position
      // afterwards would give nothing for precisely the hits that matter
      // most. The list is built from the targets already computed; this
      // exposes a fact, it does not recompute one.
      const impactAt = [];
      for (const id of creatureTargets) {
        const c = this.creatures.get(id);
        // SOMET-326: an impact is a point ON A TARGET, so its anchor is the
        // TARGET's mid-body -- deliberately not the attacker's weapon origin.
        // Where a blow lands is a fact about who was hit, not about what swung:
        // a head-origin thrown dart still connects with a creature's middle.
        // This is also the case the old tile constant got most visibly wrong --
        // 32px on a 48px creature is 67% of its height, i.e. a hit spark
        // floating at its neck.
        if (c) {
          impactAt.push({
            t: `c:${id}`, x: c.x + CREATURE_SIZE / 2, y: c.y + CREATURE_SIZE / 2,
            o: bodyLift(CREATURE_SIZE, 'middle'),
          });
          // Game audio slice 3: the blow landing, and the creature's pain, at
          // the same target-anchored point as the impact. Read here for the
          // same reason the impact is: a one-shot kill removes the creature.
          pushSfxEvent(this.sfx, weaponHit(sfxKind, w.name, c.x + CREATURE_SIZE / 2, c.y + CREATURE_SIZE / 2));
          pushSfxEvent(this.sfx, creatureHurt(c.type, c.x + CREATURE_SIZE / 2, c.y + CREATURE_SIZE / 2));
        }
      }
      // SOMET-286: the refusal cue, one per guard the swing actually reached.
      // Positioned on the GUARD, not the attacker, which is what separates it
      // on screen from the weapon's `miss` flourish (drawn at the attacker's
      // own centre, below) -- a swing at empty ground can never produce one of
      // these, and that is precisely the distinction the player was missing.
      // The aim vector rides along so the glint can face the attacker.
      const blockedAt = [];
      for (const id of blockedTargets) {
        const c = this.creatures.get(id);
        // Your own pet is skipped silently: no shield glint on your own wolf.
        if (c && c.charmOwnerUserId !== userId) {
          blockedAt.push(blockedImpact(
            id, c.x + CREATURE_SIZE / 2, c.y + CREATURE_SIZE / 2, -nx, -ny,
            bodyLift(CREATURE_SIZE, 'middle'),
          ));
        }
      }
      const killed = this.creatures.applyMeleeArc(
        cx, cy, nx, ny, reach, arc, weaponDamage(p, w), w.element, this.now, userId,
        // SOMET-332: the augment stone's bonus packet, or null. Passed rather
        // than folded into weaponDamage above so the bonus is mitigated by the
        // AUGMENT's element, not the weapon's.
        augment,
        pacifiedFrom ?? userId,
        // SOMET-495: the tree's on-hit riders, applied to every creature the
        // arc reaches, beside the element's own rider.
        hitStatuses,
      );
      // What this player's summons will attack (spec 8.2: "attacks the druid's
      // target"). The FIRST creature this swing reached, kept even if the swing
      // killed it -- CreatureSim re-validates it every tick and drops a dead
      // one, so a stale id costs one tick of nothing rather than needing a
      // second write site here.
      if (creatureTargets.length > 0) p._charmTargetId = creatureTargets[0];
      // SOMET-253 Task 9: survivors = targets minus killed. `creatureTargets`
      // was captured BEFORE applyMeleeArc ran, and applyMeleeArc deletes
      // whatever it kills -- iterating creatureTargets directly here would
      // try to shove ids no longer in the sim. Same distinction Task 6's
      // guard/hostile melee branches already draw (creatures.js: tgt.hp<=0
      // check before shoveAwayFrom), just computed as a set difference
      // instead of a single target's hp check.
      if (w.knockback > 0 && creatureTargets.length > 0) {
        const killedSet = new Set(killed);
        for (const id of creatureTargets) {
          if (killedSet.has(id)) continue;
          const c = this.creatures.get(id);
          if (!c) continue;
          // SOMET-283: shoveCreature, not the raw shoveAwayFrom -- this is the
          // site that punted both of Vale Crossing's guards off their posts.
          // A guard never targets a player and so never fights back, and
          // MIN_DAMAGE caps a starter weapon at 1 damage against its defense,
          // so this loop was a free 30px-per-swing conveyor with no leash and
          // no faction filter. A hostile is still shoved exactly as before.
          shoveCreature(this.map, cx, cy, c, w.knockback);
          c.dirty = true;
        }
      }
      let playerHits = 0;
      for (const other of this.players.values()) {
        if (other.userId === userId) continue;
        // Pacified: this swing cannot reach the player who charmed them.
        // `continue`, not a zero-damage hit, so the impact list, the knockback
        // and the client's hit cue all fall away together -- a swing that
        // sparks off a target it did no damage to reads as a bug.
        if (pacifiedFrom != null && other.userId === pacifiedFrom) continue;
        // Party friendly fire: a swing passes through a party-mate.
        if (!this.canHurtPlayer(userId, other.userId)) continue;
        const ocx = other.x + other.width / 2, ocy = other.y + other.height / 2;
        if (inArc(cx, cy, nx, ny, ocx, ocy, reach, arc, hitRadius(other))
            && hasLineOfSight(this.map, cx, cy, ocx, ocy)
            // SOMET-737: in the condition, not a zero-damage hit, for the reason
            // the pacify check above gives: no impact, no shove, no hit cue.
            && !this.pvpBlocked(p, other)) {
          applyDamageWithEffects(other, weaponDamage(p, w), w.element, effectiveMit(other),
            this.now, playerKey(userId));
          applyElementEffect(other, w.element, this.now, userId);
          // SOMET-495: the tree's riders, applied ONCE per target per swing --
          // deliberately here, next to the weapon's own element rider, and NOT
          // repeated inside the augment branch below. Two stamps on the same
          // target in the same swing are indistinguishable from one (refresh
          // semantics, and the shock window swallows the second), so a second
          // call would be noise that reads like a second effect.
          applyHitStatuses(other, hitStatuses, this.now, userId);
          // SOMET-332: the augment's bonus as a SECOND packet, mirroring the
          // creature path in applyMeleeArc. A player and a creature must take
          // the same swing identically -- an augment that only worked against
          // creatures would be a PvP balance bug nothing else would catch.
          if (augment && augment.bonusDamage > 0) {
            applyDamageWithEffects(other, augment.bonusDamage, augment.element,
              effectiveMit(other), this.now, playerKey(userId));
            applyElementEffect(other, augment.element, this.now, userId);
          }
          playerHits++;
          // Same list as the creature impacts above -- a player hit and a
          // creature hit are one event kind, distinguished only by the id
          // prefix, so the client draws them through one path.
          // Same target-anchored rule as the creature impacts above, read off
          // this player's own box rather than a shared constant.
          impactAt.push({ t: `p:${other.userId}`, x: ocx, y: ocy, o: bodyLift(other.height, 'middle') });
          pushSfxEvent(this.sfx, weaponHit(sfxKind, w.name, ocx, ocy)); // game audio slice 3
          // Survivors only -- a player at <=0 hp is picked up by
          // resolveDeaths() and respawned elsewhere; shoving first would move
          // a position respawn is about to overwrite anyway. Written straight
          // onto other.x/other.y via shoveAwayFrom, the same
          // server-authoritative assignment the portal bounce and Task 6's
          // creature-side knockback already use -- never resolveMove.
          if (other.hp > 0 && w.knockback > 0) {
            shoveAwayFrom(this.map, cx, cy, other, w.knockback);
          }
        }
      }
      applyAttackCooldown(p, w);
      const landed = creatureTargets.length > 0 || playerHits > 0;
      // Magic Stones (SOMET-245) Task 7: a socketed SPELL stone gains XP the
      // instant its swing actually connects with something -- landed is the
      // exact same fact the descriptor's own `hit` field below already
      // computes, just also gating the award. `w.stoneItemId` is set only
      // when activeWeaponType (items.js) actually merged a spell stone's
      // fields onto this weapon (never for a bare weapon, never for a buff
      // stone, whose element is null and never reaches that merge branch) --
      // see items.js's activeWeaponType for where this field comes from.
      // One award per landed swing, not one per target it happened to hit:
      // the brief calls this "on a landed spell-stone hit," and a swing is
      // the unit of "a hit" from the player's perspective (matches the
      // descriptor's own single boolean `hit`, not a per-target count).
      const stoneHit = (w.stoneItemId != null && landed) ? { stoneItemId: w.stoneItemId } : null;

      // SOMET-528. The lingering wave: this swing keeps damaging the ground it
      // swept for WAVE_DURATION_S.
      //
      // EVERYTHING IS FROZEN HERE, at swing time -- origin, aim, reach, arc,
      // damage, element -- for the same reason a projectile snapshots its
      // damage at launch: the wave is already in the world, and turning,
      // walking away or respeccing must not move it, resize it or restrengthen
      // it. `reach` and `arc` are the SAME resolved values the hit-test and the
      // descriptor used, so the wave covers exactly the ground the swing did.
      this._spawnWave(p, cx, cy, nx, ny, reach, arc, w);
      // The descriptor exposes facts this method already computed — the aim
      // vector, the attacker's centre, the catalog's reach/arc. Nothing here
      // is derived, and the effect NAME is resolved on this side so the
      // client never needs the weapon catalog to draw the swing.
      return {
        // The attacker credited for every kill this swing made — attack()
        // is the one channel where the killer is simply the method's own
        // argument, no effect-sourceId or projectile-ownerId lookup needed.
        kills: killed.map((id) => ({ id, killerUserId: userId })),
        attacks: [{
          a: `p:${userId}`,
          // Slice B: the moment depends on whether the swing connected. The
          // server already knows (`landed`), so it resolves one name and the
          // client never decides -- a whiff plays the weapon's `miss` effect
          // instead of its `attack` one, which is what stops an empty swing
          // reading as a dropped input.
          v: resolveEffectName(w, momentForAttack(landed)),
          x: cx, y: cy,
          nx, ny,
          // SOMET-326: the vertical render anchor, in screen pixels up from
          // this attacker's feet. See attackOrigin.js for why a resolved
          // number travels rather than the authored origin NAME.
          o: originLift,
          reach, arc,
          hit: landed,
        }],
        // Slice C: exactly the targets this swing damaged, each with the
        // resolved impact effect and the weapon's element for tinting. An
        // empty swing carries an EMPTY list, and server.js omits the key from
        // the frame entirely -- the same treatment detonations already get,
        // so a quiet tick costs no bytes.
        // SOMET-286: blocks are appended to the SAME list rather than given
        // their own frame key -- see vfx.js's blockedImpact. They carry no
        // `v`/`el`: the client draws them from a built-in def, so a missing or
        // renamed vfx_effects row cannot silently take the cue away again.
        impacts: [
          ...impactAt.map((i) => ({
            ...i,
            v: resolveEffectName(w, 'impact'),
            el: w.element || null,
          })),
          ...blockedAt,
        ],
        stoneHit,
      };
    }

    // projectile
    const f = facingFromInput(sign(nx), sign(ny));
    if (f) p.facing = f;
    // SOMET-521: spent ONCE, for the whole volley, and deliberately left above
    // the loop below. A volley that charged per projectile would make Volley a
    // DOWNGRADE -- three shots for three times the mana -- and moving the spawn
    // into a loop is exactly the edit that sweeps the cost in with it.
    // applyAttackCooldown is likewise called once, after the loop. Ammo is
    // spent by server.js before attack() runs, so one shot costs one arrow
    // however many projectiles leave the bow.
    spendResources(p, w);
    // Game audio slice 3: one fire sound per volley, like the one cost above.
    // `w` (not shotWeapon) is the weapon as equipped, stone fields included,
    // which is what attackKindOf keys on.
    pushSfxEvent(this.sfx, weaponUse(w, userId, cx, cy));

    // SOMET-521. This volley's weapon, adjusted by the tree's projectile rules.
    // Built ONCE and shared by every shot: `w` is the shared in-memory catalog
    // row, so it is spread rather than mutated -- writing to it would leak one
    // player's tree onto every other player's weapon (the same reason the
    // augment packet is spread).
    //
    // pierce is adjusted BEFORE spawn's merged-state clamp, which is the
    // correct side: a contact detonator still collapses to 1, so pierceBonus
    // cannot hand an AoE shot the pierce that item_types_aoe_pierce_check
    // exists to forbid. A max_range shot keeps the bonus, because that shot is
    // DEFINED by flying through what it meets.
    const shotRules = p.stats.rules;
    const speedMult = shotRules.projectileSpeedMult > 0 ? shotRules.projectileSpeedMult : 1;
    const pierceBonus = Math.max(0, Math.floor(shotRules.pierceBonus || 0));
    const shotWeapon = {
      ...(augment === null ? w : { ...w, augment }),
      projectile_speed: w.projectile_speed * speedMult,
      pierce: w.pierce + pierceBonus,
      range: w.range + (p._buffMods ? p._buffMods.range : 0),
    };

    // 1 + the tree's extra shots, fanned symmetrically about the aim vector so
    // three projectiles are centre/left/right rather than three on one line.
    const extraShots = Math.max(0, Math.floor(shotRules.projectileCount || 0));
    const shots = 1 + extraShots;
    for (let i = 0; i < shots; i += 1) {
      // Symmetric about 0: a single shot gets offset 0 and flies exactly where
      // it was aimed, so an unallocated player's shot is byte-identical to
      // before this ticket.
      const offset = (i - (shots - 1) / 2) * PROJECTILE_FAN_RAD;
      const cosO = Math.cos(offset);
      const sinO = Math.sin(offset);
      const fnx = nx * cosO - ny * sinO;
      const fny = nx * sinO + ny * cosO;
      this.projectiles.spawn({
      ownerId: userId, x: cx, y: cy, nx: fnx, ny: fny,
      // SOMET-495: the weapon with its augment packet already scaled by the
      // tree's per-element multiplier (see `augment` above). Spread rather than
      // mutated -- `w` is the shared in-memory catalog row, and writing to it
      // would leak one player's tree onto every other player's weapon.
      weapon: shotWeapon,
      damage: weaponDamage(p, w),
      // SOMET-495: the tree's on-hit riders, snapshotted at LAUNCH for the same
      // reason `damage` and `pacifiedFrom` are -- a respec mid-flight must not
      // change a shot already in the air.
      hitStatuses,
      // Snapshotted at launch for the same reason `damage` is, and for one
      // more: the shooter can be dead or out of view before this lands, so
      // there would be no body left to measure against later.
      originLift,
      // SOMET-343: the ammunition this shot consumed. server.js has already
      // spent it by the time attack() runs; this is the catalog row, so an
      // explosive arrow can make an ordinary bow detonate. null when the
      // weapon needs no ammo (staves, darts) or the row is missing from the
      // in-memory catalog.
      ammo: w.ammo_type_id != null ? (this.weapons.get(w.ammo_type_id) || null) : null,
      // The pacify travels WITH the shot rather than being re-read on impact:
      // the charm can lapse mid-flight, and an arrow loosed while pacified must
      // not become lethal to the charmer because it took 300ms to arrive.
      pacifiedFrom,
      // SOMET-737: same idea. A shot loosed from inside a village stays harmless
      // to players even if the shooter steps out while it flies.
      fromVillage: this.inVillage(p),
      });
    }
    applyAttackCooldown(p, w);
    // Projectiles already render as a moving dot; their trail effects are
    // slice D, so slice A emits no descriptor for them. A projectile never
    // kills on the SAME tick it is fired — any kill it eventually scores is
    // reported later, by tickProjectiles, credited to `p.ownerId` (this
    // userId) rather than whoever is attacking when it lands. Stone XP for a
    // spawned spell projectile follows the identical rule: `stoneHit` here
    // is always null (nothing has landed yet) -- if `w.stoneItemId` is set,
    // ProjectileSim.spawn (below) reads it straight off `w` and carries it
    // on the projectile so tickProjectiles' own step() can award XP at the
    // actual moment of impact, not at the moment of firing.
    return { kills: [], attacks: [], impacts: [], stoneHit: null };
  }

  castSkill(userId, skillId, targetX, targetY, ax, ay) {
    const p = this.players.get(userId);
    if (!p) return { ok: false, kills: [] };
    if (amber.isSealed(p, this.now)) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'amber', error: 'Sealed in amber' };
    }
    // The dead do not cast, and neither does anyone stunned, silenced or shock-interrupted:
    // the same canAct gate a weapon attack passes. Refused before anything is spent.
    if (p.hp <= 0 || !canAct(p, this.now)) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: p.hp <= 0 ? 'dead' : 'interrupted' };
    }
    const skill = getSkillById(skillId);
    // A skill must be LEARNED. ownedGems is the server's record of what this character
    // bought (loaded at join); a player without it loaded (a test, a failed read) is not
    // locked out, so a database hiccup cannot take every skill away.
    if (skill && p.ownedGems instanceof Set && !p.ownedGems.has(skill.id)) {
      return { ok: false, kills: [], reason: 'not_learned', error: 'You have not learned that skill' };
    }
    if (!skill) return { ok: false, kills: [] };

    // Weapon and Stat requirements verification for Skill Gems
    let equippedWeapon = null;
    if (p.inv && p.inv.equipment && typeof p.inv.equipment.main_hand === 'object' && p.inv.equipment.main_hand !== null) {
      equippedWeapon = p.inv.equipment.main_hand;
    } else {
      equippedWeapon = activeWeaponType(p.inv, this.weapons, this.defaultWeaponId);
    }
    // Story gates: enforced once the player's completed quests are loaded (join);
    // until then the check stays level/attribute/weapon only.
    const gemCtx = p._completedQuests ? { completedQuests: p._completedQuests, questTitles: p._questTitles || null } : null;
    const req = checkGemRequirements(skill, p.stats, equippedWeapon, gemCtx);
    if (!req.weaponOk) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'weapon_mismatch', error: req.errors[0] };
    }
    if (!req.ok) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'requirements_unmet', error: req.message || req.errors[0] };
    }

    // Druid forms: a form skill needs its own form (see skillSynergy.formGate).
    // A Druid does not have to press the form button first: a skill of another form changes the shape
    // as part of the cast (decided here, done only once the cast is paid for, below). A SPELL cast
    // while shapeshifted keeps the shape and is cast at FORM_SPELL_MULT of its power (skillSynergy).
    let pendingShift = null;
    const formBlock = skillSynergy.formGate(skill, skillBalance.activeForm(p));
    if (formBlock) {
      const shift = skillSynergy.autoShiftFor(skill, skillBalance.activeForm(p));
      const formId = shift && shift.to ? skillSynergy.FORM_SKILL_IDS[shift.to] : null;
      const owned = !formId || !(p.ownedGems instanceof Set) || p.ownedGems.has(formId);
      if (!shift || (formId && (!getSkillById(formId) || !owned))) {
        p._channelSkillId = null;
        p._channelTicks = 0;
        return { ok: false, kills: [], reason: formBlock.reason, error: formBlock.error };
      }
      pendingShift = shift;
    }

    // The aimed point is held to the skill's range (the client clamps the same way, so an
    // honest cast is untouched). A range-less melee / spell takes the client's own default.
    const maxRange = Number(skill.range) || (skill.type === 'melee' ? 55 : (skill.type === 'buff' ? 0 : 220));
    if (maxRange > 0 && Number.isFinite(targetX) && Number.isFinite(targetY)) {
      const ox = p.x + p.width / 2, oy = p.y + p.height / 2;
      const d = Math.hypot(targetX - ox, targetY - oy);
      const limit = maxRange + TARGET_RANGE_SLACK_PX;
      if (d > limit) {
        targetX = ox + ((targetX - ox) * limit) / d;
        targetY = oy + ((targetY - oy) * limit) / d;
      }
    }

    // Channeled skills: continuous ticks ramp the intensity. Only worked out here; it is
    // RECORDED once the cast is accepted, so refused (cooling down) casts ramp nothing.
    let channelStack = 0;
    let channelTicks = 0;
    if (skill.channeled) {
      if (p._channelSkillId === skill.id && (this.now - (p._lastChannelAt || 0)) <= 600) {
        channelTicks = (p._channelTicks || 0) + 1;
      }
      channelStack = Math.min(8, Math.floor(channelTicks / 2));
    }

    // Calculate resource cost (ramping for channeled skills)
    // An HP cost is a PERCENT of max life (costPct, set by the catalog): a flat
    // 70 HP was ruinous at level 30 and nothing at level 90.
    const baseCost = skill.costType === 'hp' && skill.costPct
      ? ((Number(skill.cost) || 0) > 0 ? Math.max(1, Math.round((p.maxHp || 100) * Number(skill.cost) / 100)) : 0)
      : (Number(skill.cost) || 0);
    let cost = baseCost;
    if (skill.channeled && channelStack > 0) {
      let maxPool = 100;
      if (skill.costType === 'mana') maxPool = p.maxMana || 100;
      else if (skill.costType === 'stamina') maxPool = p.maxStamina || 100;
      else if (skill.costType === 'hp') maxPool = p.maxHp || 100;

      const costMult = 1 + channelStack * 0.35;
      const poolDrain = (maxPool * (channelStack * 0.0125)) / 4;
      cost = Math.max(1, Math.round(baseCost * costMult + poolDrain));
    }

    // A life-cost skill takes the passive tree's lifeCostMultiplier (Cultist
    // start node, Bloodflow, Sanguine Rite, Blood Pact). Applied after the
    // channel ramp so a channelled skill is discounted per tick too.
    if (skill.costType === 'hp') cost = skillLifeCostFor(cost, p.stats.lifeCostMultiplier);
    // The tree's mana / stamina cost nodes. Rounded up and never below 1 for a
    // skill that costs anything, so a stack of discounts cannot make it free.
    const costRules = p.stats.rules || {};
    const costMultOfType = { mana: costRules.manaCostMult, stamina: costRules.staminaCostMult };
    const costMult = Number(costMultOfType[skill.costType]) > 0 ? Number(costMultOfType[skill.costType]) : 1;
    if (cost > 0 && costMult !== 1) cost = Math.max(1, Math.ceil(cost * costMult));

    // Check resources on player
    if (skill.costType === 'mana' && p.mana < cost) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'mana' };
    }
    if (skill.costType === 'stamina' && p.stamina < cost) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'stamina' };
    }
    if (skill.costType === 'hp' && p.hp <= cost) {
      p._channelSkillId = null;
      p._channelTicks = 0;
      return { ok: false, kills: [], reason: 'hp' };
    }

    // Life Transfusion with nobody to give it to, or too little life to give, costs nothing:
    // no life, no cooldown. ('requirements_unmet' is a refusal the player is told about.)
    const transfuse = skill.type === 'buff' && skillBalance.BUFFS[skill.id] && skillBalance.BUFFS[skill.id].transfuse;
    if (transfuse) {
      let error = null;
      if (!this._transfuseTarget(p)) error = 'No wounded ally nearby';
      else if (p.hp - cost <= Math.round(p.maxHp * transfuse) + 1) error = 'Not enough life to transfuse';
      if (error) return { ok: false, kills: [], reason: 'requirements_unmet', error };
    }

    // The cooldown lives here too: the client's timer is a courtesy, not the rule.
    // Taken only once the cast is affordable, so a refused cast never locks the skill.
    if (!skillBalance.takeCooldown(p, skill, this.now)) {
      return { ok: false, kills: [], reason: 'cooldown' };
    }
    p._channelSkillId = skill.channeled ? skill.id : null;
    p._channelTicks = channelTicks;
    if (skill.channeled) p._lastChannelAt = this.now;

    // The conditional damage nodes read the pools as they were BEFORE this cast paid
    // for itself: "mana nearly full" must not be defeated by the cast's own cost.
    const hpFractionBefore = p.maxHp > 0 ? p.hp / p.maxHp : 1;
    const manaFractionBefore = p.maxMana > 0 ? p.mana / p.maxMana : 0;
    // Deduct resource
    if (skill.costType === 'mana') p.mana = Math.max(0, p.mana - cost);
    else if (skill.costType === 'stamina') p.stamina = Math.max(0, p.stamina - cost);
    else if (skill.costType === 'hp') p.hp = Math.max(1, p.hp - cost);

    const px = p.x + p.width / 2;
    const py = p.y + p.height / 2;

    // A skill grows with its class's MAIN attribute (Druid CHA, Archer DEX, Monk
    // WIS, Cultist CON, Warrior STR, Mage INT) -- see skillStatMult.
    const baseMult = skillBalance.skillStatMult(p.stats, skill);
    const element = skillBalance.skillElementOf(skill);
    const elemMult = skillBalance.skillElementMult(p.stats, element);
    
    // Resolve base damage and hit counts (e.g. Barrage deals individual damage per arrow)
    // Skill damage = the skill's own base + a share of the EQUIPPED weapon's damage.
    // Read per cast, so changing or removing the weapon changes the next hit; with
    // nothing in the main hand the weapon share is 0 (activeWeaponType would hand
    // back the default fists row, which must not count).
    const mainHand = p.inv && p.inv.equipment ? (activeEquippedId(p.inv, 'main_hand') || null) : null;
    const weaponDmg = mainHand && equippedWeapon ? Number(equippedWeapon.damage) || 0 : 0;
    const { base: baseDamage, hits: hitCount } = skillBalance.skillHitDamage(skill, weaponDmg);

    const intensityMult = skill.channeled ? (1 + channelStack * 0.15) : 1;
    const isSpell = skill.type === 'magic' || skill.type === 'debuff';
    const critMult = skill.type === 'buff' ? 1 : skillBalance.rollCrit(p, { spell: isSpell });
    const spellMult = isSpell ? skillBalance.takeSpellMult(p) * skillSynergy.formSpellMult(skill, skillBalance.activeForm(p)) : 1;
    if (skill.type !== 'buff') skillBalance.noteAction(p, this.now);
    // The tree's shape rules reach skills too, not only the equipped weapon's swing:
    // a wide-arc node's price (meleeDamageMult) is paid by melee skills as well,
    // so a skill is not a way round the trade.
    const rules = p.stats.rules || {};
    const shape = skill.type === 'melee' ? (rules.meleeDamageMult || 1) : 1;
    // The skill-damage nodes: the skill's own attribute, the flat multiplier, and
    // the two conditional ones (badly wounded / mana nearly full).
    const attrRule = skillBalance.skillAttributeDamageBonus(p.stats, skill);
    const lowLife = hpFractionBefore < 0.35 ? (rules.lowLifeDamage || 0) : 0;
    const fullMana = manaFractionBefore >= 0.8 ? (rules.fullManaDamage || 0) : 0;
    // Paid skill levels (services/skillLeveling.js): +1% power per level bought.
    const skillLevel = (p.skillLevels && p.skillLevels.get(skill.id)) || 0;
    // Extra spell levels from gear (a `spellLevelBonus` affix) stack on top of the paid level, spells only.
    const spellBonus = skill.type === 'magic' ? Math.max(0, Math.floor(rules.spellLevelBonus || 0)) : 0;
    const levelMult = skillLeveling.powerMultiplier(skillLevel) * skillLeveling.bonusLevelMultiplier(spellBonus);
    if (pendingShift) {
      // Out of the old shape, into the one this skill needs (or back to human for a spell). The
      // shift is free: the cast itself has been paid for.
      for (const [id, bf] of [...(p.buffs || [])]) {
        if (bf.fx && bf.fx.form) skillBalance.removeBuff(p, id, { swapping: !!pendingShift.to });
      }
      if (pendingShift.to) {
        const formId = skillSynergy.FORM_SKILL_IDS[pendingShift.to];
        const formLvl = (p.skillLevels && p.skillLevels.get(formId)) || 0;
        skillBalance.castBuff(p, getSkillById(formId), this.now, skillLeveling.powerMultiplier(formLvl));
      }
    }
    const nodeMult = (1 + attrRule) * (rules.skillDamageMult || 1) * (1 + lowLife) * (1 + fullMana) * levelMult;
    // Every hit a skill lands carries the tree's on-hit statuses (Pyromancy's burn,
    // Cryomancy's chill, ...) and the stun rider. Spells used to carry NONE of
    // them -- only melee arcs and weapon shots did -- so a Mage's elemental
    // keystones never applied their status to a spell.
    const skillHitStatuses = withStunRider(p.stats.hitStatuses || null, rules.stunChance);
    // Synergies (skillSynergy.js): a primer cast earlier, or a chain of different
    // skills, multiplies this cast. Only once the cast is certain to happen.
    const syn = skillSynergy.onCast(p, skill, this.now);
    const damage = Math.max(2, Math.round(baseDamage * baseMult * elemMult * shape * nodeMult * debuffDamageMult(p) * intensityMult * critMult * spellMult * syn.mult));

    const kills = [];
    const pacifiedFrom = charmerOf(p, this.now);
    // SOMET-592 (I3): every creature this cast damaged, snapshotted BEFORE
    // the damage (a kill removes it from the sim), and, for a radial AoE,
    // the blast centre. Turned into `hit`/`hurt` sound events at the end.
    const struck = [];
    let aoeCentre = null;
    const strike = (c) => ({
      id: c.id, type: c.type, x: c.x + CREATURE_SIZE / 2, y: c.y + CREATURE_SIZE / 2,
    });

    // The skill's table effects (seeds/data/skillEffects.js): stuns, roots, DOTs,
    // dashes... `begin` runs the ones that happen BEFORE the blow (a dash moves the
    // caster; it replaced the old id-substring blink code, so there is one source).
    // px/py above stay the caster's centre at the moment of the cast.
    const fxc = skillEffectsApply.begin(this, p, skill, {
      damage, hits: hitCount, element, userId, px, py, targetX, targetY, ax, ay, manaFractionBefore,
    });
    const pierceOpts = fxc.pierce ? { pierce: fxc.pierce } : null;
    let dealtTotal = 0;   // nominal damage dealt, for lifesteal
    let area = null;      // the area the cast covered, for zone and echo

    if (skill.type === 'melee') {
      const { nx, ny } = normalizeAim(ax, ay, p.facing);
      const isSpin = skill.channeled || skill.id.includes('whirlwind') || skill.id.includes('spin') || skill.id.includes('crane');
      const reachScale = (skill.channeled && channelStack > 0) ? (1 + channelStack * 0.04) : 1;
      // The tree's reach and arc nodes apply to a melee SKILL exactly as they do to
      // the weapon swing -- same pixels, same radians, same floors -- so Cleaving
      // Reach lengthens Crushing Blow and Sweep widens it.
      const baseReach = isSpin ? 120 : Math.max(90, (Number(skill.range) || 90) * 1.3);
      const reach = Math.max(MIN_MELEE_REACH, baseReach + (rules.meleeReachBonus || 0)) * reachScale
        * (p._buffMods ? p._buffMods.reach : 1);
      const arc = Math.min(TAU, Math.max(MIN_MELEE_ARC,
        (isSpin ? TAU : Math.PI * 0.75) + (rules.meleeArcBonus || 0)));
      // The same target set applyMeleeArc resolves, read before it can
      // remove a kill.
      // Flowing Strike strikes THROUGH: its dash is longer than its reach, so a blow from the
      // departure point misses what it passes. It hits all around the middle of the path instead.
      const endX = p.x + p.width / 2, endY = p.y + p.height / 2;
      const through = skill.id === 'mnk_flowing_strike' && (endX !== px || endY !== py);
      const hx = through ? (px + endX) / 2 : px;
      const hy = through ? (py + endY) / 2 : py;
      const swing = through ? TAU : arc;
      const arcExclude = pacifiedFrom ?? userId;
      for (const id of this.creatures.meleeArcTargets(hx, hy, nx, ny, reach, swing, arcExclude, userId)) {
        const c = this.creatures.get(id);
        if (c) struck.push(strike(c));
      }
      // Execute / conditional bonuses and armor pierce are decided per target.
      const meleeOpts = (fxc.perTarget || fxc.pierce)
        ? { damageMult: (c) => fxc.damageMult(c), pierce: fxc.pierce } : null;
      for (let h = 0; h < hitCount; h++) {
        const killed = this.creatures.applyMeleeArc(
          hx, hy, nx, ny, reach, swing, damage, element, this.now + h * 40, userId,
          null, arcExclude, skillHitStatuses, meleeOpts
        );
        for (const kid of killed) {
          if (!kills.some(k => k.id === kid)) kills.push({ id: kid, killerUserId: userId });
        }
      }
      dealtTotal += damage * hitCount * struck.length;
      area = { x: hx, y: hy, radius: reach };
      // Enemy players in the same arc (party-mates are skipped inside).
      dealtTotal += this._skillHitPlayers(p, hx, hy, (ox, oy, o) => inArc(hx, hy, nx, ny, ox, oy, reach, swing, hitRadius(o)),
        hitCount, damage, element, skillHitStatuses, pacifiedFrom, fxc);
      // The lingering wave (Afterimage): a melee skill leaves the ground it swept
      // burning for a short while, like the weapon swing does. A channel is
      // excluded -- it casts every 200ms and would only churn the wave cap.
      if (!skill.channeled && rules.meleeWaveShare > 0) {
        this._spawnWave(p, hx, hy, nx, ny, reach, swing, null, {
          damage: damage * rules.meleeWaveShare, element,
        });
      }
      // Leech needs something to leech from: a miss heals nothing.
      if (dealtTotal > 0) p.hp = Math.min(p.maxHp || 100, p.hp + skillBalance.leechHeal(p, skill, damage));
    } else if (skill.type === 'magic' || skill.type === 'debuff') {
      // "+N projectiles" cannot spawn a projectile for an instant skill, so for a
      // skill that is fired (skill.projectile) it is N more hits of the same size.
      const volleyHits = hitCount + (skill.projectile ? Math.max(0, Math.floor(rules.projectileCount || 0)) : 0);
      const aoeScale = (skill.channeled && channelStack > 0) ? (1 + channelStack * 0.04) : 1;
      const aoeRadius = Math.max(90, (Number(skill.radius) || 80) * 1.5) * aoeScale * (rules.aoeRadiusMult > 0 ? rules.aoeRadiusMult : 1);
      const isBarrage = skill.id === 'arc_barrage';
      const isBeam = skill.id.includes('beam') || skill.id.includes('ray');
      const isDirectionalShotgun = isBarrage || isBeam || skill.id.includes('multishot') || skill.id.includes('split_shot') || skill.id.includes('aimed_shot') || skill.id.includes('piercing');
      const isCasterCentered = skill.id === 'mag_frost_nova' || skill.id.includes('frost_nova') || skill.id === 'dru_cyclone' || skill.id.includes('cyclone');

      if (isDirectionalShotgun) {
        // Shotgun cone / beam effect: all enemies in the cone or directly in front of the player take hits
        const { nx, ny } = normalizeAim(ax, ay, p.facing);
        const aimAngle = Math.atan2(ny, nx);
        const maxRange = Math.max(120, Number(skill.range) || 440);

        for (const c of this.creatures.all()) {
          if (!this.mayHit(c, userId, pacifiedFrom)) continue;
          const cx = c.x + CREATURE_SIZE / 2;
          const cy = c.y + CREATURE_SIZE / 2;
          const tdx = cx - px;
          const tdy = cy - py;
          const dist = Math.hypot(tdx, tdy);

          if (dist <= maxRange) {
            const angleToTarget = Math.atan2(tdy, tdx);
            let angleDiff = Math.abs(angleToTarget - aimAngle);
            if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;

            // In cone (within +/- 40 deg) OR point-blank in front of caster (dist <= 85)
            if ((angleDiff <= 0.70 || dist <= 85) && hasLineOfSight(this.map, px, py, cx, cy)) {
              struck.push(strike(c));
              let diedHere = false;
              const hitDamage = damage * fxc.damageMult(c);
              dealtTotal += hitDamage * volleyHits;
              for (let h = 0; h < volleyHits; h++) {
                const died = this.creatures.damageCreatureById(c.id, hitDamage, element, this.now + h * 30, playerKey(userId), pierceOpts);
                if (died && !kills.some(k => k.id === c.id)) {
                  kills.push({ id: c.id, killerUserId: userId });
                  diedHere = true;
                  break;
                }
              }
              if (!diedHere) {
                if (!c.bossTier) applyElementEffect(c, element, this.now, userId); // bosses keep their control immunity
                applyHitStatuses(c, skillHitStatuses, this.now, userId);
              }
            }
          }
        }
        area = { x: px, y: py, radius: maxRange };
        // The same cone, for enemy players.
        dealtTotal += this._skillHitPlayers(p, px, py, (ox, oy) => {
          const tdx = ox - px, tdy = oy - py;
          const dist = Math.hypot(tdx, tdy);
          if (dist > maxRange) return false;
          let angleDiff = Math.abs(Math.atan2(tdy, tdx) - aimAngle);
          if (angleDiff > Math.PI) angleDiff = 2 * Math.PI - angleDiff;
          return angleDiff <= 0.70 || dist <= 85;
        }, volleyHits, damage, element, skillHitStatuses, pacifiedFrom, fxc);
      } else {
        // Radial spells, Frost Nova / Cyclone (centered on caster px, py), Rain of Arrows, and targeted AoEs
        // A blast aimed into a wall goes off on the near side of it: the centre is what the
        // line of sight below is measured from.
        const blast = isCasterCentered ? { x: px, y: py } : this._openAim(px, py, targetX, targetY);
        const aoeCenterX = blast.x;
        const aoeCenterY = blast.y;
        aoeCentre = { x: aoeCenterX, y: aoeCenterY };

        for (let h = 0; h < volleyHits; h++) {
          for (const c of this.creatures.all()) {
            if (!this.mayHit(c, userId, pacifiedFrom)) continue;
            const cx = c.x + CREATURE_SIZE / 2;
            const cy = c.y + CREATURE_SIZE / 2;
            const dist = Math.hypot(cx - aoeCenterX, cy - aoeCenterY);
            if (dist <= aoeRadius && hasLineOfSight(this.map, aoeCenterX, aoeCenterY, cx, cy)) {
              if (!struck.some((x) => x.id === c.id)) struck.push(strike(c));
              const hitDamage = damage * fxc.damageMult(c);
              dealtTotal += hitDamage;
              const died = this.creatures.damageCreatureById(c.id, hitDamage, element, this.now + h * 40, playerKey(userId), pierceOpts);
              if (died && !kills.some(k => k.id === c.id)) {
                kills.push({ id: c.id, killerUserId: userId });
              } else if (!died && h === 0) {
                if (!c.bossTier) applyElementEffect(c, element, this.now, userId); // bosses keep their control immunity
                applyHitStatuses(c, skillHitStatuses, this.now, userId);
              }
            }
          }
        }
        // The same blast, for enemy players. The line of sight runs from the
        // blast centre (a wall between the blast and the victim shields them).
        area = { x: aoeCenterX, y: aoeCenterY, radius: aoeRadius };
        dealtTotal += this._skillHitPlayers(p, aoeCenterX, aoeCenterY,
          (ox, oy) => Math.hypot(ox - aoeCenterX, oy - aoeCenterY) <= aoeRadius,
          volleyHits, damage, element, skillHitStatuses, pacifiedFrom, fxc);
      }

      if (dealtTotal > 0) p.hp = Math.min(p.maxHp || 100, p.hp + skillBalance.leechHeal(p, skill, damage));
    } else if (skill.type === 'buff') {
      // What a buff does is data (skillBalance.BUFFS); a buff skill with no entry
      // only registers a marker.
      if (!skillBalance.castUnknownBuff(p, skill, this.now)) {
        const special = skillBalance.castBuff(p, skill, this.now, levelMult);
        // A trap or an aura hurts like a damaging skill of the same level and cooldown:
        // the same curve, weapon share, attribute, element and tree / skill-level multipliers.
        const power = (el) => baseDamage * baseMult * skillBalance.skillElementMult(p.stats, el) * nodeMult;
        const running = p.buffs && p.buffs.get(skill.id);
        const aura = running && running.fx && running.fx.aura;
        // An aura's cast budget is spread over the seconds it burns.
        if (aura) running.fx.aura = { ...aura, dmg: (power(aura.element) * skillBalance.AURA_DAMAGE_SCALE) / (running.durationMs / 1000) };
        if (special) {
          const trapElement = special.trap === 'explosive' ? 'fire' : element;
          this._castSpecial(p, special, targetX, targetY, special.trap ? Math.round(power(trapElement) * skillBalance.TRAP_DAMAGE_SCALE) : 0);
        }
      }
    }

    // The skill's table effects, now that the blows have landed: statuses on the
    // creatures that survived them, then the once-per-cast ones (chain, zone, echo,
    // taunt, lifesteal, selfheal, mana, summon). Buffs have none in the table.
    if (skill.type !== 'buff' && fxc.hasAny) {
      const origin = aoeCentre || { x: px, y: py };
      for (const s of struck) {
        const c = this.creatures.get(s.id);
        if (c && c.hp > 0) fxc.onCreature(c, origin);
      }
      fxc.finish({ struck, kills, shape: area, dealtTotal });
    }

    // Game audio slice 3: a cast that got this far happened; heard at the
    // caster's position when it began (px/py, before any blink moved them).
    // killHeal: each creature this cast killed restores a share of max life.
    const killHeal = Number(rules.killHeal) || 0;
    if (killHeal > 0 && kills.length > 0) {
      p.hp = Math.min(p.maxHp || 100, p.hp + (p.maxHp || 100) * killHeal * kills.length);
    }
    // The network cast event (MulticastCastSkill): who cast what, from where,
    // at what. Emitted for EVERY successful cast -- buffs and misses included --
    // because the caster's own client draws its visual locally on input, and
    // this is the only way anyone else learns the skill happened. The server
    // sends it to every client whose area of interest covers the caster or the
    // target point (server.js), and each client spawns the VFX locally.
    {
      const aim = normalizeAim(ax, ay, p.facing);
      this.casts.push({ s: skill.id, by: userId, x: px, y: py, tx: targetX, ty: targetY, nx: aim.nx, ny: aim.ny });
      if (this.casts.length > 64) this.casts.shift(); // bounded like attacks/sfx
    }
    pushSfxEvent(this.sfx, skillUse(skill, userId, px, py));
    // SOMET-592 (I3): the landing and the victims' pain, after the cast's own
    // `use`. A radial AoE is ONE `hit` at its centre (the detonation rule); a
    // melee arc or cone is one `hit` per landed target. A creature that died
    // already has its `death` (CreatureSim._removeKilled), so it gets no
    // `hurt` too -- one creature, one sound per hit.
    const sfxKind = skillAttackKind(skill);
    const sfxSource = `skill:${skill.id}`;
    if (aoeCentre && struck.length) pushSfxEvent(this.sfx, weaponHit(sfxKind, sfxSource, aoeCentre.x, aoeCentre.y));
    const killedIds = new Set(kills.map((k) => k.id));
    for (const t of struck) {
      if (!aoeCentre) pushSfxEvent(this.sfx, weaponHit(sfxKind, sfxSource, t.x, t.y));
      if (!killedIds.has(t.id)) pushSfxEvent(this.sfx, creatureHurt(t.type, t.x, t.y));
    }
    return {
      ok: true,
      kills,
      synergy: (syn.name || syn.chain > 0) ? { name: syn.name, mult: Math.round(syn.mult * 100) / 100, chain: syn.chain } : null,
    };
  }

  // Party friendly fire -- the single gate for player-vs-player damage. With no
  // PartyManager attached (a bare World) it is the old rule: anyone but yourself.
  canHurtPlayer(attackerId, targetId) {
    // Amber Stance: a sealed player is untargetable by every player-sourced
    // harm that asks this gate -- melee, _skillHitPlayers, reflect, echoes,
    // and player projectiles (threaded into ProjectileSim.step).
    const target = this.players.get(targetId);
    if (target && amber.isSealed(target, this.now)) return false;
    if (this.parties) return this.parties.canDamagePlayer(attackerId, targetId);
    return attackerId != null && targetId != null && attackerId !== targetId;
  }

  // Is `creature` a summon or charmed pet that `attackerId` must leave alone? Their own, and
  // anybody's they are not hostile to: a party-mate's, any with PvP off, any inside a village.
  // `fromVillage`: the shot was loosed from inside one.
  friendlyPet(attackerId, creature, fromVillage = false) {
    const owner = creature && creature.charmOwnerUserId;
    if (owner == null || attackerId == null) return false;
    if (String(owner) === String(attackerId)) return true;
    if (!this.canHurtPlayer(attackerId, owner)) return true;
    const attacker = this.players.get(attackerId);
    return fromVillage || this.inVillage(creature) || !!(attacker && this.inVillage(attacker));
  }

  // May a skill or trap of `userId` touch this creature?
  mayHit(creature, userId, pacifiedFrom = null) {
    return mayHit(creature, userId, pacifiedFrom) && !this.friendlyPet(userId, creature);
  }

  // The aimed point, or the last open spot on the way to it when it lies inside terrain.
  _openAim(fromX, fromY, x, y) {
    const map = this.map;
    if (!map || typeof map.isWalkable !== 'function' || map.isWalkable(x, y)) return { x, y };
    const dist = Math.hypot(x - fromX, y - fromY);
    for (let back = 8; back < dist; back += 8) {
      const k = (dist - back) / dist;
      const cx = fromX + (x - fromX) * k, cy = fromY + (y - fromY) * k;
      if (map.isWalkable(cx, cy)) return { x: cx, y: cy };
    }
    return { x: fromX, y: fromY };
  }

  // Damage every ENEMY player a skill reaches. `inRange(x, y, player)` is the
  // skill's own shape test on the victim's centre; (ox, oy) is where line of
  // sight is measured from. Skills used to damage creatures only, so a player's
  // spell passed through other players entirely.
  // `fxc` (skillEffectsApply CastFx, optional) shapes each blow (execute / conditional
  // bonus, armor pierce) and lays the skill's statuses on whoever survived. Returns
  // the damage nominally dealt, for lifesteal.
  _skillHitPlayers(caster, ox, oy, inRange, hits, damage, element, statuses, pacifiedFrom, fxc = null) {
    let dealt = 0;
    for (const o of this.players.values()) {
      if (o === caster || o.hp <= 0) continue;
      if (pacifiedFrom != null && o.userId === pacifiedFrom) continue;
      // Villages are PvE-only (SOMET-737) and party-mates are never hit.
      if (this.pvpBlocked(caster, o)) continue;
      if (!this.canHurtPlayer(caster.userId, o.userId)) continue;
      const cx = o.x + o.width / 2, cy = o.y + o.height / 2;
      if (!inRange(cx, cy, o)) continue;
      if (!hasLineOfSight(this.map, ox, oy, cx, cy)) continue;
      const hit = fxc ? damage * fxc.damageMult(o) : damage;
      const mit = fxc && fxc.pierce ? pierceMit(o, fxc.pierce) : effectiveMit(o);
      for (let h = 0; h < hits; h++) {
        applyDamageWithEffects(o, hit, element, mit, this.now + h * 40, playerKey(caster.userId));
      }
      dealt += hit * hits;
      applyElementEffect(o, element, this.now, caster.userId);
      applyHitStatuses(o, statuses, this.now, caster.userId);
      if (fxc && o.hp > 0) fxc.onPlayer(o, { x: ox, y: oy });
      else if (fxc) fxc.playersHit.push(o);
    }
    return dealt;
  }

  // Take every cast since the last drain (server.js, once per tick).
  drainCasts() {
    const out = this.casts;
    this.casts = [];
    return out;
  }

  // Returns the whole step result — { kills, detonations, stoneHits, blocks }
  // — so AoE blasts (and SOMET-286's guard block cues) reach the broadcast.
  // Returning only the kills (as this used to for ids)
  // would silently drop every detonation. ProjectileSim.step() already
  // builds `kills` as { id, killerUserId } objects, crediting each one to
  // the projectile's OWN `ownerId` (captured at spawn, in `world.js`'s
  // `attack()`) — never to whichever player happens to be attacking when the
  // shot lands.
  tickProjectiles(dt) {
    return this.projectiles.step(dt, {
      creatures: this.creatures,
      players: [...this.players.values()],
      map: this.map,
      now: this.now,
      canHurtPlayer: (a, b) => this.canHurtPlayer(a, b),
      friendlyPet: (a, c, fromVillage) => this.friendlyPet(a, c, fromVillage),
      inVillage: (player) => this.inVillage(player),
    });
  }

  // Respawn any player at <=0 hp (single place, after all damage sources).
  // Returns the userIds resolved THIS call, so a caller with pool access
  // (server.js) can apply the death XP penalty without this method itself
  // becoming async — it runs on the synchronous tick path and must not await
  // anything. Because every id returned here is healed to full hp in the
  // SAME pass, a player can never appear in this list on two consecutive
  // calls for the same death: the next call sees p.hp > 0 and skips them.
  // That is also the only thing guarding against a double-fire — see
  // server.js's onPlayerDeath comment for why that guarantee is sufficient.
  resolveDeaths() {
    const died = [];
    for (const p of this.players.values()) {
      if (p.hp <= 0) {
        // Blood Rebirth: a death the buff catches is not a death.
        const revive = skillBalance.takeRevive(p);
        if (revive > 0) {
          p.hp = Math.max(1, Math.round(p.maxHp * revive));
          const blast = Math.max(1, Math.round(40 * (p.stats.spellMult || 1)));
          for (const id of this.creatures.applyMeleeArc(
            p.x + p.width / 2, p.y + p.height / 2, 1, 0, 160, Math.PI * 2, blast, 'shadow', this.now, p.userId,
            null, p.userId,
          )) this._extraKills.push({ id, killerUserId: p.userId });
          continue;
        }
        died.push(p.userId);
        // SOMET-720. WHO DID IT, from the record every damage path already writes
        // (damage.js's provoke): `p:<userId>`, `c:<creatureId>`, or null when nobody
        // can be blamed. Read here, once per death, for server.js's onPlayerDeath, and
        // the record is dropped with the death so a later death cannot inherit it.
        {
          const by = p._provokedBy;
          p.lastDeathBy = by && by.until > this.now ? (by.by ?? null) : null;
          p._provokedBy = undefined;
        }
        // WHERE THE DEATH HAPPENED, kept because the snap on the next line
        // destroys it (SOMET-443). server.js's onPlayerDeath needs it to pick
        // the nearest village, and "nearest" has to be measured from the place
        // that killed them -- measuring from p.spawn, which they are about to
        // be moved to, would pick the village nearest their JOIN point and
        // quietly answer a different question.
        p.deathAt = { x: p.x, y: p.y };
        pushSfxEvent(this.sfx, playerDeath(p.userId, p.x + p.width / 2, p.y + p.height / 2));
        p.x = p.spawn.x; p.y = p.spawn.y;
        // Every resource is restored together. Leaving stamina out would
        // respawn a player fully healed but unable to swing a heavy weapon.
        p.hp = p.maxHp; p.mana = p.maxMana; p.stamina = p.maxStamina;
        // Control is a resource too: a player must not get up still staggered.
        // clearInterrupt deliberately leaves the immunity window intact — see
        // effects.js — so dying cannot be used to shed it.
        clearInterrupt(p);
        p.effects.clear();
        // SOMET-606 (Q5): the killer's aura debuff and its DoT clocks die with
        // the player. The next creature tick re-stamps _buff anyway, but until
        // then a respawned player must not move or defend at the debuffed
        // value, and a stale clock must not suppress the entry charge if they
        // walk straight back in.
        p._buff = NO_BUFF;
        p._auraDotAt = undefined;
        // Amber Stance: coming back from death seals, like any arrival. Not in
        // the Blood Rebirth branch above -- that one is not a death.
        if (this.sealOnArrival) amber.seal(p, this.now);
      }
    }
    return died;
  }

  // Take every `sfx` event produced since the last drain -- this world's own
  // plus its creature and projectile sims' -- and clear all three buffers in
  // one step, so no caller can read them and forget to clear. server.js calls
  // this once per tick for the frame's `sfx` list. The result is capped at
  // SFX_CAP like each buffer; a sim double without a buffer contributes none.
  drainSfx() {
    const out = this.sfx;
    this.sfx = [];
    for (const sim of [this.creatures, this.projectiles]) {
      if (!sim || !Array.isArray(sim.sfx) || sim.sfx.length === 0) continue;
      for (const ev of sim.sfx) pushSfxEvent(out, ev);
      sim.sfx = [];
    }
    return out;
  }

  snapshot() {
    return {
      players: [...this.players.values()].map((p) => {
        const out = {
          id: p.userId, x: p.x, y: p.y, facing: p.facing,
          hp: p.hp, maxHp: p.maxHp, mana: p.mana, maxMana: p.maxMana,
          stamina: p.stamina, maxStamina: p.maxStamina, equipment: p.inv ? p.inv.equipment : {},
          autoLoot: p.autoLoot,
          // Ids of equipped items the character no longer qualifies for: still on
          // the paper doll, doing nothing. Omitted when empty (the common case).
          ...(p.inv && p.inv.dormant && p.inv.dormant.size ? { dormantGear: [...p.inv.dormant] } : {}),
          className: p.className,
          appearanceVariant: p.appearanceVariant,
        };
        // The +N of the weapon in hand, so every client can draw its aura. Omitted
        // below the first level, which is every player most of the time.
        if (p._sprintActive) out.sp = 1; // everyone draws the wind behind a sprinter
        const enchantLevel = equippedEnchantLevel(p);
        if (enchantLevel > 0) out.enchant = enchantLevel;
        // Effect KEYS only, and omitted entirely when nothing is active — see
        // activeEffectKeys. Read on the client as `p.effects || []`.
        const fx = activeEffectKeys(p, this.now);
        if (fx) out.effects = fx;
        // SOMET-522. The aura ring's radius, RESOLVED, for the same reason
        // attackLift travels resolved: the client must never need the passive
        // catalog. Omitted entirely when the player has no aura, so a quiet
        // frame costs no bytes -- the client reads `p.aura || 0`.
        //
        // It comes from auraRadiusOf, the SAME function the heal uses, so the
        // ring the player sees is exactly the area that leeches.
        const auraR = auraRadiusOf(p);
        if (auraR > 0) out.aura = auraR;
        // Amber Stance: { a: arrival, ms: left, v: variant }; omitted when free.
        if (amber.isSealed(p, this.now)) out.amber = amber.amberView(p, this.now);
        if (p.buffs && p.buffs.size > 0) {
          out.buffs = Array.from(p.buffs.values()).map((b) => {
            const entry = {
              id: b.id,
              nameUk: b.nameUk,
              nameEn: b.nameEn,
              icon: b.icon,
              iconColor: b.iconColor,
              expiresAt: b.expiresAt,
              remainingSec: Math.max(0, Math.ceil((b.expiresAt - this.now) / 1000)),
              // The client picks the "main" buff by most recent cast, and sizes a
              // ground aura from the buff's own radius. Key omitted when none.
              castAt: b.startedAt,
            };
            if (b.fx && b.fx.aura && Number(b.fx.aura.radius) > 0) entry.auraRadius = Number(b.fx.aura.radius);
            return entry;
          });
        }
        return out;
      }),
      projectiles: this.projectiles.snapshot(),
      // SOMET-528. Live waves, so the client can draw the ground that is still
      // dangerous. The GEOMETRY travels resolved -- origin, aim, reach, arc --
      // for the same reason attackLift and the aura radius do: the client has
      // no weapon catalog and no passive catalog, and a wave outlives the swing
      // that made it, so there is nothing left to derive it from.
      //
      // Omitted entirely when there are none (the overwhelmingly common case),
      // so a quiet frame costs no bytes; the client reads `msg.waves || []`.
      // `damage` is deliberately NOT sent: the client never renders numbers
      // from it and it is the one field worth withholding.
      ...(this.waves.length > 0 ? {
        waves: this.waves.map((v) => ({
          x: v.x, y: v.y, nx: v.nx, ny: v.ny, reach: v.reach, arc: v.arc,
          el: v.element,
          // Milliseconds left, so the client can fade it out without needing a
          // synchronised clock.
          ms: Math.max(0, Math.round(v.expiresAt - this.now)),
        })),
      } : {}),
      // Archer traps on the ground; omitted when there are none.
      ...(this.traps.length > 0 ? {
        traps: this.traps.map((t) => ({
          k: t.kind, x: t.x, y: t.y, r: t.radius || t.triggerRadius,
          ms: Math.max(0, Math.round(t.expiresAt - this.now)),
        })),
      } : {}),
      // SOMET-608 (S6). Same "resolved geometry, remaining ms, omitted when
      // empty" convention as waves above -- the client has no creature_skills
      // catalog, so radius/telegraphMs travel resolved rather than as a name
      // to look up.
      ...(this.activeTelegraphs.length > 0 ? {
        telegraphs: this.activeTelegraphs.map((t) => ({
          creatureId: t.creatureId, skill: t.skill, x: t.x, y: t.y, radius: t.radius,
          // SOMET-610 (S7): the vfx binding's resolved name -- see
          // worldTelegraphs.js's own comment for why this is server-
          // resolved rather than a raw binding.
          v: t.v,
          ms: Math.max(0, Math.round(t.expiresAt - this.now)),
          // The ORIGINAL duration, not just what's left -- the client needs
          // both to compute fill progress (elapsed/total), and has no clock
          // synced to the moment the telegraph actually started.
          telegraphMs: t.telegraphMs,
          // Boss shapes (bossAI.js): a charge is a line to (ex, ey); an ultimate is
          // drawn more urgently. Absent for every ordinary telegraph.
          ...(t.kind ? { k: t.kind, ex: t.ex, ey: t.ey } : {}),
          ...(t.ultimate ? { ult: 1 } : {}),
          // A ring with a safe middle: the radius of the part that is NOT dangerous.
          ...(t.inner > 0 ? { inner: Math.round(t.inner) } : {}),
          // A shelter's SAFE circle (the danger is everywhere else): drawn as safety, not as a hazard.
          ...(t.safe ? { safe: 1 } : {}),
        })),
      } : {}),
      // A player carrying a delayed explosion: who, how wide the blast, how long is left and how long
      // the fuse was (for the countdown ring). Absent when nobody is marked.
      ...(this.activeMarks.length > 0 ? {
        marks: this.activeMarks.map((m) => ({
          u: m.userId, r: m.radius, v: m.v,
          ms: Math.max(0, Math.round(m.expiresAt - this.now)), total: m.telegraphMs,
        })),
      } : {}),
      // Ground a boss skill left behind (lava, a ring of fire, a frost field): id, centre, radius,
      // the hole (`in`), the element for its colour, the effect name for sprite art, ms left.
      ...(this.creatures.hazards && this.creatures.hazards.length > 0 ? {
        hazards: this.creatures.hazards.map((h) => ({
          id: h.id, x: Math.round(h.x), y: Math.round(h.y), r: Math.round(h.r),
          ...(h.inner > 0 ? { in: Math.round(h.inner) } : {}),
          el: h.element || null, v: h.v || null, ms: Math.max(0, Math.round(h.until - this.now)),
          // a hazard that hurts and one that only slows are drawn alike except for this
          ...(h.dmg > 0 ? {} : { calm: 1 }),
        })),
      } : {}),
    };
  }
}

module.exports = {
  World, PLAYER_W, PLAYER_H, PLAYER_SPEED,
  PLAYER_MAX_HP,
  PLAYER_MAX_MANA, PLAYER_MANA_REGEN,
  PLAYER_MAX_STAMINA, PLAYER_STAMINA_REGEN,
  weaponDamage, applyAttackCooldown, BASE_STATS,
  MAX_CREATURE_PROJECTILES,
  playerSpeedMult, debuffDamageMult, selfAuraFields,
  SPRINT_MULT, SPRINT_DRAIN, SPRINT_START, SPRINT_UNLOCK,
};
