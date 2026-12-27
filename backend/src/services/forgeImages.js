// Pictures from forge-assets: start or pick up a job, check the result, store it as the
// game's PNG. Shared by the art queue, the Tile and Entity editors, the bulk run and scripts.
//
// Stored PNGs are always 8-bit, non-interlaced RGBA, because our trim and transparency
// checks read only that form.
const { alphaProfile, MIN_TRANSPARENT_PCT } = require('./pngAlpha.js');
const remote = require('./remoteImageProvider.js');
const assetStore = require('./assetStore.js');
const { fromEnv } = require('./forgeClient.js');
const { createForgeJobs, TERMINAL } = require('./forgeJobs.js');

const JOB_PREFIX = 'forge_';
const POLL_MS = 3000;
// The service's queue is shared, so a job can wait a long time before it starts.
const WAIT_MS = 60 * 60 * 1000;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// The dispatcher's stand-in for a provider row.
const FORGE_PROVIDER = Object.freeze({ id: null, name: 'forge-assets', model: 'forge-assets', forge: true });

// The picture is no good; asking for the same one again gives the same answer.
class PictureError extends Error {}

async function toGamePng(buffer, { object, width, height }) {
  if (!buffer.subarray(0, 8).equals(PNG_SIGNATURE)) throw new PictureError('Forge Assets sent a file that is not a PNG.');
  const sharp = require('sharp');
  let image;
  try {
    image = sharp(buffer).toColourspace('srgb');
    if (!object) image = image.flatten({ background: '#000' }).resize(width, height, { fit: 'cover' });
    image = await image.ensureAlpha().png({ palette: false, progressive: false }).toBuffer();
  } catch (_) {
    throw new PictureError('Forge Assets sent a PNG that could not be read.');
  }
  if (!object) return image;
  const profile = alphaProfile(image);
  // The cutout arrives cropped to the object, so what was removed is measured against the
  // whole picture that was drawn.
  const drawn = profile && Math.max(profile.width * profile.height, (width || 0) * (height || 0));
  const gone = profile ? 100 - ((100 - profile.transparentPct) * profile.width * profile.height) / drawn : 0;
  if (gone < MIN_TRANSPARENT_PCT()) {
    throw new PictureError(`The picture is only ${(Math.floor(gone * 10) / 10).toFixed(1)}% transparent; `
      + 'the background was not removed, so it would show as a square.');
  }
  return remote.trimForStorage(image, 'object').buffer;
}

// jsonb does not keep key order, so requests are compared key by key.
function sameRequest(row, args) {
  return Object.keys(args).every((k) => row.request[k] === args[k]);
}

function createForgeImages({ pool, client = fromEnv(), jobs = createForgeJobs({ pool, client }), store = assetStore, pollMs = POLL_MS, waitMs = WAIT_MS }) {
  const storing = new Map();

  async function store1(row) {
    const version = row.versions[0];
    if (!version) throw new PictureError('Forge Assets finished without a picture.');
    const object = row.request.transparent === true;
    const { links = {} } = await client.call('asset_get', { name: version.name, version: version.version });
    const link = links[object ? 'transparent.png' : 'original.png'];
    if (!link) throw new PictureError(object ? 'Forge Assets did not remove the background.' : 'Forge Assets made no PNG.');
    const { buffer } = await client.download(link);
    const png = await toGamePng(buffer, { object, width: row.request.width, height: row.request.height });
    const key = remote.storageKey({
      bucket: store.BUCKET(), kind: object ? 'object' : 'tile', subject: row.asset_name, jobId: JOB_PREFIX + row.id,
    });
    await store.putObject(key, png, 'image/png');
    const check = version.check;
    return { image_key: key, frames: 1, ...(check?.verdict === 'bad' && { warning: String(check.summary).slice(0, 300) }) };
  }

  // Stores a finished job's picture once and remembers the outcome on the row.
  // A picture that is no good is remembered too; a lost connection is not.
  function finish(row) {
    if (row.result) return Promise.resolve(row.result);
    if (!storing.has(row.id)) {
      storing.set(row.id, store1(row)
        .catch((err) => {
          if (err instanceof PictureError) return { error: err.message };
          throw err;
        })
        .then((result) => jobs.setResult(row.id, result))
        .finally(() => storing.delete(row.id)));
    }
    return storing.get(row.id);
  }

  function start({ purpose, ref, label, args, userId }) {
    return jobs.submit({ tool: 'generate_image', purpose, ref, label, args, userId });
  }

  // Picks up this ref's job from before a restart when it asks for the same picture.
  // resumeOpenOnly: a finished one is made again, for callers whose ref is not one attempt.
  async function startOrResume(spec) {
    const last = await jobs.latest(spec.purpose, spec.ref);
    if (last) {
      const same = sameRequest(last, spec.args) && last.concept === await jobs.concept();
      const open = !TERMINAL.includes(last.state);
      if (same && (open || (last.state === 'done' && !spec.resumeOpenOnly))) return last;
      if (open) await jobs.cancel(last.id);
    }
    return start(spec);
  }

  // The job document the Tile and Entity editors poll.
  async function document(jobId) {
    const id = Number(String(jobId).slice(JOB_PREFIX.length));
    let row = Number.isSafeInteger(id) && id > 0 && id <= 2147483647 ? await jobs.get(id) : null;
    const doc = (status, extra = {}) => ({
      id: jobId, status, progress: { done: status === 'done' ? 1 : 0, total: 1 }, result: null, error: null, ...extra,
    });
    if (!row) return doc('error', { error: 'No such job.' });
    try {
      if (!TERMINAL.includes(row.state)) row = await jobs.refresh(id);
      if (row.state === 'done') {
        const { error, ...result } = await finish(row);
        return error ? doc('error', { error }) : doc('done', { result });
      }
    } catch (err) {
      if (!err.code) throw err;
      return doc('running', { note: err.message }); // the service is away; the job is not lost
    }
    if (TERMINAL.includes(row.state)) return doc('error', { error: row.error || `Forge Assets: the job was ${row.state}.` });
    return doc(['sending', 'queued'].includes(row.state) ? 'queued' : 'running');
  }

  // Waits for the picture. Throws with the reason when there is none.
  async function make(spec) {
    let row = await startOrResume(spec);
    const until = Date.now() + waitMs;
    while (!TERMINAL.includes(row.state)) {
      if (Date.now() >= until) throw new Error('Forge Assets is still busy with this picture; it is picked up again on the next try.');
      await new Promise((r) => { setTimeout(r, pollMs); }); // eslint-disable-line no-await-in-loop
      row = await jobs.refresh(row.id); // eslint-disable-line no-await-in-loop
    }
    if (row.state !== 'done') throw new Error(row.error || `Forge Assets: the job was ${row.state}.`);
    const result = await finish(row);
    if (result.error) throw new Error(result.error);
    if (result.warning) throw new Error(`Forge Assets found a problem in the picture: ${result.warning}`);
    return result;
  }

  // Same contract as remoteImageProvider.runGeneration, for the art queue.
  async function runGeneration(registryId, _provider, req) {
    remote.setJob(registryId, { status: 'running' });
    try {
      remote.setJob(registryId, { sentBody: { ...req.args, concept: await jobs.concept() } });
      const result = await make(req);
      remote.setJob(registryId, { status: 'done', progress: { done: 1, total: 1 }, result });
    } catch (err) {
      remote.setJob(registryId, { status: 'error', error: err.message });
    }
  }

  return { start, make, document, runGeneration, concept: jobs.concept };
}

const isForgeJobId = (id) => typeof id === 'string' && id.startsWith(JOB_PREFIX);

module.exports = { createForgeImages, toGamePng, isForgeJobId, FORGE_PROVIDER, JOB_PREFIX };
