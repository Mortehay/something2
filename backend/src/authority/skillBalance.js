'use strict';

const C = require('../services/progressionConstants.js');
const spec = require('../../seeds/data/skillSpec.js');
const { HITS, effectsOf } = require('../../seeds/data/skillEffects.js');

// The server's rules for skills: how often one may be cast, how hard it hits, and
// what a buff really does. world.castSkill used to read all three off the skill's
// description text (the first "NN%" became the damage, the word "HP" made a buff a
// 25% heal) and trusted the client for cooldowns. Everything here is explicit data.

// ---- cooldowns -------------------------------------------------------------
// The client enforces `cooldown || 1` seconds; the server now enforces the same, a
// little loose so a message delayed by the network is not refused. A channelled
// skill ticks every 250 ms on the client; the floor stops a modified client casting
// it faster than that.
const COOLDOWN_SLACK = 0.85;
const CHANNEL_GAP_MS = 230;

function minGapMs(skill, cooldownMult = 1) {
  if (skill.channeled) return CHANNEL_GAP_MS;
  const mult = Number.isFinite(cooldownMult) && cooldownMult > 0 ? cooldownMult : 1;
  return Math.round((Number(skill.cooldown) || 1) * 1000 * COOLDOWN_SLACK * mult);
}

// The haste multiplier of one skill's cooldown, from the player's derived stats
// (playerStats.js skillCooldownMults). Only damaging skills are hasted: a faster
// buff would be more uptime, which is a different balance question.
function skillCooldownMultOf(stats, skill) {
  const m = stats && stats.skillCooldownMult;
  if (!m || !skill) return 1;
  if (skill.type === 'melee') return m.melee || 1;
  if (skill.type === 'magic') return m.spell || 1;
  return 1;
}

// Refuses when the skill is still cooling down; otherwise stamps the next ready time.
function takeCooldown(p, skill, now) {
  if (!p._skillReadyAt) p._skillReadyAt = new Map();
  const readyAt = p._skillReadyAt.get(skill.id) || 0;
  if (now < readyAt) return false;
  p._skillReadyAt.set(skill.id, now + minGapMs(skill, skillCooldownMultOf(p.stats, skill)));
  return true;
}

// ---- damage ----------------------------------------------------------------
// How many separate blows a cast is. The cast's TOTAL damage is skillSpec.castDamage
// (relative to the weapon curve, see there); a multi-hit skill splits that total
// across its hits, so a ten-arrow volley is not ten times as strong as a single
// arrow, it is the same damage in pieces (and each piece rolls its own statuses).
const MULTI_HIT = Object.fromEntries(Object.entries(HITS).map(([id, hits]) => [id, { hits }]));

// { base, hits }: base is the per-hit damage with the weapon share at the level's
// AVERAGE weapon (the neutral case); skillHitDamage below applies the real weapon.
function baseDamageOf(skill) {
  const multi = MULTI_HIT[skill.id]
    || (/multishot|triple/.test(skill.id) ? { hits: 3 } : null);
  const hits = multi ? multi.hits : 1;
  return { base: spec.castDamage(skill) / hits, hits };
}

// ---- weapon scaling --------------------------------------------------------
// A skill's damage is its own fixed number PLUS a share of the equipped weapon's
// damage:   total = skillBase + weaponDamage * scaling
// e.g. base 10, weapon 50, scaling 10% -> 10 + 50 * 0.10 = 15. Nothing in hand
// (or a weapon with no damage) adds nothing. It is read from the weapon at the
// moment of the cast, so swapping or removing a weapon takes effect at once.
// A skill can set its own `weaponScaling` (a fraction); the rest use the default.
const DEFAULT_WEAPON_SCALING = 0.10;
// Weapon skills lean on the weapon more than spells do; a curse barely at all.
const WEAPON_SCALING_BY_TYPE = { melee: 0.15, magic: 0.10, debuff: 0.05 };

function weaponScalingOf(skill) {
  const own = Number(skill && skill.weaponScaling);
  if (skill && skill.weaponScaling != null && Number.isFinite(own) && own >= 0) return own;
  const byType = skill && WEAPON_SCALING_BY_TYPE[skill.type];
  return byType != null ? byType : DEFAULT_WEAPON_SCALING;
}

// { base, hits, bonus }. The cast's damage is skillSpec.castDamage -- what the
// level's average weapon would do auto-attacking for the skill's cooldown, times
// the power ratio. A share of it (the weapon scaling: melee 15%, magic 10%, curse
// 5%) comes from the weapon actually held instead of the average one, so a better
// weapon makes the skill hit harder and a bare hand loses only that share.
// `bonus` is how far the real weapon moved the whole cast from the neutral number.
function skillHitDamage(skill, weaponDamage) {
  const { hits } = baseDamageOf(skill);
  const cast = spec.castDamage(skill);
  const share = weaponScalingOf(skill);
  const wd = Number(weaponDamage);
  const lvl = Number(skill.reqLvl) || 1;
  const fromWeapon = Number.isFinite(wd) && wd > 0
    ? wd * (cast / spec.autoHitAt(lvl)) * share
    : 0;
  const total = cast * (1 - share) + fromWeapon;
  return { base: total / Math.max(1, hits), hits, bonus: total - cast };
}

// ---- skill element ---------------------------------------------------------
// ONE element per skill, used both for the damage multiplier (the player's
// per-element damage nodes) and for the creature's mitigation. They used to
// differ: the multiplier read `skill.element` (undefined -> physical) while the
// hit was typed by a per-class default, so a Druid's lightning-typed skills were
// boosted by PHYSICAL nodes and ignored her lightning nodes.
function skillElementOf(skill) {
  if (skill.element) return skill.element;
  switch (skill.class) {
    case 'Mage': return 'fire';
    case 'Druid': return skill.type === 'melee' ? 'physical' : 'lightning';
    case 'Cultist': return 'arcane';
    default: return 'physical';
  }
}

// The damage multiplier for that element. An element the table does not know
// (the Cultist's shadow has no damage nodes) falls back to the physical one, as
// every skill effectively did before, rather than to 1.
function skillElementMult(stats, element) {
  const t = stats && stats.damageMult;
  if (!t) return 1;
  const v = Number.isFinite(t[element]) ? t[element] : t.physical;
  return Number.isFinite(v) ? v : 1;
}

// ---- main-attribute scaling ------------------------------------------------
// The stat multiplier of one skill cast: 1 + SKILL_PER_MAIN_STAT per point of the
// SKILL's own attribute above base. The attribute is `skill.attribute` (set per
// skill in seeds/data/skills.js); a skill without one takes its class's main
// attribute (progressionConstants CLASS_MAIN_STAT). A class not in that table
// keeps the older split -- STR for a melee skill, INT for the rest -- so a skill
// authored for some other class is not silently unscaled. `stats` is the
// derivePlayerStats bundle, which carries the six attributes as plain numbers.
function skillAttributeOf(skill) {
  const own = skill && skill.attribute;
  if (own && C.STAT_KEYS.includes(own)) return own;
  return C.CLASS_MAIN_STAT[skill && skill.class] || null;
}

function skillStatMult(stats, skill) {
  const main = skillAttributeOf(skill);
  if (main) {
    const v = Number(stats && stats[main]);
    const above = Number.isFinite(v) ? Math.max(0, v - C.BASE_STAT) : 0;
    return Math.round((1 + C.SKILL_PER_MAIN_STAT * above) * 10000) / 10000;
  }
  const fallback = skill && skill.type === 'melee' ? stats && stats.meleeMult : stats && stats.spellMult;
  return fallback || 1;
}

// The tree rule that adds damage to skills of each attribute. A literal table
// (not a template string) so the source gate in passive_rules.test.js can see that
// every one of these rules has a reader.
// +fraction on this skill's damage from the node rule for the skill's attribute.
// Spelled out as property reads (not a computed key) so that every one of the six
// rules visibly has a reader -- passive_rules.test.js's source gate looks for that.
function skillAttributeDamageBonus(stats, skill) {
  const r = stats && stats.rules;
  if (!r) return 0;
  const byAttribute = {
    strength: r.strengthSkillDamage,
    dexterity: r.dexteritySkillDamage,
    constitution: r.constitutionSkillDamage,
    intelligence: r.intelligenceSkillDamage,
    wisdom: r.wisdomSkillDamage,
    charisma: r.charismaSkillDamage,
  };
  const v = Number(byAttribute[skillAttributeOf(skill)]);
  return Number.isFinite(v) ? v : 0;
}

// ---- life leech ------------------------------------------------------------
// Heals a share of one cast's damage, once per cast, and never more than a small
// slice of max HP: a channel drains many times a second.
const LEECH_SKILL_SHARE = 0.35;
const LEECH_CAP_FRACTION = 0.01;
const LEECH_SKILL_RE = /soul_drain|sacrificial|siphon|leech|blood_harvest/;

function leechHeal(p, skill, damage) {
  // A skill with a `lifesteal` effect in the table heals through skillEffectsApply
  // (its own share and cap); the id regex is only the fallback for the rest.
  const tabled = effectsOf(skill.id).some((e) => e.k === 'lifesteal');
  let share = !tabled && LEECH_SKILL_RE.test(skill.id) ? LEECH_SKILL_SHARE : 0;
  if (p._buffMods && p._buffMods.leech) share = Math.max(share, p._buffMods.leech);
  // The tree's skillLeech stacks on top, and widens the per-cast cap with it: a 5%
  // node that the 1%-of-max-HP cap flattened to nothing would be a dead node.
  const treeLeech = Math.max(0, Number(treeRules(p).skillLeech) || 0);
  share += treeLeech;
  if (share <= 0) return 0;
  const cap = Math.max(3, Math.round((p.maxHp || 100) * LEECH_CAP_FRACTION * (1 + 10 * treeLeech)));
  return Math.min(cap, Math.max(1, Math.round(damage * share)));
}


// ---- weapons ---------------------------------------------------------------
// A weapon family adds one mechanic that suits it. The family is the last word of
// the item name ("iron-mace", "Steel Dagger"); a bare fixture name like "bow" has
// no family, so test weapons stay deterministic.
//   stun  { chance, ms }  a landed hit may stun the target
//   crit  chance          a swing or shot may be a critical hit
const WEAPON_TRAITS = {
  mace: { stun: { chance: 0.2, ms: 1000 } },
  quarterstaff: { stun: { chance: 0.1, ms: 600 } },
  dagger: { crit: 0.15 },
  bow: { crit: 0.10 },
  crossbow: { crit: 0.08 },
};
const FAMILY_RE = /[-_ ](mace|quarterstaff|dagger|crossbow|bow)$/i;

function weaponTraits(w) {
  if (!w || typeof w.name !== 'string') return null;
  const m = FAMILY_RE.exec(w.name);
  return m ? WEAPON_TRAITS[m[1].toLowerCase()] : null;
}

// The on-hit statuses a weapon adds to the tree's own (a plain array or null).
function weaponHitStatuses(w, base) {
  const t = weaponTraits(w);
  if (!t || !t.stun) return base || null;
  return [...(base || []), { status: 'stun', chance: t.stun.chance, ms: t.stun.ms }];
}

// ---- randomness and crits --------------------------------------------------
let rng = Math.random;
function setRng(fn) { rng = typeof fn === 'function' ? fn : Math.random; }
function roll() { return rng(); }

const BASE_CRIT_DMG = 1.5;

// The most a player can dodge through the tree alone, however many nodes stack.
const MAX_TREE_DODGE = 0.5;

// A player's passive-tree rules, or an empty object when there are none (a
// creature, or a test player whose stats carry no rules). Callers read a rule off
// the result with `|| 0`, because these rules are all `sum` and 0 is the identity.
function treeRules(p) {
  return (p && p.stats && p.stats.rules) || {};
}

// The damage multiplier of one outgoing hit: 1, or the crit multiplier. Chance comes
// from the weapon family and the running buffs; a skill that is "guaranteed" (the
// first strike out of stealth, Elemental Focus charges) always crits.
function rollCrit(p, opts = {}) {
  const m = p._buffMods;
  let forced = false;
  if (p._stealthed) {
    forced = true;
    p._stealthed = false;
    removeBuff(p, 'arc_camouflage');
  }
  if (!forced && opts.spell && m && m.critNext > 0) {
    for (const b of p.buffs.values()) {
      if (b.fx && b.fx.critNext > 0) { b.fx.critNext -= 1; if (b.fx.critNext <= 0) removeBuff(p, b.id); break; }
    }
    forced = true;
  }
  if (!forced) {
    const fam = opts.weapon ? weaponTraits(opts.weapon) : null;
    const chance = Math.min(1, ((fam && fam.crit) || 0) + (m ? m.crit : 0) + (treeRules(p).critChance || 0));
    if (chance <= 0 || rng() >= chance) return 1;
  }
  return BASE_CRIT_DMG + (m ? m.critDmg : 0) + (treeRules(p).critDamage || 0);
}

// ---- buffs -----------------------------------------------------------------
// What each buff skill does, as data. Fields:
//   dur        seconds the buff lasts
//   dealt      x outgoing damage            taken       x damage taken
//   takenMagic x damage taken from non-physical elements
//   lowHpTaken x damage taken while under 30% HP
//   speed      x movement speed             atk         x attack / cast rate
//   manaRegen  x mana regeneration          leech       share of skill damage healed
//   hot        max-HP fraction healed per second for the duration
//   heal       max-HP fraction healed at once (healFlat: a flat amount)
//   mana       max-mana fraction restored at once (manaShield: share of damage paid from mana)
//   absorbPts  damage soaked before it reaches life (a pool)
//   absorbHits hits negated outright (absorbMagicOnly: non-physical hits only)
//   hpFloor    life cannot fall below 1       physImmune  physical hits do nothing
//   ccImmune   no stun, no slow               curseImmune no burn, no charm
//   crit       + crit chance                  critDmg     + crit damage multiplier
//   critNext   the next N spells always crit  nextMult    the next spell hits x as hard
//   dodge/parry chance to avoid a hit         counter     damage thrown back at what you dodged
//   reflect    share of any hit sent back     reflectPhys share of a physical hit sent back
//   hpMult     x max HP while it lasts        reach       x melee reach
//   stealth    monsters do not notice you; the first attack out of it crits
//   sniper     +10% damage per second standing still (cap +50%)
//   stackAtk   +attack rate per swing (up to maxStacks, gone after 4 s idle)
//   aura       { radius, element } damages everything near you every second (the damage is
//              worked out at cast time like a skill's, see world.castSkill)
//   revive     max-HP fraction you come back with when killed (once)
//   form       a druid shape; only one at a time, recast to leave it
//   formOnly   the timed part only applies while in a form
//   trap / mark / transfuse   handled by the world (it needs the creatures)
// A buff skill with no entry here is accepted and listed, but does nothing.
// ---- trap and aura damage (balance knobs) -------------------------------------
// A trap or an aura is built from the same curve as a direct damaging cast of the same
// level and cooldown (world.castSkill), then scaled by these. 0.5 = half of that cast,
// per single target. The skill descriptions say "half" (seeds/data/skillDescriptions.js):
// change the words together with the numbers.
//   TRAP_DAMAGE_SCALE  each trap that is laid (every placement is its own cast)
//   AURA_DAMAGE_SCALE  one aura over its FULL duration, spread over its seconds
const TRAP_DAMAGE_SCALE = 0.5;
const AURA_DAMAGE_SCALE = 0.5;

const FORM_DUR = 7200;
const BUFFS = {
  war_battle_shout: { dur: 20, dealt: 1.2 },
  war_shield_wall: { dur: 8, taken: 0.7 },
  war_iron_will: { dur: 6, ccImmune: true },
  war_bloodlust_stance: { dur: 30, stackAtk: 0.03, maxStacks: 10 },
  war_colossus_stance: { dur: 15, hpMult: 1.3, reach: 1.25 },
  war_unstoppable: { dur: 1, heal: 0.25 },
  war_last_stand: { dur: 4, hpFloor: true },
  war_steel_tempering: { dur: 30, taken: 0.85 },
  war_duelist_focus: { dur: 12, parry: 0.25, crit: 0.1, critDmg: 0.5 },
  war_banner_of_victory: { dur: 35, hot: 0.02 },
  mag_mana_shield: { dur: 30, manaShield: 0.7 },
  mag_ice_armor: { dur: 30, taken: 0.85 },
  mag_immolation_aura: { dur: 20, aura: { radius: 150, element: 'fire' } },
  mag_haste: { dur: 10, speed: 1.35, atk: 1.35 },
  mag_arcane_brilliance: { dur: 30, dealt: 1.25 },
  mag_mana_surge: { dur: 1, mana: 0.4 },
  mag_elemental_focus: { dur: 30, critNext: 3 },
  mag_spell_ward: { dur: 30, absorbHits: 2, absorbMagicOnly: true },
  mag_ethereal_form: { dur: 5, physImmune: true },
  mag_empower_elements: { dur: 15, dealt: 1.3 },
  mnk_fast_mana_aura: { dur: 30, manaRegen: 2 },
  mnk_jade_body: { dur: 10, takenMagic: 0.6 },
  mnk_drunken_brawler_stance: { dur: 30, dodge: 0.35, counter: 12 },
  mnk_inner_peace: { dur: 4, hot: 0.1 },
  mnk_tiger_stance: { dur: 30, speed: 1.25, atk: 1.3 },
  mnk_touch_of_life: { dur: 1, heal: 0.3 },
  mnk_diamond_skin: { dur: 20, absorbPts: 500 },
  mnk_zen_focus: { dur: 8, ccImmune: true },
  mnk_wind_blessing: { dur: 15, speed: 1.2 },
  mnk_karma_redirection: { dur: 10, reflect: 0.5 },
  cul_blood_pact: { dur: 60, dealt: 1.25, taken: 0.9 },
  cul_bone_armor: { dur: 30, absorbHits: 3 },
  cul_fanatic_frenzy: { dur: 12, atk: 'lowhp' },
  cul_vampiric_embrace: { dur: 15, leech: 0.3 },
  cul_undead_resilience: { dur: 60, lowHpTaken: 0.5 },
  cul_dark_blessing: { dur: 30, curseImmune: true },
  cul_martyrdom_aura: { dur: 60, dealt: 'missing' },
  cul_life_transfusion: { dur: 1, transfuse: 0.2 },
  cul_abyssal_cloak: { dur: 15, speed: 1.4 },
  cul_blood_rebirth: { dur: 600, revive: 0.4 },
  arc_rapid_fire: { dur: 8, atk: 1.7 },
  arc_eagle_eye: { dur: 20, crit: 0.2, range: 256 },
  arc_camouflage: { dur: 6, stealth: true },
  arc_cheetah_stride: { dur: 12, speed: 1.45 },
  arc_bear_trap: { dur: 1, trap: 'bear' },
  arc_explosive_trap: { dur: 1, trap: 'explosive' },
  arc_tar_trap: { dur: 1, trap: 'tar' },
  arc_hunters_instinct: { dur: 1, mark: { radius: 380, ms: 20000, vuln: 0.15 } },
  arc_tailwind_aura: { dur: 60, speed: 1.15, dodge: 0.15 },
  arc_sniper_stance: { dur: 30, sniper: true },
  dru_primal_metamorphosis: { dur: 20, healFlat: 180, dealt: 1.3, speed: 1.35, formOnly: true },
  dru_bear_form: { dur: FORM_DUR, form: 'bear', hpMult: 1.3, taken: 0.65 },
  dru_hawk_form: { dur: FORM_DUR, form: 'hawk', speed: 1.3, dodge: 0.2 },
  dru_wolf_form: { dur: FORM_DUR, form: 'wolf', atk: 1.25, crit: 0.15 },
  dru_mark_of_the_wild: { dur: 1800, dealt: 1.1, hpMult: 1.1 },
  dru_barkskin: { dur: 10, taken: 0.7 },
  dru_rejuvenation: { dur: 12, hot: 0.03 },
  dru_tranquility: { dur: 6, hot: 0.06 },
  dru_thorns_aura: { dur: 60, reflectPhys: 0.2 },
  dru_natures_swiftness: { dur: 30, nextMult: 2 },
  dru_healing_touch: { dur: 1, heal: 0.3 },
};

// Ceilings on stacked buffs. Dodge matches the passive tree's own cap (MAX_TREE_DODGE
// 0.5, a little higher here because a buff is temporary); incoming damage can never
// be cut below MIN_TAKEN_FRACTION of what it was, however many "takes less" stack.
const BUFF_CAPS = Object.freeze({ dealt: 2.0, speed: 1.8, atk: 2.5, avoid: 0.6, xp: 2.0 });
const MIN_TAKEN_FRACTION = 0.35;

const LOW_HP = 0.3;
const SNIPER_STEP = 0.1;
const SNIPER_CAP = 0.5;
const BLOODLUST_IDLE_MS = 4000;

// 'bear' | 'hawk' | 'wolf' while shapeshifted, else null.
function activeForm(p) {
  if (!p.buffs) return null;
  for (const b of p.buffs.values()) if (b.fx && b.fx.form) return b.fx.form;
  return null;
}

function hasForm(p) {
  if (!p.buffs) return false;
  for (const b of p.buffs.values()) if (b.fx && b.fx.form) return true;
  return false;
}

// Dynamic values need the caster's state at cast time.
function resolveEffects(p, spec) {
  const fx = { ...spec };
  const maxHp = p.maxHp || 100;
  if (fx.atk === 'lowhp') fx.atk = 1 + Math.max(0, Math.min(1, 1 - p.hp / maxHp));
  if (fx.dealt === 'missing') {
    // +15% for every 20% of life missing.
    fx.dealt = 1 + 0.15 * Math.floor(Math.max(0, 1 - p.hp / maxHp) / 0.2 + 1e-9);
  }
  if (fx.stackAtk) fx.stacks = 0;
  // Druid forms: the passive tree's formPower scales each form's own bonus
  // (a share on top of the multiplier / chance it already has), capped at +100%.
  if (fx.form) {
    const fp = Math.max(0, Math.min(1, Number(p.stats && p.stats.rules && p.stats.rules.formPower) || 0));
    if (fp > 0) {
      const k = 1 + fp;
      if (fx.hpMult) fx.hpMult = 1 + (fx.hpMult - 1) * k;
      if (fx.taken) fx.taken = Math.max(0.2, 1 - (1 - fx.taken) * k);
      if (fx.speed) fx.speed = 1 + (fx.speed - 1) * k;
      if (fx.atk && typeof fx.atk === 'number') fx.atk = 1 + (fx.atk - 1) * k;
      if (fx.dodge) fx.dodge = Math.min(0.6, fx.dodge * k);
      if (fx.crit) fx.crit = Math.min(0.6, fx.crit * k);
    }
  }
  return fx;
}

// Rebuild the multipliers the hot paths read (debuffDamageMult, playerSpeedMult,
// applyAttackCooldown, castSkill, applyDamage). Null when no buff is running.
function refreshBuffMods(p) {
  if (!p.buffs || p.buffs.size === 0) { p._buffMods = null; return; }
  const m = {
    dealt: 1, speed: 1, atk: 1, manaRegen: 1, leech: 0, crit: 0, critDmg: 0, critNext: 0,
    avoid: 0, reflect: 0, reflectPhys: 0, counter: 0, reach: 1, nextMult: 1, range: 0, xp: 1,
  };
  let keep = 1;
  for (const b of p.buffs.values()) {
    const e = b.fx;
    if (!e) continue;
    if (e.dealt) m.dealt *= e.dealt;
    if (e.speed) m.speed *= e.speed;
    if (e.atk) m.atk *= e.atk;
    if (e.stackAtk) m.atk *= 1 + e.stackAtk * (e.stacks || 0);
    if (e.sniper) m.dealt *= 1 + Math.min(SNIPER_CAP, SNIPER_STEP * (p._stillSec || 0));
    if (e.manaRegen) m.manaRegen *= e.manaRegen;
    if (e.xp) m.xp *= e.xp;
    if (e.leech) m.leech = Math.max(m.leech, e.leech);
    if (e.crit) m.crit += e.crit;
    if (e.critDmg) m.critDmg += e.critDmg;
    if (e.critNext) m.critNext += e.critNext;
    if (e.dodge) keep *= 1 - e.dodge;
    if (e.parry) keep *= 1 - e.parry;
    if (e.counter) m.counter = Math.max(m.counter, e.counter);
    if (e.reflect) m.reflect = Math.max(m.reflect, e.reflect);
    if (e.reflectPhys) m.reflectPhys = Math.max(m.reflectPhys, e.reflectPhys);
    if (e.reach) m.reach *= e.reach;
    if (e.nextMult) m.nextMult *= e.nextMult;
    if (e.range) m.range += e.range;
  }
  // Buffs from different skills multiply, and nothing stopped the product: five
  // damage buffs made x4. These ceilings leave the stacking worth doing and not
  // worth stacking without limit. (Defence has its own floor in mitigateIncoming.)
  m.dealt = Math.min(BUFF_CAPS.dealt, m.dealt);
  m.speed = Math.min(BUFF_CAPS.speed, m.speed);
  m.atk = Math.min(BUFF_CAPS.atk, m.atk);
  m.xp = Math.min(BUFF_CAPS.xp, m.xp);
  m.avoid = Math.min(BUFF_CAPS.avoid, 1 - keep);
  p._buffMods = m;
}

// Changes max life without creating (or destroying) life: current life keeps the same
// FRACTION of the bar. Adding the raw points used to make every form toggle or buff
// recast a free heal.
function resizeMaxHp(p, delta) {
  const old = p.maxHp;
  const next = Math.max(1, old + delta);
  p.maxHp = next;
  if (!(p.hp > 0) || !(old > 0)) return;
  let hp = Math.max(Math.min(p.hp, 1), (p.hp * next) / old);
  if (Math.abs(hp - Math.round(hp)) < 1e-6) hp = Math.round(hp); // no float drift over many toggles
  p.hp = Math.min(next, hp);
}

// Buffs that exist only on top of a shape end with the last shape.
function dropFormOnly(p) {
  if (!p.buffs || hasForm(p)) return;
  for (const [id, b] of [...p.buffs]) if (b.fx && b.fx.formOnly) removeBuff(p, id);
}

// Drops a buff and undoes what it did to the caster. `swapping`: a shape is being taken off
// only to put another on, so the form-only buffs stay.
function removeBuff(p, id, { swapping = false } = {}) {
  const b = p.buffs && p.buffs.get(id);
  if (!b) return;
  p.buffs.delete(id);
  const e = b.fx;
  if (e && e.hpAdd) {
    p._buffHpAdd = Math.max(0, (p._buffHpAdd || 0) - e.hpAdd);
    resizeMaxHp(p, -e.hpAdd);
  }
  if (e && e.stealth) p._stealthed = false;
  refreshBuffMods(p);
  if (e && e.form && !swapping) dropFormOnly(p);
}

// ---- carrying buffs from one world to the next ------------------------------------------------
// A buff lives on the player object, and a player object lives in ONE world: changing location (a
// portal, a door, a waypoint) is a fresh join and a new object, so every form and every long buff
// used to vanish on arrival and had to be cast again. The server stashes a leaving player's buffs
// here and puts them back on arrival (server.js). Durations are measured on the wall clock across
// the gap (a world's own clock starts at its own zero), so a buff keeps running down while the
// player is between worlds and is gone if it ran out.
//
// What is NOT carried: a stealth (it is a short, position-bound state that must not outlive the
// spot it was cast in) and anything with no time left. Per-fight counters (stacks, a sniper's
// stillness) start again.

// The buffs worth carrying, with what is left of each as milliseconds on `worldNow`'s clock.
function exportBuffs(p, worldNow) {
  if (!p || !p.buffs || p.buffs.size === 0) return [];
  const out = [];
  for (const b of p.buffs.values()) {
    if (!b || !b.fx || b.fx.stealth) continue;
    const remainingMs = b.expiresAt - worldNow;
    if (!(remainingMs > 0)) continue;
    const fx = { ...b.fx };
    // Per-fight state does not travel.
    if (fx.stacks !== undefined) fx.stacks = 0;
    delete fx.lastAt;
    out.push({
      id: b.id, nameUk: b.nameUk, nameEn: b.nameEn, icon: b.icon, iconColor: b.iconColor,
      durationMs: b.durationMs, remainingMs, fx,
    });
  }
  return out;
}

// Put carried buffs on `p` (a freshly joined player) on the NEW world's clock. `list` is
// exportBuffs' output with each remainingMs already reduced by the time spent away; entries with
// nothing left are skipped. A buff that raised max hp (a bear form) raises it again here, the way
// casting it did, so it can expire cleanly later. Returns how many were restored.
function importBuffs(p, list, worldNow) {
  if (!p || !Array.isArray(list)) return 0;
  let n = 0;
  for (const c of list) {
    if (!c || !c.fx || !(c.remainingMs > 0)) continue;
    if (!p.buffs) p.buffs = new Map();
    // One of a kind: if the new player already has it (the world boon is re-applied on join), the
    // carried copy does not stack on top.
    if (p.buffs.has(c.id)) continue;
    const fx = { ...c.fx };
    if (fx.hpAdd) {
      resizeMaxHp(p, fx.hpAdd);
      p._buffHpAdd = (p._buffHpAdd || 0) + fx.hpAdd;
    }
    const durationMs = c.durationMs > 0 ? c.durationMs : c.remainingMs;
    p.buffs.set(c.id, {
      id: c.id, nameUk: c.nameUk, nameEn: c.nameEn, icon: c.icon || '✨', iconColor: c.iconColor || '#fbbf24',
      startedAt: worldNow - (durationMs - c.remainingMs), durationMs, expiresAt: worldNow + c.remainingMs, fx,
    });
    n += 1;
  }
  if (n > 0) {
    refreshBuffMods(p);
    dropFormOnly(p); // the shape may have run out on the way while a form-only buff did not
  }
  return n;
}

// A stash of leaving players' buffs, keyed by character (never by account: switching character must
// not hand one character's forms to another). Wall-clock based, so it needs no world.
//   stash(key, p, worldNow, wallNow)   remember what `p` carries (replaces an older entry; nothing
//                                      worth carrying clears it)
//   take(key, wallNow)                 the buffs still running, reduced by the time away; the entry is
//                                      consumed
class BuffCarrier {
  constructor() { this._byKey = new Map(); }

  stash(key, p, worldNow, wallNow = Date.now()) {
    if (key == null) return 0;
    const list = p && p.hp > 0 ? exportBuffs(p, worldNow) : [];
    if (list.length === 0) { this._byKey.delete(String(key)); return 0; }
    this._byKey.set(String(key), { at: wallNow, list });
    return list.length;
  }

  take(key, wallNow = Date.now()) {
    if (key == null) return [];
    const k = String(key);
    const e = this._byKey.get(k);
    if (!e) return [];
    this._byKey.delete(k);
    const away = Math.max(0, wallNow - e.at);
    return e.list.map((b) => ({ ...b, remainingMs: b.remainingMs - away })).filter((b) => b.remainingMs > 0);
  }

  get size() { return this._byKey.size; }
}

// A buff skill was cast: its instant restores, then the timed effect. Returns the
// spec when the world has more to do (trap, mark, transfuse), else null.
// Which fields of a buff are "how much good it does": scaled by the skill's paid
// level. Durations, costs and cooldowns are not power, so they stay as authored.
const POTENCY_NUMERIC_FIELDS = ['heal', 'healFlat', 'mana', 'hot', 'absorbPts'];

// A buff's spec at a given skill-level multiplier `potency` (1 = unlevelled). The
// multipliers (dealt, atk) scale their EXCESS over 1 (a x1.15 buff at +10% power is
// x1.165, not x1.265); `taken` scales its reduction the same way, bounded so a damage
// reduction cannot reach immunity.
function withPotency(spec, potency) {
  const k = Number(potency);
  if (!(k > 1)) return spec;
  const out = { ...spec };
  for (const f of POTENCY_NUMERIC_FIELDS) if (typeof out[f] === 'number') out[f] = out[f] * k;
  if (typeof out.dealt === 'number' && out.dealt > 1) out.dealt = 1 + (out.dealt - 1) * k;
  if (typeof out.atk === 'number' && out.atk > 1) out.atk = 1 + (out.atk - 1) * k;
  if (typeof out.taken === 'number' && out.taken < 1) out.taken = Math.max(0.2, 1 - (1 - out.taken) * k);
  return out;
}

// A timed buff that is not a skill (an event reward: the World Boss's Victor's Boon).
// Goes through the same p.buffs / refreshBuffMods path as a cast buff, so the ceilings
// apply and the client lists it like any other. `meta` = { id, nameEn, nameUk, icon,
// iconColor }, `fx` the effect fields refreshBuffMods reads (dealt, speed, xp ...).
function grantTimedBuff(p, meta, fx, durMs, now) {
  if (!p || !(durMs > 0)) return false;
  if (!p.buffs) p.buffs = new Map();
  if (p.buffs.has(meta.id)) removeBuff(p, meta.id);
  p.buffs.set(meta.id, {
    id: meta.id, nameUk: meta.nameUk, nameEn: meta.nameEn,
    icon: meta.icon || '✨', iconColor: meta.iconColor || '#fbbf24',
    startedAt: now, durationMs: durMs, expiresAt: now + durMs, fx: { ...fx },
  });
  refreshBuffMods(p);
  return true;
}

function castBuff(p, skill, now, potency = 1) {
  const baseSpec = BUFFS[skill.id];
  if (!baseSpec) return null;
  const spec = withPotency(baseSpec, potency);
  if (!p.buffs) p.buffs = new Map();

  // A druid shape is a toggle: casting the one you wear takes it off, casting
  // another swaps.
  if (spec.form) {
    const wasThis = p.buffs.has(skill.id);
    for (const [id, b] of [...p.buffs]) if (b.fx && b.fx.form) removeBuff(p, id, { swapping: !wasThis });
    if (wasThis) return null;
  }
  if (p.buffs.has(skill.id)) removeBuff(p, skill.id);
  const maxHp = p.maxHp || 100;

  if (spec.heal) p.hp = Math.min(p.maxHp, p.hp + Math.round(maxHp * spec.heal));
  if (spec.healFlat) p.hp = Math.min(p.maxHp, p.hp + spec.healFlat);
  if (spec.mana) {
    const maxMana = p.maxMana || 100;
    p.mana = Math.min(maxMana, p.mana + Math.round(maxMana * spec.mana));
  }
  if (spec.formOnly && !hasForm(p)) return null;

  if (spec.dur <= 1 && !spec.hot && !spec.stealth && !spec.hpMult) {
    // Instant effects leave no timed buff behind.
    return spec.trap || spec.mark || spec.transfuse ? spec : null;
  }

  const fx = resolveEffects(p, spec);
  if (fx.hpMult) {
    fx.hpAdd = Math.round(p.maxHp * (fx.hpMult - 1));
    resizeMaxHp(p, fx.hpAdd);
    p._buffHpAdd = (p._buffHpAdd || 0) + fx.hpAdd;
  }
  if (fx.stealth) p._stealthed = true;
  const durMs = spec.dur * 1000;
  p.buffs.set(skill.id, {
    id: skill.id,
    nameUk: skill.nameUk,
    nameEn: skill.nameEn,
    icon: skill.icon || '✨',
    iconColor: skill.iconColor || '#fbbf24',
    startedAt: now,
    durationMs: durMs,
    expiresAt: now + durMs,
    fx,
  });
  refreshBuffMods(p);
  return spec.trap || spec.mark || spec.transfuse ? spec : null;
}

// A buff skill with no entry registers a plain timed marker, as before.
function castUnknownBuff(p, skill, now) {
  if (BUFFS[skill.id]) return false;
  if (!p.buffs) p.buffs = new Map();
  const durSec = Number(skill.duration) || (skill.cooldown ? Math.max(8, Math.min(45, skill.cooldown * 1.5)) : 20);
  p.buffs.set(skill.id, {
    id: skill.id,
    nameUk: skill.nameUk,
    nameEn: skill.nameEn,
    icon: skill.icon || '✨',
    iconColor: skill.iconColor || '#fbbf24',
    startedAt: now,
    durationMs: durSec * 1000,
    expiresAt: now + durSec * 1000,
  });
  return true;
}

// A swing or a cast was made: Bloodlust stacks, a spell uses up Nature's Swiftness.
function noteAction(p, now) {
  if (!p.buffs || p.buffs.size === 0) return;
  let changed = false;
  for (const b of p.buffs.values()) {
    const e = b.fx;
    if (e && e.stackAtk) {
      e.stacks = Math.min(e.maxStacks || 10, (e.stacks || 0) + 1);
      e.lastAt = now;
      changed = true;
    }
  }
  if (changed) refreshBuffMods(p);
}

// The multiplier of the caster's next spell (Nature's Swiftness); consumes it.
function takeSpellMult(p) {
  if (!p._buffMods || p._buffMods.nextMult <= 1) return 1;
  const mult = p._buffMods.nextMult;
  for (const [id, b] of [...p.buffs]) if (b.fx && b.fx.nextMult) removeBuff(p, id);
  return mult;
}

// ---- running buffs ---------------------------------------------------------
// Called every tick for each entity (stepEffects). Drops expired buffs and pays out
// the over-time effects; only a player has a `buffs` map.
function tickBuffs(target, dtMs, now) {
  if (!target.buffs || target.buffs.size === 0) { target._stillSec = 0; return; }
  const dt = dtMs / 1000;
  let dirty = false;

  // How long the player has been standing still (Sniper Stance).
  if (target._lastPos && target._lastPos.x === target.x && target._lastPos.y === target.y) {
    target._stillSec = (target._stillSec || 0) + dt;
  } else {
    target._stillSec = 0;
    target._lastPos = { x: target.x, y: target.y };
  }

  for (const [bid, b] of [...target.buffs]) {
    if (now >= b.expiresAt) { removeBuff(target, bid); continue; }
    const e = b.fx;
    if (!e) continue;
    if (e.hot && target.hp > 0 && target.hp < target.maxHp) {
      target.hp = Math.min(target.maxHp, target.hp + target.maxHp * e.hot * dt);
    }
    if (e.stacks > 0 && now - (e.lastAt || 0) > BLOODLUST_IDLE_MS) { e.stacks = 0; dirty = true; }
    if (e.sniper) dirty = true;
  }
  const extra = target._buffMods && target._buffMods.manaRegen - 1;
  if (extra > 0 && target.stats && target.mana < target.maxMana) {
    target.mana = Math.min(target.maxMana, target.mana + target.stats.manaRegen * extra * dt);
  }
  if (dirty) refreshBuffMods(target);
}

// ---- incoming damage -------------------------------------------------------
// After defense and resistance, through the target's buffs. Returns the damage that
// reaches life. Mutates mana and the absorb pools; queues damage to send back
// (reflect, counter) on target._pendingReflect for the world to deliver.
function mitigateIncoming(target, final, element, source) {
  // A "when you are hit" trigger affix (authority/triggers.js): note that a blow landed, the world's tick delivers it.
  if (source && !target._dotTick && target.stats && Array.isArray(target.stats.triggers)
      && target.stats.triggers.some((t) => t.on === 'hurt')) {
    target._pendingHurt = (target._pendingHurt || 0) + 1;
  }
  // The tree's own defences, before any buff: a blow can be dodged outright, and a
  // share of it sent back. A burn or aura tick is not a blow (same rule as below).
  if (source && !target._dotTick) {
    const dodge = Math.min(MAX_TREE_DODGE, Math.max(0, treeRules(target).dodgeChance || 0));
    if (dodge > 0 && rng() < dodge) {
      // What a dodge is worth: stamina back, and a share of the blow sent home.
      const rules = treeRules(target);
      const st = Number(rules.dodgeStamina) || 0;
      if (st > 0 && target.maxStamina > 0) target.stamina = Math.min(target.maxStamina, (target.stamina || 0) + st);
      const rip = Math.max(0, Number(rules.dodgeRiposte) || 0);
      if (rip > 0 && final > 0) (target._pendingReflect || (target._pendingReflect = [])).push({ source, amount: final * rip, element });
      return 0;
    }
    const reflect = Math.max(0, treeRules(target).reflectShare || 0);
    if (reflect > 0 && final > 0) {
      (target._pendingReflect || (target._pendingReflect = [])).push({ source, amount: final * reflect, element });
    }
  }
  if (!target.buffs || target.buffs.size === 0) return final;
  const physical = element === 'physical';
  const m = target._buffMods;

  // A burn or aura tick is not a blow: nothing to dodge, nothing to reflect.
  if (m && source && !target._dotTick) {
    if (m.reflect > 0 || (physical && m.reflectPhys > 0)) {
      const share = Math.max(m.reflect, physical ? m.reflectPhys : 0);
      (target._pendingReflect || (target._pendingReflect = [])).push({ source, amount: final * share, element });
    }
    if (m.avoid > 0 && rng() < m.avoid) {
      if (m.counter > 0) {
        (target._pendingReflect || (target._pendingReflect = [])).push({ source, amount: m.counter, element: 'physical' });
      }
      return 0;
    }
  }

  const lowHp = target.maxHp > 0 && target.hp / target.maxHp < LOW_HP;
  let dmg = final;
  for (const b of target.buffs.values()) {
    const e = b.fx;
    if (!e) continue;
    if (e.physImmune && physical) return 0;
    if (e.taken) dmg *= e.taken;
    if (e.takenMagic && !physical) dmg *= e.takenMagic;
    if (e.lowHpTaken && lowHp) dmg *= e.lowHpTaken;
  }
  // Stacked "takes less" multipliers stop at a floor (absorbs below still apply).
  dmg = Math.max(dmg, final * MIN_TAKEN_FRACTION);
  for (const [bid, b] of [...target.buffs]) {
    const e = b.fx;
    if (!e || dmg <= 0) continue;
    if (e.absorbHits > 0 && (!e.absorbMagicOnly || !physical)) {
      e.absorbHits -= 1;
      if (e.absorbHits <= 0) removeBuff(target, bid);
      dmg = 0;
      continue;
    }
    if (e.absorbPts > 0) {
      const soaked = Math.min(e.absorbPts, dmg);
      e.absorbPts -= soaked;
      dmg -= soaked;
      if (e.absorbPts <= 0) removeBuff(target, bid);
    }
    if (e.manaShield > 0 && target.mana > 0) {
      // The shield pays the share it can; mana that runs dry stops absorbing.
      const wanted = dmg * e.manaShield;
      const paid = Math.min(wanted, target.mana);
      target.mana -= paid;
      dmg -= paid;
    }
  }
  return dmg;
}

function hasHpFloor(target) {
  if (!target.buffs || target.buffs.size === 0) return false;
  for (const b of target.buffs.values()) if (b.fx && b.fx.hpFloor) return true;
  return false;
}

// True when the target wears a buff with the given flag (ccImmune, curseImmune).
function hasBuffFlag(target, flag) {
  if (!target || !target.buffs || target.buffs.size === 0) return false;
  for (const b of target.buffs.values()) if (b.fx && b.fx[flag]) return true;
  return false;
}

// Blood Rebirth: a player killed while wearing it comes back. Returns the share of
// max HP to return with, or 0.
function takeRevive(p) {
  if (!p.buffs) return 0;
  for (const [id, b] of [...p.buffs]) {
    if (b.fx && b.fx.revive) { const r = b.fx.revive; removeBuff(p, id); return r; }
  }
  return 0;
}

// Buffs that damage everything around the player each second (Immolation Aura).
function auraOf(p) {
  if (!p.buffs || p.buffs.size === 0) return null;
  for (const b of p.buffs.values()) if (b.fx && b.fx.aura) return b.fx.aura;
  return null;
}

module.exports = {
  COOLDOWN_SLACK, CHANNEL_GAP_MS, LEECH_SKILL_SHARE, LEECH_CAP_FRACTION,
  TRAP_DAMAGE_SCALE, AURA_DAMAGE_SCALE,
  BUFFS, MULTI_HIT, LOW_HP, WEAPON_TRAITS, BASE_CRIT_DMG, FORM_DUR,
  skillElementOf, skillElementMult, skillAttributeOf, skillAttributeDamageBonus, skillStatMult, resolveEffects,
  DEFAULT_WEAPON_SCALING, WEAPON_SCALING_BY_TYPE, weaponScalingOf, skillHitDamage,
  minGapMs, skillCooldownMultOf, takeCooldown, baseDamageOf, leechHeal,
  weaponTraits, weaponHitStatuses, setRng, roll, rollCrit,
  castBuff, grantTimedBuff, withPotency, castUnknownBuff, refreshBuffMods, removeBuff, noteAction, takeSpellMult,
  exportBuffs, importBuffs, BuffCarrier,
  tickBuffs, mitigateIncoming, hasHpFloor, hasBuffFlag, takeRevive, auraOf, hasForm, activeForm,
};
