// What to ask forge-assets for. A request says only WHAT to draw: the drawing style is the
// chosen concept's, and the service adds it. The catalog's prompts still carry the style
// words the old generators needed, so those are taken off here.
const { splitTilePrompt } = require('./biomePrompt.js');
const { itemShape } = require('./itemShapes.js');

const OBJECT_PX = 1024;
const TILE_PX = 512;
const MAX_PROMPT = 2000;
const MAX_AVOID = 500;
const PERSON_POINT_KINDS = new Set(['quest_giver', 'blacksmith']);
const OBJECT_FRAMING = 'one single object, centred, whole object in view with empty space on every side, plain flat pale grey background';
// Icons are shown at about 48 px on dark panels.
const ICON_LOOK = 'richly coloured and brightly lit, clear bright colours, painted detail, strong highlights';
const WEAPON_POSE = 'lying diagonally from the bottom left corner to the top right corner, thick sturdy shape, a thin light rim along its edges';
const ICON_AVOID = 'people, hands, scenery, letters, words';

function plainSubject(text) {
  return String(text || '').trim()
    .replace(/^pixel art\b,?\s*/i, '')
    .replace(/,?\s*single object, solid transparent background\s*$/i, '')
    .replace(/,\s*pixel art\s*$/i, '')
    .trim();
}

// Which of the service's kinds a subject is. `creature` and `character` get the concept's
// figure text (whole body, plain background); the others must not.
function forgeKind(subjectKind, row = {}) {
  if (subjectKind === 'tile') return 'background';
  if (subjectKind === 'character_appearance') return 'character';
  if (subjectKind !== 'entity') return 'icon';
  if (row.is_playable || PERSON_POINT_KINDS.has(row.point_kind)) return 'character';
  return row.is_creature ? 'creature' : 'prop';
}

// An item's name alone can draw someone holding it, and a skill's name a whole scene.
// `written` is a description made for the picture, which already says what to show.
function iconPhrase(subjectKind, { name, phrase, written }) {
  if (subjectKind === 'item') return `${(!written && itemShape(name)?.text) || phrase}, the item alone`;
  if (written || !['skill', 'passive_label'].includes(subjectKind)) return phrase;
  return `a wordless symbol for the idea of ${name}: one symbolic object, no figure, no lettering`;
}

// "no snow, no ice" -> "snow, ice": the service writes "Do not include:" itself.
function avoidList(items) {
  return items.flatMap((t) => String(t || '').split(','))
    .map((t) => t.trim().replace(/^no\s+/i, '')).filter(Boolean).join(', ').slice(0, MAX_AVOID);
}

const joined = (parts) => parts.filter((p) => typeof p === 'string' && p.trim()).join(', ').slice(0, MAX_PROMPT);

const paletteText = (biome) => {
  const colours = (Array.isArray(biome?.palette) ? biome.palette : []).filter((c) => typeof c === 'string' && c.trim());
  return colours.length > 0 && `${colours.join(', ')} palette`;
};

function objectArgs({ phrase, kind, corrections = [], avoid = [], biome = null, pose = null, seed }) {
  const figure = kind === 'creature' || kind === 'character';
  const without = avoidList([kind === 'icon' && ICON_AVOID, ...avoid, biome?.exclusions]);
  return {
    kind,
    prompt: joined([plainSubject(phrase), pose, kind === 'icon' && ICON_LOOK, !figure && OBJECT_FRAMING, paletteText(biome), ...corrections]),
    ...(without && { avoid: without }),
    width: OBJECT_PX, height: OBJECT_PX, transparent: true, count: 1, seed,
  };
}

const EVEN_LIGHT = 'same even brightness everywhere right up to every edge';
const GROUND_FRAMING = `seen from directly above, small fine details spread evenly over the whole frame, no single large feature, muted low-contrast colours, ${EVEN_LIGHT}`;
const WALL_FRAMING = `straight-on view, fills the whole frame edge to edge, ${EVEN_LIGHT}`;

// A tile repeats across the map, so anything large or any darker edge shows as a grid.
function tileText(base, phrase) {
  const { subject, framing } = splitTilePrompt(base);
  const what = phrase === base ? subject : phrase;
  if (!framing) return what;
  const wall = /straight-on view/i.test(framing);
  return `flat repeating ${wall ? 'wall' : 'ground'} texture of ${what}, ${wall ? WALL_FRAMING : GROUND_FRAMING}`;
}

// `phrase` may be a written description, which replaces the subject only. The biome gives
// colours only, and none to water or ice: earth colours turn them to mud.
function tileArgs({ base, phrase = base, biome = null, seed }) {
  const without = avoidList([biome?.exclusions]);
  const palette = /\b(water|ice)\b/i.test(splitTilePrompt(base).subject) ? null : paletteText(biome);
  return {
    kind: 'background',
    prompt: joined([plainSubject(tileText(base, phrase)), palette]),
    ...(without && { avoid: without }),
    width: TILE_PX, height: TILE_PX, transparent: false, count: 1, seed,
  };
}

const LONG_THING = /\b(sword|dagger|blade|knife|spear|lance|staff|wand|arrow|axe)\b/i;

// An upright blade is a thin line at icon size.
function iconPose(subjectKind, row = {}, phrase = '') {
  if (subjectKind === 'item') return itemShape(row.name)?.diagonal ? WEAPON_POSE : null;
  return ['skill', 'passive_label'].includes(subjectKind) && LONG_THING.test(phrase) ? WEAPON_POSE : null;
}

module.exports = { plainSubject, forgeKind, iconPhrase, iconPose, objectArgs, tileArgs, avoidList, OBJECT_PX, TILE_PX };
