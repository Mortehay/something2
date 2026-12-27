// A stand-in for forge-assets that makes real PNGs, and an in-memory picture store.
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

function fakeForge() {
  const f = {
    configured: true, sent: [], jobs: new Map(), down: null, autoFinish: true, check: { verdict: 'ok' }, file: null, noCutout: false,
    count: (tool) => f.sent.filter((s) => s.tool === tool).length,
    finish(job) {
      Object.assign(job, { state: 'done', versions: [{ name: job.request.name, version: 'v001', check: f.check }] });
    },
    async call(tool, args) {
      if (f.down) throw new ForgeError(f.down, 'Forge Assets did not answer. Is the asset computer on?');
      f.sent.push({ tool, args });
      if (tool === 'concept_get') return { id: args.concept };
      if (tool === 'job_list') return [...f.jobs.values()];
      if (tool === 'asset_list') return [];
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
      return { jobId: job.id };
    },
    async download(link) {
      if (f.down) throw new ForgeError(f.down, 'Forge Assets did not answer. Is the asset computer on?');
      f.sent.push({ tool: 'download', args: link });
      return { buffer: f.file || await picture({ transparent: link.endsWith('transparent.png') }), contentType: 'image/png' };
    },
  };
  return f;
}

function fakeStore() {
  const files = new Map();
  return { files, BUCKET: () => 'sprites', async putObject(key, buffer) { files.set(key, buffer); } };
}

module.exports = { fakeForge, fakeStore, picture };
