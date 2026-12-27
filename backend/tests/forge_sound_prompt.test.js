// What the game asks forge-assets for, per kind of sound.
const test = require('node:test');
const assert = require('node:assert');
const { CUES, VOICES, STYLES, styleNames, sfxArgs, trackArgs } = require('../src/services/forgeSoundPrompt.js');
const { SUBJECT_KINDS, soundActionFor, skillCues } = require('../src/services/audioSubjects.js');

test('every action a slot can name has its own words and length', async () => {
  const used = new Set();
  const add = (kind, cues) => {
    for (const [slot, cue] of Object.entries(cues)) if (cue) used.add(soundActionFor(kind, slot, cue));
  };
  for (const [kind, def] of Object.entries(SUBJECT_KINDS)) {
    if (def.cues) add(kind, def.cues);
  }
  for (const cues of Object.values(await SUBJECT_KINDS.attack_type.subjectCues())) add('attack_type', cues);
  for (const cues of Object.values(skillCues())) add('skill', cues);
  assert.deepEqual([...used].filter((c) => !Object.hasOwn(CUES, c)), []);
  assert.deepEqual(Object.keys(CUES).filter((c) => !used.has(c)), [], 'no action nothing uses');
  const texts = Object.values(CUES).map((c) => c.text('THING'));
  assert.equal(new Set(texts).size, texts.length, 'no two actions ask for the same sound');
  for (const [name, c] of Object.entries(CUES)) {
    assert.ok(c.text('THING').includes('THING'), name);
    assert.ok(c.seconds >= 0.2 && c.seconds <= 30, name);
  }
});

test('sfx: realistic, one shot, sized for the service; only the boss loop repeats', () => {
  for (const cue of Object.keys(CUES)) {
    const a = sfxArgs({ cue, source: `${'a very long description '.repeat(80)}`, count: 3 });
    assert.ok(a.prompt.length <= 1000, cue);
    assert.match(a.prompt, /realistic.*recording.*no speech$/, cue);
    assert.doesNotMatch(a.prompt, /retro|8-bit|chiptune/i, cue);
    assert.equal(a.loop, cue === 'presence', cue);
    assert.equal(a.count, 3);
    assert.equal('seed' in a, false, 'no seed asked, none sent');
  }
  assert.equal(sfxArgs({ cue: 'hit', source: 'a mace.', count: 1, seed: 0 }).seed, 0);
  assert.match(sfxArgs({ cue: 'hit', source: ' a mace. ', count: 1 }).prompt, /^one hard impact of a mace striking a body, realistic sound/);
});

test('a creature being hurt cries out; a weapon hit lands', () => {
  assert.equal(soundActionFor('creature', 'hurt', 'hit'), 'hurt');
  assert.equal(soundActionFor('item', 'hit', 'hit'), 'hit');
});

test('ambience loops, music has an ending; a style adds its words, tempo and key', () => {
  const m = trackArgs({ clipKind: 'music', style: 'battle', text: 'charge of the orcs.' });
  assert.deepEqual(m, {
    prompt: `charge of the orcs, ${STYLES.music.battle.words}, instrumental`, seconds: 120, loop: false, count: 1, bpm: 130, key: 'D minor',
  });
  const a = trackArgs({ clipKind: 'ambience', style: 'village_day', text: '', seed: 5 });
  assert.match(a.prompt, /^in a small village by day, steady continuous sound/);
  assert.deepEqual([a.seconds, a.loop, a.count, a.seed, 'bpm' in a], [30, true, 1, 5, false]);
  for (const text of ['', 'x '.repeat(900)]) {
    for (const [clipKind, names] of Object.entries(styleNames())) {
      for (const style of names) assert.ok(trackArgs({ clipKind, style, text }).prompt.length <= 1000);
    }
  }
});

test('a style stored long ago that is not one of ours becomes plain words', () => {
  for (const style of ['dark_swamp', 'constructor']) {
    const a = trackArgs({ clipKind: 'music', style, text: 'low drums' });
    assert.equal(a.prompt, `low drums, ${style.replace('_', ' ')}, instrumental`);
    assert.equal('bpm' in a, false);
  }
});

test('the concept colours every sound: its voices only where a creature uses its voice', () => {
  const concept = { voices: 'GUTTURAL.', effects: 'OMINOUS', music: 'HAUNTING' };
  for (const cue of Object.keys(CUES)) {
    const { prompt } = sfxArgs({ cue, source: 'x '.repeat(900), count: 1, concept });
    assert.deepEqual([/, GUTTURAL, /.test(prompt), /, OMINOUS, /.test(prompt)], [VOICES.includes(cue), !VOICES.includes(cue)], cue);
    assert.ok(prompt.length <= 1000, cue);
  }
  assert.deepEqual(VOICES.filter((c) => !CUES[c]), []);
  assert.match(trackArgs({ clipKind: 'music', style: 'tavern', text: 'a jig', concept }).prompt, /acoustic instruments, HAUNTING, instrumental$/);
  assert.match(trackArgs({ clipKind: 'ambience', style: 'cave', text: '', concept }).prompt, /cave, OMINOUS, steady/);
  for (const none of [undefined, {}, { voices: '', effects: '', music: '' }]) {
    assert.doesNotMatch(sfxArgs({ cue: 'hit', source: 'a mace', count: 1, concept: none }).prompt, /, ,/);
  }
});
