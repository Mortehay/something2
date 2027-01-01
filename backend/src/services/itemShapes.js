// What an item's kind word looks like. A name such as "astral band" sent alone with its
// category draws a suit of armour, and "crude crossbow" a rifle.
const DIAGONAL = true;
const SHAPES = {
  arbalest: ['a heavy medieval crossbow, a short steel bow mounted across the front of a wooden stock, bowstring drawn, seen from above'],
  axe: ['a battle axe, a wooden shaft with a broad curved axe head at the top', DIAGONAL],
  band: ['one finger ring, a plain round metal ring for a finger'],
  blade: ['a broad single-edged sword with a hilt', DIAGONAL],
  bolt: ['a glowing ball of magic energy with a bright tail'],
  boots: ['a pair of armoured boots'],
  bow: ['an archer\'s longbow, a strongly curved arc with a taut bowstring from tip to tip, no arrow'],
  buckler: ['a small round buckler shield with a metal boss'],
  circlet: ['a thin metal circlet crown for the head'],
  club: ['a thick wooden club, wide at the top and narrow at the grip', DIAGONAL],
  crossbow: ['a medieval crossbow, a short curved bow mounted across the front of a wooden stock, bowstring drawn, seen from above'],
  dagger: ['a short dagger with a hilt', DIAGONAL],
  darts: ['three steel throwing darts with feathered tails, side by side'],
  fists: ['a pair of armoured fist gauntlets'],
  focus: ['a magic focus, a glowing crystal orb held in an ornate metal claw'],
  gauntlets: ['a pair of heavy plate gauntlets for the hands, two gloves side by side'],
  gloves: ['a pair of light leather gloves, two gloves side by side'],
  greaves: ['a pair of metal shin guards for the legs, two side by side'],
  halberd: ['a halberd, a long shaft with an axe blade and a spike at the top', DIAGONAL],
  helm: ['a closed metal helmet'],
  hood: ['an empty cloth hood for the head'],
  knife: ['a simple knife with a wooden handle', DIAGONAL],
  mace: ['a mace, a short shaft with a heavy metal head of sharp pointed ridges at the top', DIAGONAL],
  mantle: ['a short shoulder cape with a clasp'],
  pike: ['a long pike with a narrow steel point', DIAGONAL],
  plate: ['a steel breastplate, chest armour only, no arms and no legs'],
  quarterstaff: ['a long wooden fighting staff with metal caps on both ends', DIAGONAL],
  robe: ['an empty long cloth robe with wide sleeves'],
  scepter: ['a short royal scepter with a large ornate crowned head holding a gem', DIAGONAL],
  scythe: ['a scythe, a long shaft with a big curved blade at the top', DIAGONAL],
  signet: ['one signet finger ring with a wide flat engraved seal on top'],
  sling: ['a leather sling, a small pouch between two cords, with a round stone in it'],
  spear: ['a spear with a leaf-shaped steel point', DIAGONAL],
  staff: ['a wizard staff, a tall gnarled shaft with a big glowing crystal held at the top', DIAGONAL],
  star: ['a morning star, a short shaft with an iron ball covered in long sharp spikes at the top', DIAGONAL],
  stick: ['a rough wooden stick', DIAGONAL],
  sword: ['a straight double-edged sword with a cross guard', DIAGONAL],
  tinders: ['a pair of light boots with small flames at the heels'],
  unarmed: ['a pair of leather hand wraps'],
  vest: ['a sleeveless leather vest'],
  wand: ['a short slender magic wand with a small glowing gem at its tip', DIAGONAL],
  ward: ['a magic headband with a large glowing gem'],
};
// Each tier of gear looks different, so a player can tell them apart at a glance.
const TIERS = {
  crude: 'rough, rusty and badly made',
  iron: 'plain dark grey iron',
  steel: 'clean polished silver steel',
  tempered: 'blue-tinted tempered steel with brass details',
  runed: 'covered in glowing blue runes',
  obsidian: 'made of shiny black volcanic glass',
  dragon: 'made of red dragon scales with gold details',
  void: 'pitch black with a violet glow',
  mythic: 'white gold with a warm golden glow',
  astral: 'deep blue and violet with small shining stars',
};
const STONE = ['one smooth oval magic stone with a glowing symbol carved into it'];

// "astral-band" -> { text, diagonal }, or null for a word that is not listed.
function itemShape(name) {
  const words = String(name || '').toLowerCase().split(/[\s_-]+/).filter(Boolean);
  const isStone = words[0] === 'stone' && words[1] === 'of';
  const entry = isStone ? STONE : SHAPES[words[words.length - 1]];
  if (!entry) return null;
  const style = (isStone ? words.slice(2) : words.slice(0, -1)).join(' ');
  const look = TIERS[style] || (style && `${style} ${isStone ? 'magic' : 'design'}`);
  return { text: look ? `${entry[0]}, ${look}` : entry[0], diagonal: entry[1] === DIAGONAL };
}

module.exports = { itemShape };
