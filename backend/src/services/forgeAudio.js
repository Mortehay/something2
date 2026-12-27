// Sounds, ambience and music from forge-assets: start or pick up a job, wait, fetch the clips.
const { checkClipBuffer, AUDIO_SIZE_CAPS } = require('./audioInfo.js');
const { fromEnv } = require('./forgeClient.js');
const { createForgeJobs } = require('./forgeJobs.js');

const PURPOSE = 'audio';
const POLL_MS = 3000;
// The service's queue is shared, so a job can wait a long time before it starts.
const WAIT_MS = 60 * 60 * 1000;
const FILE = 'final.webm';

// The service cannot be used right now; says nothing about the sound asked for.
const AWAY = ['unreachable', 'unauthorized', 'not_configured'];
// Our job is still there, or its place is taken for the moment.
const BUSY = ['already_running', 'still_sending', 'still_busy'];

class ClipError extends Error {}

// An error as the sound queue reads it:
//   stopped  the batch was stopped; the job carries on at the service
//   busy     try later, no attempt spent
//   away     the same, and it counts towards stopping the batch
//   fault    the service failed at this one; an attempt is spent
//   none     the request itself is no good; trying again will not help
function failure(err) {
  const base = { ok: false, error: err.message, retryable: true };
  if (err.code === 'stopped') return { ...base, stopped: true };
  if (BUSY.includes(err.code)) return { ...base, busy: true };
  if (AWAY.includes(err.code)) return { ...base, away: true, fault: true };
  if (err instanceof ClipError || ['bad_response', 'job_failed'].includes(err.code)) return { ...base, fault: true };
  return { ...base, retryable: false };
}

function createForgeAudio({ pool, client = fromEnv(), jobs = createForgeJobs({ pool, client }), pollMs = POLL_MS, waitMs = WAIT_MS }) {
  async function fetchClip(version, clipKind) {
    const { links = {}, record = {} } = await client.call('asset_get', { name: version.name, version: version.version });
    if (!links[FILE]) throw new ClipError('Forge Assets finished without a game sound file.');
    const { buffer } = await client.download(links[FILE], { maxBytes: AUDIO_SIZE_CAPS[clipKind] });
    const checked = checkClipBuffer(buffer, clipKind);
    if (!checked.ok) throw new ClipError(`Forge Assets sent a sound that cannot be used: ${checked.error}`);
    return { buffer, durationMs: checked.durationMs, seed: Number.isSafeInteger(record.seed) ? record.seed : null };
  }

  // -> { ok, clips: [{ buffer, durationMs, seed }], prompt, stored(result) } or a failure().
  // `ref` names the queue job, so a restart picks its sound up instead of making another.
  // Call stored() once the clips are saved: only then is the job used up.
  async function make({ ref, label, clipKind, args, stopped }) {
    try {
      const started = await jobs.startOrResume({
        tool: clipKind === 'music' ? 'generate_music' : 'generate_sound', purpose: PURPOSE, ref, label, args,
      }, { reuseDone: (row) => !row.result });
      const row = await jobs.wait(started, { everyMs: pollMs, waitMs, stopped });
      if (!row.versions.length) throw new ClipError('Forge Assets finished without a sound.');
      const clips = [];
      try {
        // The service listens to its own work: a silent or distorted take is left out.
        const usable = row.versions.filter((v) => v.check?.verdict !== 'bad');
        if (!usable.length) throw new ClipError(`Forge Assets found a problem in the sound: ${row.versions[0].check.summary}`);
        for (const v of usable) clips.push(await fetchClip(v, clipKind)); // eslint-disable-line no-await-in-loop
      } catch (err) {
        // A bad file stays bad, so the next try makes a new sound.
        if (err instanceof ClipError) await jobs.setResult(row.id, { error: err.message });
        throw err;
      }
      return { ok: true, clips, prompt: row.request.prompt, stored: (result) => jobs.setResult(row.id, result) };
    } catch (err) {
      return failure(err);
    }
  }

  return { configured: client.configured, make };
}

module.exports = { createForgeAudio, failure };
