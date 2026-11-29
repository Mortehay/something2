// The SINGLE mitigation path for damage dealt to an equipped actor (players).
// Both the melee resolver (world.js) and the projectile resolver
// (projectiles.js) must call this — they must never compute damage
// independently, or the two paths drift.

const { effectMagnitude, SHOCK, MARKED } = require('./effects');
const { shieldFactor } = require('../services/bossBalance.js');
const skillBalance = require('./skillBalance.js');
const trainingDummy = require('./trainingDummy.js');
const { isUntargetable } = require('./amber.js');

const MIN_DAMAGE = 1;    // damage floor: nothing is ever fully negated
const RESIST_CAP = 0.8;  // resistance ceiling: nothing is ever immune
// Resistance FLOOR. -1 means "takes double damage from this element"; nothing
// can go below that.
//
// It was 0 until SOMET-495, i.e. a negative resistance was silently erased.
// That was right while resistances came only from armour, where a negative
// value could only be a bad row. It stopped being right when the passive tree
// started AUTHORING negative resistances on purpose: several keystones pay for
// their upside with a drawback like `{element:'ice', value:-15}`, and a clamp
// at 0 hands the player the upside for free -- the same "displayed but inert"
// failure the rest of SOMET-495 is about, one layer down.
//
// A floor is still needed, and is still what makes the NaN guard below
// meaningful: without one, a stacked set of drawbacks could in principle push
// the multiplier past 2x and keep going. -1 is the point where the drawback is
// as severe as the cap is generous.
const RESIST_FLOOR = -1;
const ELEMENTS = ['physical', 'arcane', 'fire', 'ice', 'lightning'];
const NO_MITIGATION = { defense: 0, resistances: {} };

// SOMET-290 — how long a creature remembers who hit it, in MILLISECONDS
// (world.js's `this.now` is a millisecond clock; every `until`/`_interruptedUntil`
// style field in this authority is stamped against it).
//
// This number replaces the previous "clear provocation on any tick with no
// target" rule, which was coupled to target state and could therefore only be
// too sticky or too eager: as a plain boolean it first leaked permanently (one
// arrow made a deer a charger for the world's uptime), and the fix for that
// made it evaporate on the very next tick whenever the shooter was outside
// aggro range — which is every ranged weapon in the catalog (darts 350 …
// arbalest 850) against a 300px skittish aggro radius.
//
// 10s is long enough for a creature to cross its own leash toward whoever shot
// it (a skittish creature covers ~460px in that time) and short enough that a
// player who leaves and comes back later meets prey again rather than a
// grudge. Every fresh hit re-arms it, so a real fight never expires mid-fight.
const PROVOKE_MEMORY_MS = 10000;

// Actor tags, in the SAME `p:<userId>` / `c:<id>` form the frame descriptors
// and projectiles.js's `hitIds` already use. A tag rather than a bare id
// because both players and creatures deal damage and a creature id is a uuid
// while a userId is an integer — comparing them untagged would be a type
// coincidence away from a creature retaliating against the wrong actor.
//
// A null id yields null, i.e. "unattributed", which isProvokedBy below matches
// against NOBODY. See the note there for why that is the safe direction now
// that provocation grants acquisition reach rather than only a movement band.
function playerKey(userId) { return userId == null ? null : `p:${userId}`; }
function creatureKey(id) { return id == null ? null : `c:${id}`; }

// Is `target` currently retaliating against the actor tagged `key`?
//
// THE read side of provocation — creatures.js's skittish branch and its
// target-acquisition both go through this rather than touching `_provokedBy`,
// so the field's shape is owned by one module.
//
//  - no record, or an expired one -> false. `!(until > now)` rather than
//    `until <= now` so a NaN `until` (a caller that passed a garbage clock)
//    reads as calm rather than as angry forever.
//  - a record with a null `by` (damage from an unattributed source: a burn
//    whose applier is gone, a hand-rolled test hit) matches NOBODY, and a null
//    `key` (asking about "no actor") is never a match either.
//
// That last rule is the SOMET-290 follow-up (finding 2) and it reversed. While
// provocation only re-banded a skittish creature's MOVEMENT, "an unattributed
// hit provokes against everyone" was the mild direction: the worst case was a
// deer that stopped running. It stopped being mild once provocation also
// granted acquisition out to the leash radius — an unnamed source would make a
// creature acquire and chase an innocent player standing well outside its aggro
// radius, blamed for a hit nobody landed. Between "a creature that does not
// answer a hit nobody can be blamed for" and "a creature that attacks a
// bystander", the first is the one a player can make sense of.
//
// Both `damageCreatureById` and `applyDamage` still DEFAULT `source` to null,
// so this is also what keeps the next unthreaded caller from silently shipping
// bystander aggression: it ships a creature that ignores that one damage
// source, which is visible and boring, instead of one that hunts strangers.
function isProvokedBy(target, key, now) {
  const p = target && target._provokedBy;
  if (!p) return false;
  if (!(p.until > now)) return false;
  return p.by != null && p.by === key;
}

// THE write side, so `_provokedBy`'s shape has exactly one author. Two callers:
// applyDamage below (any landed hit) and creatures.js's cornered rule (a
// retreat the terrain refused, which is provocation without damage).
//
// The most recent provoker wins — an engagement is with whoever is hitting you
// now — and each hit re-arms the memory, so a real fight never expires
// mid-fight.
function provoke(target, source, now) {
  target._provokedBy = {
    by: source ?? null,
    // A caller with no clock (a direct unit-test hit) gets an expiry that never
    // arrives, which is the pre-expiry behaviour rather than a creature that is
    // instantly calm again.
    until: Number.isFinite(now) ? now + PROVOKE_MEMORY_MS : Infinity,
  };
}

// Reduce `raw` by the target's mitigation, apply it to target.hp, return the
// amount actually dealt. `element` defaults to 'physical'; an element with no
// matching resistance takes full (post-defense) damage.
//
// `now` is the world clock and `source` the attacker's tag (playerKey/
// creatureKey above) — both only feed the provocation stamp below, so a caller
// that deals damage nobody can be blamed for may omit them. Omitting `source`
// records a provocation that matches no actor, i.e. nobody is retaliated
// against; see isProvokedBy for why that is the direction an unthreaded caller
// should fail in.
// Share of damage absorbed by a shield that counts toward a player's contribution.
const SHIELD_DAMAGE_CREDIT = 0.5;

function applyDamage(target, raw, element, mit = NO_MITIGATION, now = undefined, source = null) {
  // Amber Stance: a sealed player takes nothing -- no hp, no shield, no buff
  // mitigation side effects, no provocation, no attribution. The single funnel
  // for every damage source (swing, projectile, blast, skill, burn, aura dot,
  // hazard, reflect), so one check covers them all; targeting skips sealed
  // players too (creatures.js, projectiles.js, World.canHurtPlayer). A call
  // with no clock fails closed (amber.isUntargetable).
  if (isUntargetable(target, now)) return 0;
  const el = ELEMENTS.includes(element) ? element : 'physical';
  const defense = mit.defense || 0;
  const raw2 = raw - defense;
  // Defence in depth: the API validator rejects a non-finite/out-of-range
  // resistance at write time, but clamp again here so a value that reaches
  // this path some other way (a stale row from before the validator existed,
  // a future write path that forgets to validate) can't turn into NaN
  // damage. NaN would flow through raw2 * (1 - resist) -> Math.max(1, NaN)
  // -> NaN, which never satisfies hp <= 0, making the target permanently
  // immortal.
  const rawResist = (mit.resistances && mit.resistances[el]) || 0;
  const resist = Number.isFinite(rawResist)
    ? Math.min(RESIST_CAP, Math.max(RESIST_FLOOR, rawResist)) : 0;
  const candidate = raw2 * (1 - resist);
  let final = Math.max(MIN_DAMAGE, Number.isFinite(candidate) ? candidate : MIN_DAMAGE);
  // The hide of a world boss (bossBalance.DAMAGE_TAKEN): a share of every hit that
  // survives defense and resistance. Only that boss's creature carries the field.
  const taken = target.damageTakenMult;
  if (Number.isFinite(taken) && taken > 0 && taken < 1) final = Math.max(MIN_DAMAGE, final * taken);
  // A player's own summon or charmed pet takes nothing from its owner, whatever the
  // path (the target lists skip it too; this is the one place that covers all of them).
  if (target.charmOwnerUserId != null && source === playerKey(target.charmOwnerUserId)) return 0;
  // The practice dummy (trainingDummy.js): a player's hit is counted for the DPS
  // meter and then thrown away - it never loses hp, never provokes, never dies.
  // Anything that is not a player's hit is ignored outright.
  if (target.isDummy) {
    if (typeof source === 'string' && source.startsWith('p:')) trainingDummy.recordHit(target, final, source.slice(2), now);
    target.hp = target.maxHp;
    return final;
  }
  // Boss phase transition (bossAI.js): a creature in its invulnerability window
  // takes nothing -- no hp, no shield, no provocation, no attribution. This is
  // the ONE funnel every damage source goes through (swing, projectile, blast,
  // skill, burn, reflect), so one check here covers all of them; a per-source
  // check is how a single path ends up forgotten.
  if (target._invulnerableUntil > now) return 0;
  // A shield (world bosses gain one on entering a phase, see worldBoss.js)
  // soaks damage before HP does. Only the shield's owner has the field, so for
  // every player and ordinary creature this is a no-op. The attacker is still
  // credited the full amount below: breaking a shield is real work.
  // The target's own defences: tree dodge / reflect, "when you are hit" affixes and
  // buffs (Shield Wall, Mana Shield, Bone Armor ...). Not gated on a running buff:
  // the tree and gear halves apply to a player with no buff at all.
  final = skillBalance.mitigateIncoming(target, final, el, source);
  let toHp = final;
  if (target.shield > 0) {
    // A boss's shield may be element-locked (shieldWeakTo): the shield "feels"
    // the hit scaled by shieldFactor, and whatever it cannot absorb spills to HP
    // in real (unscaled) damage.
    const f = shieldFactor(target.shieldWeakTo, el);
    const felt = final * f;
    if (felt <= target.shield) {
      target.shield -= felt;
      toHp = 0;
    } else {
      toHp = final - target.shield / f;
      target.shield = 0;
    }
  }
  const hpBefore = target.hp;
  target.hp -= toHp;
  // Boss phase gate (bossAI.js): hp cannot fall below the next threshold until
  // that phase transition has run, so a burst can never skip a phase.
  if (target._hpFloor != null && target.hp < target._hpFloor) target.hp = target._hpFloor;
  if (target.hp < 1 && skillBalance.hasHpFloor(target)) target.hp = 1;
  if (source && typeof source === 'string' && source.startsWith('p:')) {
    const pUid = source.slice(2);
    if (!target._playerDamage) target._playerDamage = new Map();
    // Credit what the target actually lost, and only half of what a shield soaked:
    // breaking a ward is work, but not the same work as taking the boss's life, and
    // overkill against the phase gate (_hpFloor) is not damage at all.
    const hpLost = Math.max(0, hpBefore - target.hp);
    const credit = hpLost + Math.max(0, final - toHp) * SHIELD_DAMAGE_CREDIT;
    target._playerDamage.set(pUid, (target._playerDamage.get(pUid) || 0) + credit);
  }
  provoke(target, source, now);
  return final;
}

// Shock's damage-vulnerability rider, layered IN FRONT of applyDamage rather
// than inside it.
//
// Two properties depend on that placement, and both are load-bearing:
//
//  1. Vulnerability scales the RAW damage, so mitigation still applies on top
//     (+25% then -50% resistance, not the other way round). Applying it AFTER
//     mitigation would let a shocked target's resistance be partly bypassed —
//     a resisted element would gain damage the resistance never sees. The
//     resistance-interaction test in authority_damage.test.js pins the order.
//  2. applyDamage keeps exactly ONE responsibility (reduction) and stays the
//     single reduction path. Folding an amplifier into it would give the
//     function two jobs and make "the one mitigation path" a half-truth.
//
// `now` is the world clock, threaded from the caller exactly like every other
// effect read — this module reads no clock of its own. A caller that omits it
// gets no vulnerability rather than a wrong one (`until > undefined` is false),
// so every damage site passes it explicitly; see the call sites in world.js,
// creatures.js and projectiles.js.
function shockVulnerability(target, now) {
  return (effectMagnitude(target, SHOCK, now) || 0) + (effectMagnitude(target, MARKED, now) || 0);
}

function applyDamageWithEffects(target, raw, element, mit = NO_MITIGATION, now, source = null) {
  if (isUntargetable(target, now)) return 0;
  return applyDamage(target, raw * (1 + shockVulnerability(target, now)), element, mit, now, source);
}

// Removes up to `amount` mana, clamped at 0, and returns how much was actually
// drained.
//
// A target with NO mana pool (every creature — mana is a player-only resource)
// is a no-op: this must not throw, and must not CREATE a `mana` property on
// something that never had one. A created-then-clamped `mana: 0` would leak
// into the creature snapshot and make every creature look like an
// out-of-mana caster to any consumer that duck-types on the field.
function drainMana(target, amount) {
  if (!target || typeof target.mana !== 'number' || !Number.isFinite(target.mana)) return 0;
  const before = target.mana;
  target.mana = Math.max(0, before - amount);
  return before - target.mana;
}

module.exports = {
  applyDamage, applyDamageWithEffects, drainMana,
  MIN_DAMAGE, RESIST_CAP, RESIST_FLOOR, ELEMENTS, NO_MITIGATION,
  // SOMET-290: the provocation vocabulary lives with the funnel that stamps
  // it, so the shape of `_provokedBy` has exactly one owner. creatures.js
  // imports the reader; every damage site builds its tag with the two key
  // helpers rather than formatting one by hand.
  isProvokedBy, provoke, playerKey, creatureKey, PROVOKE_MEMORY_MS,
};
