// Jobs sent to forge-assets, stored so that a restart loses nothing.
//
// A row is written BEFORE its job is sent. If the answer never arrives, the row stays
// `sending` and refreshOpen() looks the job up by its asset name, which is unique per row,
// so a job is never sent twice.
const { getSetting } = require('./gameSettings.js');

const TERMINAL = ['done', 'failed', 'cancelled'];
const SERVICE_STATES = ['queued', 'running', 'processing', ...TERMINAL];
const NAME_PREFIX = 's2-'; // the service's library is shared with other projects
const MAX_NAME = 64;
const POLL_MS = 10000;
// Longer than the client's own call timeout, so a send still in flight is not judged lost.
const SENDING_GRACE_MS = 60000;

class ForgeJobError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ForgeJobError';
    this.code = code;
  }
}

function assetName(label, id) {
  const slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'asset';
  const room = MAX_NAME - NAME_PREFIX.length - String(id).length - 1;
  return `${NAME_PREFIX}${slug.slice(0, room).replace(/-+$/, '')}-${id}`;
}

// jsonb does not keep key order, so requests are compared key by key.
function sameRequest(row, args) {
  return Object.keys(args).every((k) => row.request[k] === args[k]);
}

function createForgeJobs({ pool, client, sendingGraceMs = SENDING_GRACE_MS, pollMs = POLL_MS, log = console }) {
  let timer = null;
  let refreshing = null;

  const chosenConcept = () => getSetting(pool, 'forge_concept');

  async function get(id) {
    return (await pool.query('SELECT * FROM forge_jobs WHERE id = $1', [id])).rows[0] || null;
  }

  async function list(limit = 20) {
    return (await pool.query('SELECT * FROM forge_jobs ORDER BY id DESC LIMIT $1', [limit])).rows;
  }

  async function latest(purpose, ref) {
    return (await pool.query(
      'SELECT * FROM forge_jobs WHERE purpose = $1 AND ref = $2 ORDER BY id DESC LIMIT 1', [purpose, ref],
    )).rows[0] || null;
  }

  async function setResult(id, result) {
    await pool.query('UPDATE forge_jobs SET result = $2::jsonb WHERE id = $1', [id, JSON.stringify(result)]);
    return result;
  }

  // Never moves a finished row back.
  async function save(id, { state, forgeJobId = null, progress = null, versions = null, error = null }) {
    await pool.query(
      `UPDATE forge_jobs SET state = $2, forge_job_id = COALESCE($3, forge_job_id),
         progress = COALESCE($4::jsonb, progress), versions = COALESCE($5::jsonb, versions), error = $6,
         finished_at = CASE WHEN $2 = ANY($7::text[]) THEN now() END
       WHERE id = $1 AND NOT (state = ANY($7::text[]))`,
      [id, state, forgeJobId, progress && JSON.stringify(progress), versions && JSON.stringify(versions), error, TERMINAL],
    );
    return get(id);
  }

  function saveJob(row, job) {
    return save(row.id, {
      state: SERVICE_STATES.includes(job.state) ? job.state : 'queued',
      forgeJobId: job.id || job.jobId,
      progress: job.progress,
      versions: job.versions,
      error: job.error ? String(job.error.message || job.error).slice(0, 500) : null,
    });
  }

  async function submit({ tool, purpose, label, args, ref = '', concept, userId = null }) {
    const useConcept = concept || await chosenConcept();
    await client.call('concept_get', { concept: useConcept });

    const id = (await pool.query("SELECT nextval(pg_get_serial_sequence('forge_jobs', 'id'))::int AS id")).rows[0].id;
    const request = { ...args, name: assetName(label, id), concept: useConcept };
    try {
      await pool.query(
        `INSERT INTO forge_jobs (id, tool, purpose, ref, asset_name, concept, request, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
        [id, tool, purpose, ref, request.name, useConcept, JSON.stringify(request), userId],
      );
    } catch (err) {
      if (err.code === '23505' && err.constraint === 'forge_jobs_one_open_per_ref') {
        throw new ForgeJobError('already_running', 'This is already being made. Wait for it to finish or cancel it.');
      }
      throw err;
    }

    try {
      const answer = await client.call(tool, request);
      return await saveJob({ id }, { state: 'queued', ...answer });
    } catch (err) {
      // A refusal is final. Anything else may have reached the service, so refreshOpen() decides.
      if (err.code === 'tool_error') await save(id, { state: 'failed', error: err.message });
      throw err;
    }
  }

  // A job whose id we never recorded: find it by name, first in the queue, then in the library.
  async function recover(row) {
    if (Date.now() - new Date(row.created_at).getTime() < sendingGraceMs) return;
    const jobs = await client.call('job_list', { limit: 100 });
    const job = jobs.find((j) => j.request?.name === row.asset_name);
    if (job) { await saveJob(row, job); return; }
    const assets = await client.call('asset_list', { search: row.asset_name });
    const asset = assets.find((a) => a.name === row.asset_name);
    if (asset?.versions?.length) {
      const versions = asset.versions.map((v) => ({ name: asset.name, version: v.version, check: v.check }));
      await save(row.id, { state: 'done', versions });
      return;
    }
    await save(row.id, { state: 'failed', error: 'Forge Assets never received this job. Start it again.' });
  }

  async function refreshRow(row) {
    if (!row.forge_job_id) return recover(row);
    try {
      return await saveJob(row, await client.call('job_get', { jobId: row.forge_job_id }));
    } catch (err) {
      if (err.code !== 'tool_error') throw err;
      return save(row.id, { state: 'failed', error: err.message });
    }
  }

  // One job, now. Null when there is no such row.
  async function refresh(id) {
    const row = await get(id);
    if (row && !TERMINAL.includes(row.state)) await refreshRow(row);
    return get(id);
  }

  async function refreshAll() {
    const open = (await pool.query(
      'SELECT * FROM forge_jobs WHERE NOT (state = ANY($1::text[])) ORDER BY id', [TERMINAL],
    )).rows;
    // An unreachable service stops the pass; rows stay open for the next one.
    for (const row of open) await refreshRow(row); // eslint-disable-line no-await-in-loop
  }

  function refreshOpen() {
    if (!refreshing) refreshing = refreshAll().finally(() => { refreshing = null; });
    return refreshing;
  }

  async function cancel(id) {
    const row = await get(id);
    if (!row) throw new ForgeJobError('not_found', 'No such job.');
    if (TERMINAL.includes(row.state)) return row;
    if (!row.forge_job_id) throw new ForgeJobError('still_sending', 'This job is still being sent. Try again in a minute.');
    await client.call('job_cancel', { jobId: row.forge_job_id });
    await refreshRow(row);
    return get(id);
  }

  // Picks up this ref's job from before a restart when it asks for the same thing.
  // reuseDone: whether a finished job may answer for this request too.
  async function startOrResume(spec, { reuseDone = () => true } = {}) {
    const last = await latest(spec.purpose, spec.ref);
    if (last) {
      const same = last.tool === spec.tool && sameRequest(last, spec.args) && last.concept === await chosenConcept();
      const open = !TERMINAL.includes(last.state);
      if (same && (open || (last.state === 'done' && reuseDone(last)))) return last;
      if (open) await cancel(last.id);
    }
    return submit(spec);
  }

  // Waits until the job is done. Throws with the reason when it is not going to be.
  async function wait(row, { everyMs, waitMs, stopped = () => false }) {
    const until = Date.now() + waitMs;
    let now = row;
    while (!TERMINAL.includes(now.state)) {
      if (stopped()) throw new ForgeJobError('stopped', 'Stopped while waiting; the job is picked up again on the next start.');
      if (Date.now() >= until) throw new ForgeJobError('still_busy', 'Forge Assets is still busy with this; it is picked up again on the next try.');
      await new Promise((r) => { setTimeout(r, everyMs); }); // eslint-disable-line no-await-in-loop
      now = await refresh(now.id); // eslint-disable-line no-await-in-loop
    }
    if (now.state !== 'done') throw new ForgeJobError('job_failed', now.error || `Forge Assets: the job was ${now.state}.`);
    return now;
  }

  function start() {
    if (timer || !client.configured) return;
    timer = setInterval(() => {
      refreshOpen().catch((err) => log.warn('forge jobs: refresh failed:', err.message));
    }, pollMs);
    timer.unref();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { submit, startOrResume, wait, refreshOpen, refresh, get, list, latest, setResult, concept: chosenConcept, cancel, start, stop };
}

module.exports = { createForgeJobs, ForgeJobError, assetName, TERMINAL };
