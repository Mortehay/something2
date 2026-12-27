// Pure checks on an audio buffer, with no audio library (spec §2 "Every file is
// checked"). OGG Vorbis, WebM Opus and M4A are accepted; anything else -- a WAV
// master, an HTML error page, an empty body -- must fail the job loudly rather
// than be stored and then fail silently in a browser's decodeAudioData.
//
// The format is read from the bytes, never from a name.
//
// OGG duration = granule position of the LAST page / sample rate. For Vorbis the
// granule is the PCM sample count at the end of that page, and the sample rate
// sits in the identification header (packet 1: 0x01 'vorbis', rate at +12).

const AUDIO_SIZE_CAPS = { music: 8 * 1024 * 1024, ambience: 8 * 1024 * 1024, sfx: 1024 * 1024 };
const AUDIO_TYPES = { ogg: 'audio/ogg', webm: 'audio/webm', m4a: 'audio/mp4' };
const OGGS = Buffer.from('OggS');
const EBML = Buffer.from([0x1a, 0x45, 0xdf, 0xa3]);

function vorbisSampleRate(buf) {
  const at = buf.indexOf(Buffer.from([0x01, 0x76, 0x6f, 0x72, 0x62, 0x69, 0x73])); // \x01vorbis
  if (at < 0 || at + 16 > buf.length) return null;
  return buf.readUInt32LE(at + 12);
}

function lastGranule(buf) {
  let pos = buf.lastIndexOf(OGGS);
  while (pos >= 0) {
    if (pos + 14 <= buf.length) {
      const g = buf.readBigInt64LE(pos + 6);
      if (g > 0n) return g;
    }
    pos = pos > 0 ? buf.lastIndexOf(OGGS, pos - 1) : -1;
  }
  return null;
}

function inspectOgg(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 28 || !buf.subarray(0, 4).equals(OGGS)) {
    return { ok: false, error: 'not an OGG file (expected OggS magic)' };
  }
  const sampleRate = vorbisSampleRate(buf);
  if (!sampleRate) return { ok: false, error: 'OGG has no Vorbis identification header' };
  const granule = lastGranule(buf);
  if (!granule) return { ok: false, error: 'OGG has no audio pages (duration 0)' };
  const durationMs = Math.round(Number(granule) * 1000 / sampleRate);
  if (!(durationMs > 0)) return { ok: false, error: 'OGG duration is 0' };
  return { ok: true, format: 'ogg', sampleRate, durationMs };
}

// One EBML element at `pos`: { id, start, end }, or null when it does not fit.
// An unknown size (every size bit set) runs to the end of its parent.
function ebmlElement(buf, pos, limit) {
  const width = (at) => Math.clz32(buf[at]) - 23;
  if (pos >= limit) return null;
  const idLen = width(pos);
  const sizeAt = pos + idLen;
  if (idLen > 4 || sizeAt >= limit) return null;
  const sizeLen = width(sizeAt);
  const start = sizeAt + sizeLen;
  if (sizeLen > 8 || start > limit) return null;
  let size = buf[sizeAt] & (0xff >> sizeLen);
  let unknown = size === (0xff >> sizeLen);
  for (let i = sizeAt + 1; i < start; i += 1) {
    size = size * 256 + buf[i];
    unknown = unknown && buf[i] === 0xff;
  }
  return { id: buf.readUIntBE(pos, idLen), start, end: unknown ? limit : Math.min(start + size, limit) };
}

function ebmlChildren(buf, parent) {
  const out = [];
  for (let e = ebmlElement(buf, parent.start, parent.end); e; e = ebmlElement(buf, e.end, parent.end)) out.push(e);
  return out;
}

const uintOf = (buf, e) => buf.subarray(e.start, e.end).reduce((n, b) => n * 256 + b, 0);
const floatOf = (buf, e) => {
  if (e.end - e.start === 8) return buf.readDoubleBE(e.start);
  return e.end - e.start === 4 ? buf.readFloatBE(e.start) : 0;
};

function inspectWebm(buf) {
  const segment = ebmlChildren(buf, { start: 0, end: buf.length }).find((e) => e.id === 0x18538067);
  const parts = segment ? ebmlChildren(buf, segment) : [];
  const inside = (id) => { const e = parts.find((p) => p.id === id); return e ? ebmlChildren(buf, e) : []; };
  const tracks = inside(0x1654ae6b).filter((e) => e.id === 0xae).map((t) => {
    const fields = ebmlChildren(buf, t);
    const codec = fields.find((f) => f.id === 0x86);
    const audio = fields.find((f) => f.id === 0xe1);
    const rate = audio && ebmlChildren(buf, audio).find((f) => f.id === 0xb5);
    return { codec: codec ? buf.toString('latin1', codec.start, codec.end) : '', sampleRate: rate ? floatOf(buf, rate) : null };
  });
  if (tracks.length !== 1 || !/^A_(OPUS|VORBIS)/.test(tracks[0].codec)) {
    return { ok: false, error: 'WebM must hold one Opus or Vorbis sound track and nothing else' };
  }
  const info = inside(0x1549a966);
  const scale = info.find((e) => e.id === 0x2ad7b1);
  const duration = info.find((e) => e.id === 0x4489);
  const durationMs = duration ? Math.round(floatOf(buf, duration) * (scale ? uintOf(buf, scale) : 1e6) / 1e6) : 0;
  if (!(durationMs > 0)) return { ok: false, error: 'WebM does not say how long it is' };
  return { ok: true, format: 'webm', sampleRate: tracks[0].sampleRate, durationMs };
}

// MP4 boxes directly inside a range: [{ type, start, end }].
function mp4Boxes(buf, from, to) {
  const out = [];
  let pos = from;
  while (pos + 8 <= to) {
    let size = buf.readUInt32BE(pos);
    let head = 8;
    if (size === 1 && pos + 16 <= to) { size = Number(buf.readBigUInt64BE(pos + 8)); head = 16; }
    if (size === 0) size = to - pos;
    if (size < head || pos + size > to) break;
    out.push({ type: buf.toString('latin1', pos + 4, pos + 8), start: pos + head, end: pos + size });
    pos += size;
  }
  return out;
}

function inspectM4a(buf) {
  const moov = mp4Boxes(buf, 0, buf.length).find((b) => b.type === 'moov');
  const boxes = moov ? mp4Boxes(buf, moov.start, moov.end) : [];
  const child = (b, type) => b && mp4Boxes(buf, b.start, b.end).find((c) => c.type === type);
  const tracks = boxes.filter((b) => b.type === 'trak').map((t) => {
    const mdia = child(t, 'mdia');
    const hdlr = child(mdia, 'hdlr');
    const stsd = child(child(child(mdia, 'minf'), 'stbl'), 'stsd');
    return {
      kind: hdlr ? buf.toString('latin1', hdlr.start + 8, hdlr.start + 12) : '',
      codec: stsd ? buf.toString('latin1', stsd.start + 12, stsd.start + 16) : '',
    };
  });
  if (tracks.length !== 1 || tracks[0].kind !== 'soun' || tracks[0].codec !== 'mp4a') {
    return { ok: false, error: 'M4A must hold one AAC sound track and nothing else' };
  }
  const mvhd = boxes.find((b) => b.type === 'mvhd');
  const long = mvhd && buf[mvhd.start] === 1;
  if (!mvhd || mvhd.end - mvhd.start < (long ? 32 : 20)) return { ok: false, error: 'M4A does not say how long it is' };
  const scale = buf.readUInt32BE(mvhd.start + (long ? 20 : 12));
  const units = long ? Number(buf.readBigUInt64BE(mvhd.start + 24)) : buf.readUInt32BE(mvhd.start + 16);
  const durationMs = scale > 0 ? Math.round((units * 1000) / scale) : 0;
  if (!(durationMs > 0)) return { ok: false, error: 'M4A does not say how long it is' };
  return { ok: true, format: 'm4a', sampleRate: null, durationMs };
}

// 'ogg' | 'webm' | 'm4a', or null.
function audioFormat(buf) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.subarray(0, 4).equals(OGGS)) return 'ogg';
  if (buf.subarray(0, 4).equals(EBML)) return 'webm';
  return buf.toString('latin1', 4, 8) === 'ftyp' ? 'm4a' : null;
}

function inspectAudio(buf) {
  const inspect = { ogg: inspectOgg, webm: inspectWebm, m4a: inspectM4a }[audioFormat(buf)];
  return inspect ? inspect(buf) : { ok: false, error: 'not an OGG, WebM or M4A sound file' };
}

// The extension of a stored clip or seed file. Clips stored before WebM are all .ogg.
const audioExt = (name) => /\.(ogg|webm|m4a)$/.exec(String(name || ''))?.[1] || 'ogg';

function checkClipBuffer(buf, kind) {
  const cap = AUDIO_SIZE_CAPS[kind];
  if (!cap) return { ok: false, error: `unknown clip kind '${kind}'` };
  if (buf.length > cap) {
    return { ok: false, error: `clip too large: ${buf.length} bytes, cap for ${kind} is ${cap}` };
  }
  return inspectAudio(buf);
}

module.exports = { inspectAudio, checkClipBuffer, audioFormat, audioExt, AUDIO_TYPES, AUDIO_SIZE_CAPS };
