const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { inspectAudio, checkClipBuffer, audioFormat, audioExt, AUDIO_SIZE_CAPS } = require('../src/services/audioInfo');

const fx = (f) => fs.readFileSync(path.join(__dirname, 'fixtures/audio', f));

test('inspectAudio reads sample rate and duration from a real Vorbis file', () => {
  const r = inspectAudio(fx('tone.ogg'));
  assert.equal(r.ok, true);
  assert.equal(r.sampleRate, 44100);
  // Not derived from the fixture's own bytes by the same code path: 2 s is
  // what ffmpeg was told to make.
  assert.ok(Math.abs(r.durationMs - 2000) < 30, `durationMs ${r.durationMs} is not ~2000`);
});

test('inspectAudio rejects WAV, HTML, empty and truncated input', () => {
  assert.match(inspectAudio(fx('tone.wav')).error, /not an OGG, WebM or M4A/);
  assert.match(inspectAudio(Buffer.from('<html>502 Bad Gateway</html>')).error, /not an OGG, WebM or M4A/);
  assert.match(inspectAudio(Buffer.alloc(0)).error, /not an OGG, WebM or M4A/);
  assert.equal(inspectAudio(fx('tone.ogg').subarray(0, 40)).ok, false, 'a header-only prefix has no duration');
});

test('checkClipBuffer enforces the per-kind size cap', () => {
  const big = Buffer.concat([fx('tone.ogg'), Buffer.alloc(AUDIO_SIZE_CAPS.sfx)]);
  assert.match(checkClipBuffer(big, 'sfx').error, /too large/i);
  assert.equal(checkClipBuffer(fx('tone.ogg'), 'ambience').ok, true);
  assert.match(checkClipBuffer(fx('tone.ogg'), 'speech').error, /kind/i);
});

test('WebM Opus and M4A are read from their bytes, at the length ffmpeg was told to make', () => {
  for (const [file, format] of [['tone.webm', 'webm'], ['tone.m4a', 'm4a']]) {
    const r = checkClipBuffer(fx(file), 'sfx');
    assert.equal(r.ok, true, `${file}: ${r.error}`);
    assert.equal(r.format, format);
    assert.ok(Math.abs(r.durationMs - 2000) < 60, `${file}: ${r.durationMs} is not ~2000`);
  }
});

test('a video, a cut file and random bytes are refused without throwing', () => {
  assert.match(inspectAudio(fx('video.webm')).error, /sound track/);
  for (const file of ['tone.webm', 'tone.m4a']) {
    const whole = fx(file);
    for (let n = 0; n < Math.min(whole.length, 900); n += 1) assert.doesNotThrow(() => inspectAudio(whole.subarray(0, n)));
    assert.equal(inspectAudio(whole.subarray(0, 60)).ok, false);
    for (let i = 4; i < 700; i += 1) {
      const bent = Buffer.from(whole);
      bent[i] ^= 0xff;
      assert.doesNotThrow(() => inspectAudio(bent), `${file} with byte ${i} flipped`);
    }
  }
});

test('an unknown name counts as ogg, the only format stored before WebM', () => {
  assert.deepEqual(['a/b.webm', 'a/b.m4a', 'a/b.ogg', 'a/b', null].map(audioExt), ['webm', 'm4a', 'ogg', 'ogg', 'ogg']);
  assert.equal(audioFormat(fx('tone.wav')), null);
});
