// A stand-in for forge-assets that makes real PNGs and WebM sounds, and an in-memory picture store.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { ForgeError } = require('../../src/services/forgeClient.js');

// A square with a clear margin when transparent, a full one otherwise.
async function picture({ width = 64, height = 64, transparent }) {
  const size = transparent ? Math.round(width / 4) : width;
  const box = await sharp({ create: { width: size, height: size, channels: 3, background: '#a02020' } }).png().toBuffer();
  if (!transparent) return sharp(box).resize(width, height, { fit: 'fill' }).png().toBuffer();
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: box }]).png().toBuffer();
}

const TONE = fs.readFileSync(path.join(__dirname, '../fixtures/audio/tone.webm'));
const SOUND_TOOLS = ['generate_sound', 'generate_music'];

// The same playable sound with a different sha1 for every link: a trailing EBML Void element.
function sound(link) {
  return Buffer.concat([TONE, Buffer.from([0xec, 0x94]), crypto.createHash('sha1').update(link).digest()]);
}

function fakeForge() {
  const f = {
    configured: true, sent: [], jobs: new Map(), soundNames: new Set(), down: null, autoFinish: true, check: { verdict: 'ok' }, file: null, noCutout: false,
    count: (tool) => f.sent.filter((s) => s.tool === tool).length,
    finish(job) {
      Object.assign(job, { state: 'done', versions: Array.from({ length: job.request.count || 1 }, (_, i) => ({
        name: job.request.name, version: `v00${i + 1}`, check: f.checks?.[i] || f.check,
      })) });
    },
    async call(tool, args) {
      if (f.down) throw new ForgeError(f.down, 'Forge Assets did not answer. Is the asset computer on?');
      f.sent.push({ tool, args });
      if (tool === 'concept_get') return { id: args.concept };
      if (tool === 'job_list') return [...f.jobs.values()];
      if (tool === 'asset_list') return [];
      if (tool === 'asset_get' && f.soundNames.has(args.name)) {
        return { record: { seed: 40 + Number(args.version.slice(1)) }, links: { 'final.webm': `/files/${args.name}/${args.version}/final.webm` } };
      }
      if (tool === 'asset_get') {
        return { links: { 'original.png': `/files/${args.name}/original.png`, ...(!f.noCutout && { 'transparent.png': `/files/${args.name}/transparent.png` }) } };
      }
      if (tool === 'job_get' || tool === 'job_cancel') {
        const job = f.jobs.get(args.jobId);
        if (tool === 'job_cancel') job.state = 'cancelled';
        else if (f.autoFinish && job.state === 'queued') f.finish(job);
        return job;
      }
      const job = { id: crypto.randomUUID(), state: 'queued', versions: [], request: args };
      f.jobs.set(job.id, job);
      if (SOUND_TOOLS.includes(tool)) f.soundNames.add(args.name);
      return { jobId: job.id };
    },
    async download(link) {
      if (f.down) throw new ForgeError(f.down, 'Forge Assets did not answer. Is the asset computer on?');
      f.sent.push({ tool: 'download', args: link });
      if (link.endsWith('.webm')) return { buffer: f.file || sound(link), contentType: 'audio/webm' };
      return { buffer: f.file || await picture({ transparent: link.endsWith('transparent.png') }), contentType: 'image/png' };
    },
  };
  return f;
}

function fakeStore() {
  const files = new Map();
  return { files, BUCKET: () => 'sprites', async putObject(key, buffer) { files.set(key, buffer); } };
}

module.exports = { fakeForge, fakeStore, picture, sound };
