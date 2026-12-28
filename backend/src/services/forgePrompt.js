// What to ask forge-assets for. A request says only WHAT to draw: the drawing style is the
// chosen concept's, and the service adds it. The catalog's prompts still carry the style
// words the old generators needed, so those are taken off here.
const { splitTilePrompt } = require('./biomePrompt.js');

const OBJECT_PX = 1024;
const TILE_PX = 512;
const MAX_PROMPT = 2000;
const MAX_AVOID = 500;
const PERSON_POINT_KINDS = new Set(['quest_giver', 'blacksmith']);
const OBJECT_FRAMING = 'one single object, centred, whole object in view with empty space on every side, plain flat pale grey background';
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
  if (subjectKind === 'item') return `${phrase}, the item alone`;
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

function objectArgs({ phrase, kind, corrections = [], avoid = [], biome = null, seed }) {
  const figure = kind === 'creature' || kind === 'character';
  const without = avoidList([kind === 'icon' && ICON_AVOID, ...avoid, biome?.exclusions]);
  return {
    kind,
    prompt: joined([plainSubject(phrase), !figure && OBJECT_FRAMING, paletteText(biome), ...corrections]),
    ...(without && { avoid: without }),
    width: OBJECT_PX, height: OBJECT_PX, transparent: true, count: 1, seed,
  };
}

// `phrase` may be a written description, which replaces the subject but not the framing that
// makes the picture a flat texture. The biome gives colours only; its art_style is a style.
function tileArgs({ base, phrase = base, biome = null, seed }) {
  const text = phrase === base ? base : `${phrase}${splitTilePrompt(base).framing}`;
  const without = avoidList([biome?.exclusions]);
  return {
    kind: 'background',
    prompt: joined([plainSubject(text), paletteText(biome)]),
    ...(without && { avoid: without }),
    width: TILE_PX, height: TILE_PX, transparent: false, count: 1, seed,
  };
}

module.exports = { plainSubject, forgeKind, iconPhrase, objectArgs, tileArgs, avoidList, OBJECT_PX, TILE_PX };
