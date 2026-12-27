// What the game asks forge-assets for, for each kind of sound.
//
// An sfx slot has a CUE: what happens (a hit, a death). The slot's own text names only the
// thing that makes the sound ("a heavy iron mace"), so the action and the length come from here.
// The chosen concept adds its own sound style to all of it: { voices, effects, music }.
// Music and ambience text is complete; their STYLE adds a few words, and a tempo and key.

const ONE_SHOT = 'realistic sound effect, high quality field recording, full body and natural decay, no music, no speech';
const LOOPED = 'steady continuous sound, realistic recording, no music, no speech';

const CUES = {
  slash: { seconds: 1, text: (x) => `one fast swing of ${x} cutting through the air` },
  hit: { seconds: 1, text: (x) => `one hard impact of ${x} striking a body` },
  hurt: { seconds: 1.2, text: (x) => `short pained cry of ${x} as it is struck` },
  shoot: { seconds: 1, text: (x) => `${x} being loosed from a bow, string snap and fast whoosh` },
  spell: { seconds: 2, text: (x) => `casting a spell with ${x}, magical swell and release` },
  idle: { seconds: 2.5, text: (x) => `${x} breathing and moving close by, low and calm` },
  attack: { seconds: 1.2, text: (x) => `${x} lunging to attack, short aggressive burst` },
  death: { seconds: 2.5, text: (x) => `${x} dying, last cry and collapse` },
  waypoint: { seconds: 3, text: (x) => `soft inviting shimmer and hum given off by ${x}` },
  spawn: { seconds: 3.5, text: (x) => `${x} appearing, huge and threatening, deep rumble and roar` },
  presence: { seconds: 12, loop: true, text: (x) => `low menacing presence of ${x}, slow heavy breathing and rumble` },
  phase: { seconds: 2.5, text: (x) => `${x} gathering new power, rising surge and burst` },
  enrage: { seconds: 2.5, text: (x) => `furious roar of ${x} losing control` },
  aura: { seconds: 1.5, text: (x) => `the magic of ${x} settling over someone, short soft swell` },
  telegraph: { seconds: 1.5, text: (x) => `warning build-up before ${x}, tension rising` },
  cast: { seconds: 2, text: (x) => `${x} being unleashed, powerful release` },
};

const STYLES = {
  music: {
    battle: { bpm: 130, key: 'D minor', words: 'intense orchestral battle music, driving war drums, low brass', featured: ['low brass', 'war drums', 'staccato strings'], mood: ['urgent', 'fierce', 'grim'] },
    dungeon: { bpm: 66, key: 'C minor', words: 'dark sparse dungeon score, low drones', featured: ['cello', 'viola da gamba', 'distant bells', 'low choir pad'], mood: ['tense', 'lonely', 'cold'] },
    medieval_fantasy: { bpm: 92, key: 'G major', words: 'medieval fantasy exploration score, acoustic instruments', featured: ['lute', 'wooden flute', 'harp', 'fiddle'], mood: ['adventurous', 'wistful', 'calm'] },
    tavern: { bpm: 112, key: 'D major', words: 'warm tavern folk music, acoustic instruments', featured: ['fiddle', 'hurdy-gurdy', 'lute'], mood: ['cozy', 'merry'] },
    village: { bpm: 84, key: 'F major', words: 'peaceful village folk music, acoustic instruments', featured: ['wooden flute', 'harp', 'lute'], mood: ['gentle', 'hopeful'] },
  },
  ambience: {
    cave: { words: 'inside a stone cave' },
    forest: { words: 'in a forest by day' },
    night: { words: 'outdoors at night' },
    rain: { words: 'outdoors in steady rain' },
    village_day: { words: 'in a small village by day' },
  },
};

const MUSIC_SECONDS = 120;
const AMBIENCE_SECONDS = 30;
const MAX_PROMPT = 1000;

const styleNames = () => ({ music: Object.keys(STYLES.music), ambience: Object.keys(STYLES.ambience) });

// Cuts the slot's own text, never the words that follow it.
function join(text, rest) {
  return `${text.slice(0, MAX_PROMPT - rest.length - 2)}, ${rest}`;
}

const clean = (text) => String(text).trim().replace(/[\s.,;]+$/, '');

// The actions a creature makes with its own voice.
const VOICES = ['hurt', 'idle', 'attack', 'death', 'spawn', 'presence', 'phase', 'enrage'];

function sfxArgs({ cue, source, count, seed, concept = {} }) {
  const c = CUES[cue];
  const words = [clean(concept[VOICES.includes(cue) ? 'voices' : 'effects'] || ''), c.loop ? LOOPED : ONE_SHOT];
  return {
    prompt: join(clean(c.text(clean(source).slice(0, 600))), words.filter(Boolean).join(', ')),
    seconds: c.seconds,
    loop: c.loop === true,
    count,
    ...(Number.isInteger(seed) && { seed }),
  };
}

function trackArgs({ clipKind, style, text, seed, concept = {} }) {
  const known = Object.hasOwn(STYLES[clipKind], style || '') ? STYLES[clipKind][style] : null;
  const words = known ? known.words : String(style || '').replace(/_/g, ' ');
  const music = clipKind === 'music';
  const rest = [words, clean(concept[music ? 'music' : 'effects'] || ''), music ? 'instrumental' : LOOPED].filter(Boolean).join(', ');
  return {
    prompt: text ? join(clean(text), rest) : rest,
    seconds: music ? MUSIC_SECONDS : AMBIENCE_SECONDS,
    // The game plays a track once, pauses, then picks the next, so music needs an ending.
    loop: !music,
    count: 1,
    ...(music && known && { bpm: known.bpm, key: known.key }),
    ...(Number.isInteger(seed) && { seed }),
  };
}

module.exports = { CUES, VOICES, STYLES, styleNames, sfxArgs, trackArgs };
