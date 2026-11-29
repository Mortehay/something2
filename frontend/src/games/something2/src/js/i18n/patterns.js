// Fallback translation for server names that are built from templates at runtime and are
// not (or cannot be) listed one by one in uk/content.js. Returns the Ukrainian text, or
// null when no pattern matches. Not wired into t(): i18n.js can call it on a dictionary miss:
//
//   const hit = ...dictionary lookup...;  if (hit === en) { const p = translatePattern(en); if (p) return fill(p, params); }
import { UK } from "./uk/index.js";

const own = (k) => Object.prototype.hasOwnProperty.call(UK, k);
const look = (k) => (own(k) && typeof UK[k] === "string" ? UK[k] : null);

const STAT_ABBR_UK = { STR: "СИЛ", DEX: "СПР", CON: "СТА", INT: "ІНТ", WIS: "МУД", CHA: "ХАР" };

// Server refusals and notices with a value inside (backend authority/*).
const STAT_NAME_UK = {
  str: "СИЛ", strength: "СИЛ", dex: "СПР", dexterity: "СПР", con: "СТА", constitution: "СТА",
  int: "ІНТ", intelligence: "ІНТ", wis: "МУД", wisdom: "МУД", cha: "ХАР", charisma: "ХАР",
};
const OP_UK = {
  equip: "одягнути предмет", unequip: "зняти предмет", join: "увійти в гру", travel: "подорожувати",
  teleportCast: "почати телепорт", socket: "вставити камінь", unsocket: "вийняти камінь",
  pickup: "підібрати", charm: "приручити", buyGem: "купити самоцвіт", importGems: "перенести самоцвіти",
  enchant: "зачарувати", buyScrolls: "купити сувої", upgradeSkill: "покращити вміння",
  drop: "викинути предмет", use: "використати предмет", interact: "взаємодіяти",
  openchest: "відкрити скриню", buy: "купити", sell: "продати", openbank: "відкрити банк",
  deposit: "покласти в скриню", withdraw: "забрати зі скрині",
};
const CHARM_UK = {
  "bosses cannot be charmed": "босів не можна приручити",
  bad_level: "цю істоту не можна приручити",
  over_budget: "не вистачає харизми, щоб утримати ще одну істоту",
};
const named = (s) => look(s) || s;
// The skill requirement lines of backend/seeds/data/skills.js checkGemRequirements.
const STAT_FULL_UK = {
  Strength: "Сила", Dexterity: "Спритність", Constitution: "Статура",
  Intelligence: "Інтелект", Wisdom: "Мудрість", Charisma: "Харизма",
};
const WEAPON_NEED_UK = {
  "Bow / Crossbow": "лук або арбалет",
  "Melee Weapon (Sword, Axe, Spear)": "зброя ближнього бою (меч, сокира, спис)",
  "Staff or Wand": "посох або жезл",
  "Dagger or Knife": "кинджал або ніж",
  "Unarmed or Fists/Quarterstaff": "голі руки, кастети або бойовий посох",
  "Any Weapon": "будь-яка зброя",
};
function requirementList(list) {
  const out = [];
  for (const part of list.split(", ")) {
    let m;
    if ((m = /^Level (\d+)$/.exec(part))) out.push(`рівень ${m[1]}`);
    else if ((m = /^(\d+) (\w+)$/.exec(part)) && STAT_FULL_UK[m[2]]) out.push(`${STAT_FULL_UK[m[2]]} ${m[1]}`);
    else return null;
  }
  return out.join(", ");
}
const questList = (s) => s.replace(/"([^"]+)"/g, (m, title) => `«${named(title)}»`);
const SERVER_PATTERNS = [
  [/^Requires (.+) \(Equipped: (.+)\)$/, (m) => (WEAPON_NEED_UK[m[1]]
    ? `Потрібно: ${WEAPON_NEED_UK[m[1]]} (у руках: ${m[2] === "Unarmed" ? "нічого" : named(m[2])})` : null)],
  [/^Requires completing quests? (".+")$/, (m) => `Спершу виконайте: ${questList(m[1])}`],
  [/^Requires (.+?)(?: and completing quests? (".+"))?$/, (m) => {
    const list = requirementList(m[1]);
    if (!list) return null;
    return m[2] ? `Потрібно: ${list}; а також виконати: ${questList(m[2])}` : `Потрібно: ${list}`;
  }],
  [/^requires level (\d+)$/, (m) => `потрібен рівень ${m[1]}`],
  [/^requires (\d+) ([A-Za-z]+)$/, (m) => {
    const stat = STAT_NAME_UK[m[2].toLowerCase()];
    return stat ? `потрібно ${m[1]} ${stat}` : null;
  }],
  [/^that item goes in (\w+)$/, (m) => `цей предмет одягають у слот «${named(m[1])}»`],
  [/^This chest is empty for you - it fills again in (\d+:\d\d)$/, (m) => `Ця скриня для вас порожня: наповниться знову через ${m[1]}`],
  [/^(.+): nothing to do here right now \(no active quest needs it, or you already used it\)\.$/,
    (m) => `${named(m[1])}: тут зараз нема чого робити (жоден активний квест цього не потребує або ви вже це використали).`],
  [/^Quest reward dropped at your feet: (.+)$/, (m) => `Нагорода за квест лежить біля ваших ніг: ${named(m[1])}`],
  [/^Charm refused: (.+)$/, (m) => `Приручення відхилено: ${CHARM_UK[m[1]] || named(m[1])}`],
  [/^(\w+) failed$/, (m) => (Object.prototype.hasOwnProperty.call(OP_UK, m[1]) ? `Не вдалося ${OP_UK[m[1]]}` : null)],
  [/^(.+) would no longer meet its requirements$/, (m) => `Вимоги перестануть виконуватися для: ${m[1].split(", ").map(named).join(", ")}`],
  [/^a blessed scroll only works past \+(\d+)$/, (m) => `благословенний сувій діє лише після +${m[1]}`],
  [/^you can buy at most (\d+) scrolls at a time$/, (m) => `за раз можна купити не більше ${m[1]} сувоїв`],
  [/^this weapon is already \+(\d+)$/, (m) => `ця зброя вже +${m[1]}`],
  [/^this skill is already level (\d+)$/, (m) => `це вміння вже ${m[1]} рівня`],
];

export function translatePattern(en) {
  if (typeof en !== "string" || !en) return null;
  let m;
  for (const [re, say] of SERVER_PATTERNS) {
    if ((m = re.exec(en))) {
      const out = say(m);
      if (out) return out;
    }
  }
  // "Sinew (STR)" -- passive label with the stat it grants.
  if ((m = /^(.+) \((STR|DEX|CON|INT|WIS|CHA)\)$/.exec(en))) {
    const base = look(m[1]);
    if (base) return `${base} (${STAT_ABBR_UK[m[2]]})`;
  }
  // "Spire of Trials: Floor 12"
  if ((m = /^Spire of Trials: Floor (\d+)$/.exec(en))) return `Шпиль Випробувань: поверх ${m[1]}`;
  // "<Dungeon>: <Room>" -- translate both halves.
  if ((m = /^(.+?): (.+)$/.exec(en))) {
    const a = look(m[1]);
    const b = look(m[2]);
    if (a && b) return `${a}: ${b}`;
  }
  // "<Place> Waypoint"
  if ((m = /^(.+) Waypoint$/.exec(en))) {
    const place = look(m[1]);
    if (place) return `Шляхова точка: ${place}`;
  }
  // "<Biome> Reach" / "<Biome> Frontier"
  if ((m = /^(.+) (Reach|Frontier)$/.exec(en))) {
    const biome = look(m[1]);
    if (biome) return `${biome} (${m[2] === "Reach" ? "окраїна" : "рубіж"})`;
  }
  // "Beast Brute" etc.: "<Line> <Rung>" -> lower-cased rung after the line adjective.
  if ((m = /^(\w+) (Swarm|Skirmisher|Line|Ranged|Caster|Brute|Heavy|Champion|Apex)$/.exec(en))) {
    const line = look(`${m[1]} Swarm`);
    const rung = look(m[2]);
    if (line && rung) return `${line.split(" ")[0]} ${rung.toLowerCase()}`;
  }
  // "<tier>-<family>" gear ladder not in the dictionary: nothing safe to guess.
  return null;
}
