// Transient status-effect module. `now` is always passed in by the caller
// (the world tick) and never read internally — same convention as loot.js —
// so this module is pure, deterministic under test, and cannot drift out of
// sync with the tick clock.
//
// One entry per (target, effectKey): re-applying an effect REFRESHES its
// expiry/magnitude/source rather than adding a new entry. This bounds
// target.effects by the number of distinct effect KINDS (currently 4), not
// by how often a weapon can trigger one — a fast-firing weapon re-applying
// BURN every 100ms must still leave exactly one entry, not one per hit. (A
// prior slice needed MAX_DROP_QTY to cap exactly this class of unbounded-
// growth bug; this module avoids it by construction via Map keying instead
// of a clamp.)
//
// BURN deals damage on a fixed interval (BURN_TICK_MS), accumulated per
// entry across calls to tickEffects, regardless of how often tickEffects is
// called or how large a single dt is. If burn instead fired once per
// tickEffects() call, its DPS would silently scale with the server's tick
// rate (e.g. 20Hz -> 30Hz would make every fire weapon 50% stronger with no
// test noticing).
//
// THE PRECISE SCOPE OF THAT GUARANTEE. Accumulating elapsed time makes
// throughput independent of dt for INTEGER millisecond tick intervals — which
// is every rate this server can run at (server.js takes an integer `tickMs`,
// default 50), and is enforced by a 1..100ms sweep in authority_effects.test.js.
// It is NOT unconditional. At a tick interval that is not representable in
// binary the accumulator can land a few ulps short of its final interval at the
// exact moment the effect expires, losing that tick: a 30Hz dt of 33.333…ms
// yields 3 burn ticks over a full lifetime rather than 4. This is a bounded,
// pinned, sub-one-tick effect at fractional rates only, not the boundary bug
// described below (which cost a tick at every rate). Do not read "tick-rate
// independent" here as stronger than "exact at integer tickMs".
//
// THE ONE EXCEPTION TO THE REFRESH RULE ABOVE: shock's interrupt.
//
// "Refreshes rather than stacks" is the right rule for a DOT and a slow, but it
// has a consequence that only bites for effects which remove player control:
// under sustained fire, a REFRESHED effect is a PERMANENT effect. A storm staff
// on a 1.10s cooldown re-applying a 2s shock every shot would hold a player
// interrupted forever, and every test in this file would stay green while it
// happened — refresh semantics would be working exactly as specified.
//
// So the interrupt does NOT live in the effects Map. It is gated by a separate
// per-target immunity window that is stamped ONCE when an interrupt lands and
// is deliberately NOT refreshed by later hits: it runs to completion, and only
// then may the next shock interrupt again. See applyShockInterrupt.
//
// If you are reading this because the non-refreshing branch looks like a bug:
// it is not. It is the entire point, and `shock cannot chain-lock` in
// authority_effects.test.js fails if you "fix" it.
//
// THE SECOND EXCEPTION, added by SOMET-473: the Druid's charm on a PLAYER. It
// is the same rule for the same reason -- see applyCharm below, which does not
// re-derive it.
//
// SOMET-495 added a THIRD way for shock to be applied -- the passive tree's
// "your hits shock" rider, which can ride any weapon at any rate -- and did NOT
// add a third rule. It routes through the same stampRider/applyShockInterrupt
// path, so the same non-refreshing window bounds it. That is what makes the
// window's guarantee rate-independent, and it is why the rider is safe on a
// 200ms dagger when SOMET-480 judged shock too dangerous for a debuff affix.

const { PLAYER_CHARM_MS, PLAYER_CHARM_IMMUNITY_MS } = require('../services/charm.js');
const skillBalance = require('./skillBalance.js');
const { isUntargetable } = require('./amber.js');

const BURN = 'burn';
const CHILL = 'chill';
const SHOCK = 'shock';
// The Druid's pacify on a PLAYER (spec 8.2). A creature charm is NOT this: a
// creature is taken over outright by CreatureSim (faction flip + follow), and
// never carries an effects entry. See applyCharm below.
const CHARMED = 'charmed';
// A creature marked by Hunter's Instinct: takes extra damage, like shock's vulnerability.
const MARKED = 'marked';
// Skill-applied statuses (skillEffectsApply.js; the table is seeds/data/skillEffects.js).
// BLEED and POISON are damage over time like BURN (1 s ticks, magnitude = damage per
// tick). WEAKEN is "deals less damage" (magnitude = the fraction removed) and SUNDER is
// "armor reduced" (a fraction of defense removed); both are folded into the target's
// numbers every tick by World's stepEffects, exactly like chill's speed.
const BLEED = 'bleed';
const POISON = 'poison';
const WEAKEN = 'weaken';
const SUNDER = 'sunder';

const BURN_DURATION_MS = 4000;
const BURN_MAGNITUDE = 2;    // damage dealt per burn tick (pre-mitigation)
const BURN_TICK_MS = 1000;   // fixed interval between burn damage ticks

const CHILL_DURATION_MS = 3000;
// This is a MULTIPLIER on the entity's base move speed, consumed by world.js's
// stepEffects as `speed = baseSpeed * magnitude` while chilled — it is NOT the
// fraction subtracted. 0.6 means a chilled entity moves at 60% of base speed,
// i.e. a 40% slow (per the elements design spec's "movement speed × 0.6").
// Do not read this as "0.6 = a 60% slow": that reduction/multiplier mixup is
// exactly how this constant previously shipped at 0.3 (a 70% slow) while
// every doc and design intent said 40%.
const CHILL_MAGNITUDE = 0.6;

const SHOCK_DURATION_MS = 2000;
// Shock carries THREE riders (the design's deliberate concentration of power
// into lightning, paid for by the storm staff's damage-per-mana). Only ONE of
// them fits in the entry's single `magnitude` field, so the split is:
//
//   magnitude          -> the damage-vulnerability FRACTION (0.25 = +25% taken).
//                         Read passively by damage.js's applyDamageWithEffects.
//   SHOCK_MANA_DRAIN   -> a periodic drain, fired by tickEffects like burn's DOT.
//   the interrupt      -> T7; gated by its own non-refreshing immunity window.
//
// This is a fraction ADDED to 1, not a multiplier like CHILL_MAGNITUDE. The two
// constants read alike and mean different things; see applyDamageWithEffects.
const SHOCK_MAGNITUDE = 0.25;
// Mana removed per shock tick. Half the player's 10/s regen (world.js's
// PLAYER_MANA_REGEN), so sustained lightning halves a caster's effective regen
// rather than emptying the pool outright — mana becomes contested, not deleted.
const SHOCK_MANA_DRAIN = 5;
const SHOCK_TICK_MS = 1000;  // fixed interval between mana-drain ticks

// How long a landed interrupt takes the target's actions away. Short by design:
// the design spec calls it "a ~0.4s interrupt", and it is meant to read as a
// stagger rather than a stun.
const SHOCK_INTERRUPT_MS = 400;
// How long after a landed interrupt the target cannot be interrupted again.
//
// This MUST exceed the fastest lightning weapon's cooldown (the storm staff's
// 1100ms — lightning is exactly one weapon) or the exception is decorative:
// every shot would land while the window had already lapsed, re-interrupting
// forever, which is precisely the chain-lock the window exists to prevent.
// `the immunity window exceeds the fastest lightning weapon cooldown` in
// authority_effects.test.js ties this constant to the real catalog value so a
// future rebalance of the storm staff cannot silently break it.
//
// At 3000ms against a 400ms interrupt, a target under perfectly sustained
// lightning keeps control ~87% of the time.
const SHOCK_IMMUNITY_MS = 3000;

// Effect kinds that act on a fixed periodic interval rather than being read
// passively by whatever consumes them. BURN deals damage; SHOCK drains mana.
// CHILL is purely passive, read via effectMagnitude() by movement code.
//
// Both intervals are FIXED here rather than derived from the tick rate, for the
// same reason burn's is: an action fired once per tickEffects() call would make
// its throughput scale with the server's tick rate, so a 20Hz -> 30Hz change
// would silently strengthen every fire and lightning weapon by 50%.
const TICK_INTERVAL_MS = { [BURN]: BURN_TICK_MS, [SHOCK]: SHOCK_TICK_MS, [BLEED]: BURN_TICK_MS, [POISON]: BURN_TICK_MS };

// Refreshes (never stacks) the (target, key) effect entry. `existing.elapsed`
// is preserved across a refresh so re-applying BURN mid-interval neither
// resets the DOT cadence nor lets spamming the same weapon produce extra
// ticks.
function applyEffect(target, key, { durationMs, magnitude, sourceId, now }) {
  // Amber Stance: every key in this Map is harmful (burn, chill, shock, bleed,
  // poison, weaken, sunder, marked, charmed), so nothing new lands on a sealed
  // player. Help (heals, p.buffs) never goes through here.
  if (isUntargetable(target, now)) return;
  // Iron Will / Zen Focus shrug off slows; Dark Blessing shrugs off burning and charm.
  if (key === CHILL && skillBalance.hasBuffFlag(target, 'ccImmune')) return;
  if ((key === BURN || key === CHARMED) && skillBalance.hasBuffFlag(target, 'curseImmune')) return;
  if (!target.effects) target.effects = new Map();
  const existing = target.effects.get(key);
  // A slow never replaces a STRONGER one that is still running: chill's magnitude is
  // a speed multiplier, so the LOWER number is the stronger slow. Without this a
  // weak frost rider landing after a root (multiplier ~0) would free the target.
  // The duration still extends to the later end.
  if (key === CHILL && existing && existing.until > now && existing.magnitude < magnitude) {
    existing.until = Math.max(existing.until, now + durationMs);
    return;
  }
  // A weak burn rider (a fire spell or weapon) never overwrites a stronger burn that
  // is still running (a skill's damage over time), and does not extend it either.
  if (key === BURN && existing && existing.until > now && existing.magnitude > magnitude) return;
  target.effects.set(key, {
    magnitude,
    sourceId,
    until: now + durationMs,
    elapsed: existing ? existing.elapsed : 0,
  });
}

// Allocation-free: no array/object created on the hot read path used by the
// tick loop.
function hasEffect(target, key, now) {
  const e = target.effects && target.effects.get(key);
  return !!e && e.until > now;
}

function effectMagnitude(target, key, now) {
  const e = target.effects && target.effects.get(key);
  return e && e.until > now ? e.magnitude : 0;
}

// Advances every live effect on `target` by dtMs, evicts anything whose
// expiry has passed `now`, and fires periodic actions (currently only
// BURN's damage tick) whose accumulated elapsed time has crossed their
// fixed interval — possibly more than once if dtMs spans multiple
// intervals. Returns the list of fired actions; does not apply damage
// itself (route that through damage.js's applyDamage so mitigation is
// still respected). `ctx` is threaded through unused for now so a later
// task can pass world/mitigation lookups without changing this signature.
function tickEffects(target, dtMs, now, ctx) {
  const fired = [];
  if (!target.effects || target.effects.size === 0) return fired;

  for (const [key, e] of target.effects) {
    const expired = e.until <= now;
    const interval = TICK_INTERVAL_MS[key];
    if (interval) {
      // ADVANCE BEFORE EVICTING. An effect whose lifetime is an exact multiple
      // of its interval (burn: 4000ms / 1000ms) crosses its FINAL interval on
      // the very tick where `now` reaches `until`. Deleting on expiry before
      // touching the accumulator therefore drops that last tick at every tick
      // rate: burn shipped 3 ticks / 6 damage against a designed 4 / 8, and
      // shock's drain shipped 1 tick / 5 mana against a designed 2 / 10.
      //
      // Only the portion of dt during which the effect was actually ALIVE is
      // accumulated: the tick covers (now - dtMs, now], and the effect is alive
      // up to `until`. Clamping the tail is what stops a huge dt arriving long
      // after expiry from banking ticks for time the effect was already over
      // (see `an expired SHOCK is evicted without firing a drain tick`), while
      // still crediting the sliver of dt that lands exactly on the boundary.
      //
      // The live-path branch uses dtMs UNCHANGED rather than the algebraically
      // identical `Math.min(now, e.until) - (now - dtMs)`: at a tick rate whose
      // dt is not exact in binary (30Hz -> 33.333…ms) that round-trip loses a
      // few ulps every tick, and the accumulated drift is enough to lose a tick
      // over a 2s window. Using dtMs unchanged keeps the SUSTAINED path exact
      // at every rate; what it does not buy is exactness at the expiry boundary
      // for fractional rates, where the tail clamp above reintroduces a single
      // ulp-scale shortfall (30Hz: 3 burn ticks over a lifetime, not 4). That
      // residue is pinned by test rather than fixed — see the scope note at the
      // top of this file. Trading it back would make the far more common
      // sustained case drift instead.
      const liveDtMs = expired ? dtMs - (now - e.until) : dtMs;
      if (liveDtMs > 0) {
        e.elapsed += liveDtMs;
        while (e.elapsed >= interval) {
          e.elapsed -= interval;
          fired.push({ target, key, magnitude: e.magnitude, sourceId: e.sourceId, now });
        }
      }
    }
    if (expired) target.effects.delete(key);
  }
  return fired;
}

// The live effect KEYS on `target`, for broadcast to the client.
//
// KEYS ONLY, deliberately. The client needs to know WHAT is active so it can
// tint the entity and list it on the HUD; it has no use for `until`, `elapsed`,
// `magnitude` or `sourceId`, and shipping those would (a) put the server's
// timing internals on the wire, where a client could read exactly when a slow
// expires, and (b) grow the 20Hz state frame by an object per effect per actor.
//
// Expired-but-not-yet-evicted entries are filtered out here rather than trusted
// to have been swept: tickEffects only evicts entries it walks, and an entity
// that has not been ticked since its effect lapsed would otherwise broadcast a
// tint that the server no longer applies to anything.
//
// Returns null (not []) when nothing is active, so callers can omit the field
// from the frame entirely — the overwhelmingly common case is an actor with no
// effects at all, and an `"effects":[]` on every player on every tick is pure
// waste. Every consumer must therefore read it as `p.effects || []`.
function activeEffectKeys(target, now) {
  if (!target || !target.effects || target.effects.size === 0) return null;
  let keys = null;
  for (const [key, e] of target.effects) {
    if (e.until <= now) continue;
    (keys || (keys = [])).push(key);
  }
  return keys;
}

// Attempts to interrupt `target`. Returns true if the interrupt LANDED, false
// if the target was still inside its immunity window.
//
// Both windows live in plain numeric fields rather than the effects Map,
// because they are governed by the opposite rule to everything in that Map:
//
//   _interruptedUntil  — when the target regains control.
//   _shockImmuneUntil  — when the target may be interrupted again.
//
// THE NON-REFRESH IS DELIBERATE. A hit arriving inside the immunity window
// returns early and stamps NOTHING — it does not extend the interrupt, and it
// does not push the immunity window forward either. The window runs to
// completion from the moment the interrupt landed, so the target is guaranteed
// (SHOCK_IMMUNITY_MS - SHOCK_INTERRUPT_MS) of control per interrupt no matter
// how fast it is being shot. Re-stamping either field here — the natural
// "refresh like everything else" edit — restores the chain-lock.
//
// `now` is passed in, never read from a clock, like every other function here.
function applyShockInterrupt(target, now) {
  if (isUntargetable(target, now)) return false; // Amber Stance
  if (target._shockImmuneUntil > now) return false; // undefined > now is false
  if (skillBalance.hasBuffFlag(target, 'ccImmune')) return false;
  target._interruptedUntil = now + SHOCK_INTERRUPT_MS;
  target._shockImmuneUntil = now + SHOCK_IMMUNITY_MS;
  return true;
}

// A stun: the target can neither act nor move for `ms`. It is the interrupt's
// cousin and keeps its rule -- a window of immunity that is stamped once and never
// refreshed, so a mace cannot chain-lock anything. World bosses cannot be stunned,
// and Iron Will / Zen Focus make a player immune. Returns true when it landed.
const STUN_IMMUNITY_MS = 3000;
function applyStun(target, ms, now) {
  if (isUntargetable(target, now)) return false; // Amber Stance
  if (skillBalance.hasBuffFlag(target, 'ccImmune')) return false;
  if (isCcImmune(target)) return false;
  if (target._stunImmuneUntil > now) return false;
  target._stunnedUntil = now + ms;
  target._interruptedUntil = Math.max(target._interruptedUntil || 0, now + ms);
  target._stunImmuneUntil = now + ms + STUN_IMMUNITY_MS;
  return true;
}

// Bosses and anything flagged immune take no hard crowd control (stun, root, fear,
// silence). Slows and statuses that only change numbers still work on them.
function isCcImmune(target) {
  return !!(target.stunImmune || target.damageTakenMult || target.bossTier === 'world');
}

// A stronger-wins stamp for the number-changing statuses: the larger magnitude is
// kept while it is running, the duration only ever extends.
function applyStrongest(target, key, { durationMs, magnitude, sourceId, now }) {
  if (isUntargetable(target, now)) return; // Amber Stance
  if (!target.effects) target.effects = new Map();
  const existing = target.effects.get(key);
  if (existing && existing.until > now && existing.magnitude > magnitude) {
    existing.until = Math.max(existing.until, now + durationMs);
    return;
  }
  target.effects.set(key, {
    magnitude, sourceId, until: now + durationMs, elapsed: existing ? existing.elapsed : 0,
  });
}

// Slow by pct%: chill's multiplier is 1 - pct/100, floored just above 0.
function applySlow(target, pct, ms, now, sourceId = null) {
  if (isUntargetable(target, now)) return false; // Amber Stance
  const magnitude = Math.min(1, Math.max(0.001, 1 - pct / 100));
  applyEffect(target, CHILL, { durationMs: ms, magnitude, sourceId, now });
  return true;
}

// Root: cannot move, can still attack. It is a chill whose multiplier is ~0, so the
// existing speed plumbing (creatures and players) does the work; a later weaker
// slow cannot undo it (applyEffect keeps the stronger chill).
function applyRoot(target, ms, now, sourceId = null) {
  if (isUntargetable(target, now)) return false; // Amber Stance
  if (isCcImmune(target) || skillBalance.hasBuffFlag(target, 'ccImmune')) return false;
  applyEffect(target, CHILL, { durationMs: ms, magnitude: 0.001, sourceId, now });
  return true;
}

// Silence: cannot attack or cast, can still move. The same field shock's interrupt
// uses (canAct reads it), but without shock's immunity window: the durations are short
// and the skill cooldowns are real.
function applySilence(target, ms, now) {
  if (isUntargetable(target, now)) return false; // Amber Stance
  if (isCcImmune(target) || skillBalance.hasBuffFlag(target, 'ccImmune')) return false;
  target._interruptedUntil = Math.max(target._interruptedUntil || 0, now + ms);
  return true;
}

// Fear: a creature runs from its target and does not attack (CreatureSim.isFleeingFrom
// reads _fearUntil). Creatures only; a player is never made to run by a skill.
function applyFear(target, ms, now) {
  if (isUntargetable(target, now)) return false; // Amber Stance (creatures only today)
  if (target.userId !== undefined || isCcImmune(target)) return false;
  target._fearUntil = Math.max(target._fearUntil || 0, now + ms);
  return true;
}

function isStunned(target, now) {
  return target._stunnedUntil > now;
}

// True when `target` is free to act. Allocation-free, and safe on a target that
// has never been interrupted (`undefined > now` is false).
function canAct(target, now) {
  return !(target._interruptedUntil > now);
}

// THE SECOND EXCEPTION TO THE REFRESH RULE: the Druid's charm on a PLAYER.
//
// This is the shock interrupt's rule applied to a second control-affecting
// effect, and for precisely the reason the shock note at the top of this file
// gives at length: under sustained application, a REFRESHED effect is a
// PERMANENT effect. A druid re-charming every second would hold a player
// pacified forever, and every test in this file would stay green while it
// happened -- refresh semantics working exactly as specified.
//
// So applyCharm returns EARLY inside the immunity window and stamps NOTHING:
// not the effect entry, not the window. The window runs to completion from the
// moment the charm landed, so the target is guaranteed
// (PLAYER_CHARM_IMMUNITY_MS - PLAYER_CHARM_MS) = 4 seconds of freedom per
// charm no matter how many druids are aiming at them. Re-stamping either field
// here -- the natural "refresh like everything else" edit -- restores the
// chain-lock.
//
// The window is per-TARGET, never per-caster. A per-caster window is two druids
// taking turns, forever.
//
// Because the immunity (8000ms) is strictly longer than the duration (4000ms),
// a second charm can never reach applyEffect while the first is still live --
// which is what makes it safe to keep the charm in the effects Map at all, with
// its refresh semantics intact, rather than inventing a third storage rule.
//
// If you are reading this because the early return looks like a bug: it is not.
// `a charmed player cannot be chain-locked by repeated charms` in
// authority_charm_player.test.js fails if you "fix" it.
//
// `charmerUserId` is the DRUID's userId, matching the sourceId convention every
// other apply site in this file uses (applyElementEffect threads a userId, not
// a tag). NOTHING here transfers control: the pacify's whole content is "your
// damage cannot reach this player", enforced by the callers, plus world.js's
// soft repel. The target's own input is never touched -- that is the difference
// between this and the creature charm, which IS a control transfer.
function applyCharm(target, charmerUserId, now) {
  // Amber Stance: refused BEFORE the immunity window is stamped, so a sealed
  // player does not burn their charm immunity on a charm that never landed.
  if (isUntargetable(target, now)) return false;
  if (target._charmImmuneUntil > now) return false;   // undefined > now is false
  applyEffect(target, CHARMED, {
    durationMs: PLAYER_CHARM_MS, magnitude: 0, sourceId: charmerUserId, now,
  });
  target._charmImmuneUntil = now + PLAYER_CHARM_IMMUNITY_MS;
  return true;
}

// The userId of whoever currently has `target` charmed, or null.
//
// The ONE reader of the charm entry. world.js's attack sweep, creatures.js's
// melee arc and projectiles.js's two hit tests all resolve their pacify state
// through this, so no damage path can hold a different opinion about who is
// protected. Allocation-free, and safe on a target that has never been charmed.
function charmerOf(target, now) {
  const e = target && target.effects && target.effects.get(CHARMED);
  return e && e.until > now ? e.sourceId : null;
}

// Clears an in-progress interrupt or stun WITHOUT clearing the immunity windows.
// Used on respawn: a player who just died must not get up still staggered.
// The immunity deliberately survives, so respawning cannot be used to shed the
// window and eat a fresh interrupt immediately — that would make death a way to
// be chain-locked at the spawn point.
function clearInterrupt(target) {
  target._interruptedUntil = 0;
  target._stunnedUntil = 0;
}

// element -> the status rider it carries.
//
// `arcane` is DELIBERATELY absent, and so is `physical`. Arcane is the
// pure-damage generalist; carrying no rider is the counterweight to its
// straight-line damage profile. Its absence here is the design, not an
// oversight — do not "fix" it by adding an entry.
const ELEMENT_EFFECTS = {
  fire: { key: BURN, durationMs: BURN_DURATION_MS, magnitude: BURN_MAGNITUDE },
  ice: { key: CHILL, durationMs: CHILL_DURATION_MS, magnitude: CHILL_MAGNITUDE },
  lightning: { key: SHOCK, durationMs: SHOCK_DURATION_MS, magnitude: SHOCK_MAGNITUDE },
};

// Applies `element`'s rider to `target`, if it has one. ONE mapping, called
// from every path that already deals elemental damage — the melee arc (against
// creatures and players), the projectile direct hit, and the AoE detonation —
// so no damage path can pick its own rider table and no element can end up
// riderless in one path but not another. A rider wired only into the direct
// hit would leave AoE staves riderless, which is most of what a staff does.
//
// Duration is NEVER scaled by the caller's damage falloff: a target clipped by
// the edge of a blast still burns for the full time. A duration scaled toward
// zero at the blast edge would tick zero times — an inert mechanic wearing a
// working one's clothes.
//
// Deliberately NOT called from inside applyDamage, tempting as that is: burn's
// own damage tick routes through applyDamage with element 'fire', so a rider
// there would re-apply and refresh burn from its own tick, forever.
function applyElementEffect(target, element, now, sourceId) {
  if (isUntargetable(target, now)) return null; // Amber Stance
  const spec = ELEMENT_EFFECTS[element];
  if (!spec) return null;
  return stampRider(target, spec, now, sourceId);
}

// The one place a rider spec is stamped, shared by the element mapping above
// and by the passive tree's on-hit riders below, so the two cannot disagree
// about how a status lands -- above all about shock.
//
// The interrupt attempt rides along HERE, in the one rider stamp, for the same
// reason the rider table itself does: every path that applies a rider goes
// through this, so no path can be riderless and none can be interrupt-happy.
// Wiring it into the projectile direct hit alone would leave the storm staff's
// own AoE detonation — most of what it actually does — unable to interrupt.
// applyShockInterrupt itself decides whether it lands.
function stampRider(target, spec, now, sourceId) {
  if (isUntargetable(target, now)) return null; // Amber Stance
  applyEffect(target, spec.key, {
    durationMs: spec.durationMs, magnitude: spec.magnitude, sourceId, now,
  });
  if (spec.key === SHOCK) applyShockInterrupt(target, now);
  return spec.key;
}

// status key -> the same spec the element mapping uses. Built BY INVERTING
// ELEMENT_EFFECTS rather than by re-listing three literals, so a rider's
// duration or magnitude has exactly one author: a tree-granted burn and a fire
// weapon's burn are the same burn, and a rebalance of one is a rebalance of
// both by construction.
const STATUS_EFFECTS = Object.fromEntries(
  Object.values(ELEMENT_EFFECTS).map((spec) => [spec.key, spec]),
);

// SOMET-495. The passive tree's `status` grants: "your hits burn", "your hits
// chill", "Jarring Blows". `statuses` is composeStats' `hitStatuses` array,
// snapshotted onto the attacking player's derived bundle and threaded to every
// site where that player's hit lands — melee arc, melee-vs-player, projectile
// direct hit and AoE detonation — beside the element rider it sits next to.
//
// The rider is ELEMENT-INDEPENDENT: a tree burn rides a physical sword. That is
// the whole point of the node, and it is why this cannot be folded into
// ELEMENT_EFFECTS.
//
// SHOCK IS THE DANGEROUS ONE, and it is safe here for exactly one reason: it
// goes through stampRider, hence through applyShockInterrupt, hence through the
// per-target NON-REFRESHING immunity window. Read the file header if that reads
// like an implementation detail. SOMET-480 excluded shock from debuff affixes
// because an on-hit shock with no window is a permanent stunlock, and a tree
// rider fires far more often than any lightning weapon can: the window is what
// makes hit RATE irrelevant, since it is stamped once per landed interrupt and
// never pushed forward, guaranteeing the target
// (SHOCK_IMMUNITY_MS - SHOCK_INTERRUPT_MS) = 2.6s of control per interrupt no
// matter how fast it is being hit.
//
// Writing `target._interruptedUntil` directly here — the obvious inlining, and
// the one that "simplifies away" a function call — restores the chain-lock and
// leaves every other test in this file green. `a tree shock rider cannot
// chain-lock a player` in authority_effects.test.js is what fails.
//
// Returns the keys actually stamped, so a caller can assert on the hit rather
// than on the configuration.
function applyHitStatuses(target, statuses, now, sourceId) {
  if (!statuses || statuses.length === 0) return null;
  if (isUntargetable(target, now)) return null; // Amber Stance
  let applied = null;
  for (const s of statuses) {
    // A rider with a chance: a weapon's own ({ status: 'stun', chance, ms }), or a trigger affix's ("enemies you
    // hit may ignite": { status: 'burn', chance }). Burn, chill and shock are stamped exactly as the tree's
    // always-on ones are, so refresh-not-stack and the shock immunity window still hold.
    if (s && typeof s === 'object') {
      if (s.status === 'stun') {
        if (skillBalance.roll() < s.chance && applyStun(target, s.ms, now)) (applied || (applied = [])).push('stun');
      } else {
        const rider = STATUS_EFFECTS[s.status];
        if (rider && skillBalance.roll() < s.chance) {
          stampRider(target, rider, now, sourceId);
          (applied || (applied = [])).push(rider.key);
        }
      }
      continue;
    }
    const spec = STATUS_EFFECTS[s];
    // An unknown status is skipped, not defaulted: the tree's authored set is
    // validated at seed time, and silently substituting some other rider for a
    // typo is how a node ends up doing the wrong thing rather than nothing.
    if (!spec) continue;
    stampRider(target, spec, now, sourceId);
    (applied || (applied = [])).push(spec.key);
  }
  return applied;
}

module.exports = {
  applyEffect,
  applyCharm,
  charmerOf,
  CHARMED,
  applyElementEffect,
  applyHitStatuses,
  stampRider,
  ELEMENT_EFFECTS,
  STATUS_EFFECTS,
  tickEffects,
  hasEffect,
  effectMagnitude,
  activeEffectKeys,
  BURN,
  CHILL,
  SHOCK,
  BURN_DURATION_MS,
  BURN_MAGNITUDE,
  BURN_TICK_MS,
  CHILL_DURATION_MS,
  CHILL_MAGNITUDE,
  SHOCK_DURATION_MS,
  SHOCK_MAGNITUDE,
  SHOCK_MANA_DRAIN,
  SHOCK_TICK_MS,
  applyShockInterrupt,
  applyStun,
  applyStrongest, applySlow, applyRoot, applySilence, applyFear, isCcImmune,
  BLEED, POISON, WEAKEN, SUNDER,
  isStunned,
  STUN_IMMUNITY_MS,
  MARKED,
  canAct,
  clearInterrupt,
  SHOCK_INTERRUPT_MS,
  SHOCK_IMMUNITY_MS,
};
