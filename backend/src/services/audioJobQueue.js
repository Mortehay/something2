// backend/src/services/audioJobQueue.js
//
// The audio generation queue (spec §2 "Dispatcher"). Modelled on
// artJobQueue.js; the differences are deliberate:
//   * claimed one at a time in DRAIN_ORDER groups (music, ambience, sfx), so
//     forge-assets changes model as rarely as possible;
//   * requeueOrphans runs at every drain start: a nodemon restart (ANY backend
//     edit) kills a running drain mid-job, and art's manual "requeue stale"
//     button is exactly the step people forget.
//   * PHASES (plan 2026-10-03): a queued job is either waiting for its
//     prompt (needs_prompt -- the PROMPT phase, the box's text model) or
//     ready for audio (the AUDIO phase). The claims and nextClaimableAt take
//     the phase, so the drain writes every prompt first and only then makes
//     sounds.
const DRAIN_ORDER = ['music', 'ambience', 'sfx'];
const MAX_ATTEMPTS = Number(process.env.AUDIO_JOB_MAX_ATTEMPTS) || 3;
// Validated like audioDispatcher's envInt (finite and > 0, else the
// default): a stray negative or zero value here doesn't just miscompute a
// backoff, it would make backoffMs(1) negative or zero, and the dispatcher's
// busy-response pause (audioDispatcher.js, `sleepSliced(deps.queue.backoffMs(1), ...)`)
// would then sleep for ~0ms instead of actually pausing before the next claim.
const RETRY_BASE_MS = () => {
  const v = Number(process.env.AUDIO_JOB_RETRY_BASE_MS);
  return Number.isFinite(v) && v > 0 ? v : 30000;
};

function backoffMs(attempts) {
  const jitter = 0.75 + Math.random() * 0.5;
  return Math.round(RETRY_BASE_MS() * 2 ** Math.max(0, attempts - 1) * jitter);
}

// The WHERE fragment for one phase (constant SQL, never caller text):
//   'prompt'  jobs whose prompt the prompt phase must write first;
//   'audio'   jobs ready to generate (a prompt-only job never is);
//   none      anything either phase could take -- what a phase-less claim
//             and the drain's idle wait look at.
function phaseFilter(phase, alias = '') {
  const a = alias ? `${alias}.` : '';
  if (phase === 'prompt') return `${a}needs_prompt`;
  if (phase === 'audio') return `NOT ${a}needs_prompt AND NOT ${a}prompt_only`;
  if (phase === undefined || phase === null) return `(${a}needs_prompt OR NOT ${a}prompt_only)`;
  throw new Error(`unknown audio job phase ${phase}`);
}

// needs_prompt is decided here, once, in the INSERT itself (one LEFT JOIN on
// the active prompts, not a query per item): force_prompt, or no style and
// no prompt of the item's own AND no non-empty active audio_prompts row.
// The item's own style counts because generateForSlot uses an explicit style
// or prompt as it is and never reads the stored prompt then -- a prompt
// written for such a job would be thrown away. A
// stored '' means "cleared", i.e. no prompt (generateForSlot reads it the
// same way). A prompt_only item that needs no prompt has nothing to do and
// is stored 'done' rather than queued: no phase would ever claim it.
async function enqueue(db, items, { batchId = null } = {}) {
  const batch = batchId || (await db.query('SELECT gen_random_uuid() AS id')).rows[0].id;
  const cols = {
    kind: [], key: [], slot: [], clip: [], style: [], prompt: [], seed: [],
    force: [], promptOnly: [], variants: [], hint: [],
  };
  for (const it of items) {
    cols.kind.push(it.subject_kind); cols.key.push(it.subject_key); cols.slot.push(it.slot);
    if (!DRAIN_ORDER.includes(it.clip_kind)) throw new Error(`no drain group for ${it.clip_kind}`);
    cols.clip.push(it.clip_kind);
    cols.style.push(it.style || null); cols.prompt.push(it.prompt || null);
    cols.seed.push(Number.isInteger(it.seed) ? it.seed : null);
    cols.force.push(it.force_prompt === true);
    cols.promptOnly.push(it.prompt_only === true);
    cols.variants.push(Number.isInteger(it.variants) ? it.variants : null);
    cols.hint.push(typeof it.hint === 'string' && it.hint ? it.hint : null);
  }
  const r = await db.query(
    `INSERT INTO audio_jobs (batch_id, subject_kind, subject_key, slot, clip_kind, drain_group,
                             style, prompt, seed, needs_prompt, force_prompt, prompt_only, state, variants, hint)
     SELECT $1, k, key, s, c, c, st, pr, sd, needs, fp, po,
            CASE WHEN po AND NOT needs THEN 'done' ELSE 'queued' END, va, hi
       FROM (
         SELECT u.*, (u.fp OR (u.st IS NULL AND u.pr IS NULL AND (p.id IS NULL OR p.text = ''))) AS needs
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::bigint[],
                       $9::boolean[], $10::boolean[], $11::int[], $12::text[])
             WITH ORDINALITY AS u(k, key, s, c, st, pr, sd, fp, po, va, hi, ord)
           LEFT JOIN audio_prompts p ON p.active AND p.subject_kind = u.k AND p.subject_key = u.key AND p.slot = u.s
       ) x
      -- Ids in item order: the join may reorder rows, and the drain claims by id.
      ORDER BY ord
     ON CONFLICT DO NOTHING RETURNING *`,
    [batch, cols.kind, cols.key, cols.slot, cols.clip, cols.style, cols.prompt, cols.seed,
      cols.force, cols.promptOnly, cols.variants, cols.hint],
  );
  const got = new Set(r.rows.map((j) => `${j.subject_kind}/${j.subject_key}/${j.slot}`));
  const already_live = items
    .filter((it) => !got.has(`${it.subject_kind}/${it.subject_key}/${it.slot}`))
    .map(({ subject_kind, subject_key, slot }) => ({ subject_kind, subject_key, slot }));
  return { batch_id: batch, queued: r.rows, already_live };
}

// Claims the next job, or null. `phase` (see phaseFilter) and `group` limit the
// claim to one phase and one drain group.
//
// `batchIds` (SOMET-592) restricts a claim to the caller's own enqueue(s): a
// single slot card's Generate must never run other queued jobs. Null or absent
// claims from the whole queue.
async function claimNext(db, { phase, group, batchIds } = {}) {
  const scope = Array.isArray(batchIds) && batchIds.length ? batchIds : null;
  const r = await db.query(
    `UPDATE audio_jobs SET state = 'running', attempts = attempts + 1, claimed_at = now(), updated_at = now()
      WHERE id = (
        SELECT id FROM audio_jobs
         WHERE state = 'queued' AND (not_before IS NULL OR not_before <= now())
           AND ${phaseFilter(phase)} AND ($2::text IS NULL OR drain_group = $2)
           AND ($3::uuid[] IS NULL OR batch_id = ANY($3))
         ORDER BY array_position($1::text[], drain_group), id
         FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING *`,
    [DRAIN_ORDER, group || null, scope],
  );
  return r.rows[0] || null;
}

// Whether `phase` (and `group`) has a job claimable right now. The drain asks
// this before switching the box's model, so it never switches for a phase
// or group that has nothing to run. `batchIds`: same scope as claimNext, so
// a scoped drain's own idle/phase-skip decisions stay confined to its batch.
async function hasClaimable(db, { phase, group, batchIds } = {}) {
  const scope = Array.isArray(batchIds) && batchIds.length ? batchIds : null;
  const r = await db.query(
    `SELECT EXISTS (
       SELECT 1 FROM audio_jobs
        WHERE state = 'queued' AND (not_before IS NULL OR not_before <= now())
          AND ${phaseFilter(phase)} AND ($1::text IS NULL OR drain_group = $1)
          AND ($2::uuid[] IS NULL OR batch_id = ANY($2))) AS any`,
    [group || null, scope],
  );
  return r.rows[0].any;
}

// A claimed job's prompt was written (or a hand edit won the race -- the
// slot has a prompt either way). A prompt-only job is done; any other goes
// back to 'queued' for the audio phase, with the attempt the prompt claim
// spent refunded (writing the prompt was not an attempt at the audio) and no
// backoff. A FORCED job also drops its own style and prompt: whoever ticked
// Force wants the new stored prompt used, and generateForSlot would let an
// explicit style or prompt win over it. Returns the state written, or null
// when the row was no longer 'running' (nothing changed).
async function promptWritten(db, id) {
  const r = await db.query(
    `UPDATE audio_jobs
        SET needs_prompt = false, last_error = NULL, not_before = NULL, updated_at = now(),
            style = CASE WHEN force_prompt THEN NULL ELSE style END,
            prompt = CASE WHEN force_prompt THEN NULL ELSE prompt END,
            state = CASE WHEN prompt_only THEN 'done' ELSE 'queued' END,
            attempts = CASE WHEN prompt_only THEN attempts ELSE GREATEST(attempts - 1, 0) END,
            claimed_at = CASE WHEN prompt_only THEN claimed_at ELSE NULL END
      WHERE id = $1 AND state = 'running'
      RETURNING state`,
    [id],
  );
  return r.rows[0] ? r.rows[0].state : null;
}

// Claimed jobs straight back to 'queued', attempt refunded, NO backoff. For
// jobs that were never actually tried, such as one a stopped drain left waiting.
async function release(db, ids) {
  if (!ids.length) return 0;
  return (await db.query(
    `UPDATE audio_jobs SET state = 'queued', attempts = GREATEST(attempts - 1, 0), claimed_at = NULL,
            not_before = NULL, updated_at = now()
      WHERE id = ANY($1::bigint[]) AND state = 'running'`,
    [ids],
  )).rowCount;
}

async function complete(db, id, clipId) {
  await db.query(
    `UPDATE audio_jobs SET state = 'done', clip_id = $2, last_error = NULL, updated_at = now() WHERE id = $1`,
    [id, clipId],
  );
}

// `refundAttempt` is for a service that is BUSY or away: "not now" is not
// a strike against the job, so the attempt the claim just spent on it is
// given back (GREATEST(attempts-1,0), same refund requeueOrphans already
// does for an orphaned row) and it is always requeued -- MAX_ATTEMPTS is a
// budget for THIS job being bad, and a busy answer says nothing about that.
async function fail(db, id, error, { retryable = false, refundAttempt = false } = {}) {
  const row = (await db.query('SELECT attempts FROM audio_jobs WHERE id = $1', [id])).rows[0];
  if (!row) return 'failed';
  const attempts = refundAttempt ? Math.max(row.attempts - 1, 0) : row.attempts;
  const retry = retryable && (refundAttempt || attempts < MAX_ATTEMPTS);
  await db.query(
    `UPDATE audio_jobs SET state = $2, last_error = $3, updated_at = now(), attempts = $5,
            not_before = CASE WHEN $2 = 'queued' THEN now() + ($4::int * interval '1 millisecond') ELSE NULL END
      WHERE id = $1`,
    [id, retry ? 'queued' : 'failed', String(error).slice(0, 2000), retry ? backoffMs(attempts) : 0, attempts],
  );
  return retry ? 'retry' : 'failed';
}

async function requeueOrphans(db) {
  const r = await db.query(
    `UPDATE audio_jobs SET state = 'queued', attempts = GREATEST(attempts - 1, 0), claimed_at = NULL, updated_at = now()
      WHERE state = 'running'`,
  );
  return r.rowCount;
}

// Same phase/group/batchIds filter as claimNext, so "nothing claimable yet"
// and "nothing left" are told apart over exactly the rows a claim could
// take -- a scoped drain's idle wait must not be computed over the WHOLE
// queue's backoffs when it can only ever claim its own batch.
async function nextClaimableAt(db, { phase, group, batchIds } = {}) {
  const scope = Array.isArray(batchIds) && batchIds.length ? batchIds : null;
  const r = await db.query(
    `SELECT min(COALESCE(not_before, now())) AS at FROM audio_jobs
      WHERE state = 'queued' AND ${phaseFilter(phase)} AND ($1::text IS NULL OR drain_group = $1)
        AND ($2::uuid[] IS NULL OR batch_id = ANY($2))`,
    [group || null, scope],
  );
  return r.rows[0].at;
}

async function stats(db) {
  const r = await db.query(
    `SELECT drain_group, state, count(*)::int AS n,
            count(*) FILTER (WHERE state = 'queued' AND not_before > now())::int AS backoff,
            count(*) FILTER (WHERE needs_prompt)::int AS prompts
       FROM audio_jobs GROUP BY 1, 2`,
  );
  // `prompts`: queued/running jobs still waiting for the PROMPT phase. They
  // count as queued above, so without this the admin cannot tell a prompt
  // phase working through them (the done bar does not move until it ends)
  // from a stalled drain.
  const out = {};
  let backoff = 0;
  for (const g of DRAIN_ORDER) out[g] = {
    queued: 0, running: 0, done: 0, failed: 0, prompts: 0,
  };
  for (const row of r.rows) {
    out[row.drain_group] = out[row.drain_group] || {
      queued: 0, running: 0, done: 0, failed: 0, prompts: 0,
    };
    out[row.drain_group][row.state] = row.n;
    if (row.state === 'queued' || row.state === 'running') out[row.drain_group].prompts += row.prompts;
    backoff += row.backoff;
  }
  return { groups: out, backoff };
}

async function recent(db, limit = 50) {
  return (await db.query(
    `SELECT id, batch_id, subject_kind, subject_key, slot, drain_group, state, attempts, last_error, not_before,
            clip_id, updated_at
       FROM audio_jobs ORDER BY updated_at DESC, id DESC LIMIT $1`,
    [limit],
  )).rows;
}

// Failed jobs counted by reason, most common first. `recent` shows only the
// newest rows, so a few late failures hid hundreds of older ones with a
// different cause (721 "no cue" behind 9 duplicates). Take numbers are
// folded out so one reason is one row.
async function failureReasons(db, limit = 8) {
  return (await db.query(
    `SELECT regexp_replace(COALESCE(last_error, 'no detail'), '\\(takes? [0-9-]+\\)', '(take N)', 'g') AS reason,
            count(*)::int AS n
       FROM audio_jobs WHERE state = 'failed'
      GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT $1`,
    [limit],
  )).rows;
}

// "Latest job of a slot", stated once for slotJobs and retryFailed: a live
// (queued/running) row first -- that is what is happening to the slot now --
// then the most recently UPDATED row, then the highest id. updated_at, not
// id alone: a retried row keeps its old id, so after it fails again it is
// the newest event even though a later `done` row has a higher id.
const LATEST_ORDER = `subject_kind, subject_key, slot,
                      (state IN ('queued', 'running')) DESC, updated_at DESC, id DESC`;

// failed -> queued, attempts reset (SOMET-596 rework). One transaction that
// re-queues EXACTLY ONE row per slot -- the slot's latest job -- and only
// for slots whose latest job overall is `failed`:
//   * a slot that has since succeeded (latest job `done`) is not resurrected,
//     so a stale failure behind a done row does not regenerate a slot that
//     already has sound;
//   * a slot with a live job has a live latest row, so it is skipped and the
//     re-queue can never collide with audio_jobs_one_live_per_slot;
//   * the rows flipped are named by id, so two failed rows on one slot can
//     never both become 'queued' (the old whole-table UPDATE could, if a
//     job failed between its DELETE and its UPDATE).
// The slot's OLDER failed rows are deleted in the same transaction, so the
// slot is left with one row to show.
//
// `ids` (the by-cause panel's "Retry these N") scopes this to the slots those
// failed jobs belong to: naming any failed row of a slot -- even an older
// duplicate -- retries that slot once, through its latest row. Ids that are
// not failed jobs name no slot and are ignored.
async function retryFailed(db, { ids } = {}) {
  const client = typeof db.connect === 'function' ? await db.connect() : db;
  const owned = client !== db;
  try {
    if (owned) await client.query('BEGIN');
    const params = [];
    let scope = '';
    if (ids !== undefined) {
      params.push(ids);
      scope = `WHERE (subject_kind, subject_key, slot) IN (
                 SELECT subject_kind, subject_key, slot FROM audio_jobs
                  WHERE state = 'failed' AND id = ANY($1::bigint[]))`;
    }
    const targets = (await client.query(
      `SELECT id, subject_kind, subject_key, slot FROM (
         SELECT DISTINCT ON (subject_kind, subject_key, slot) id, subject_kind, subject_key, slot, state
           FROM audio_jobs ${scope}
          ORDER BY ${LATEST_ORDER}
       ) latest
       WHERE state = 'failed'`,
      params,
    )).rows;
    let requeued = 0;
    if (targets.length) {
      const keep = targets.map((r) => r.id);
      await client.query(
        `DELETE FROM audio_jobs a
          USING unnest($1::text[], $2::text[], $3::text[]) AS t(k, key, s)
          WHERE a.state = 'failed' AND a.subject_kind = t.k AND a.subject_key = t.key AND a.slot = t.s
            AND NOT (a.id = ANY($4::bigint[]))`,
        [targets.map((r) => r.subject_kind), targets.map((r) => r.subject_key), targets.map((r) => r.slot), keep],
      );
      // NOT EXISTS: an enqueue that committed a live row for the slot AFTER
      // the SELECT above (READ COMMITTED sees it here) must win -- flipping
      // this row too would trip audio_jobs_one_live_per_slot and 500 the
      // whole retry. Such a slot is skipped, and rowCount counts only the
      // rows actually re-queued.
      requeued = (await client.query(
        `UPDATE audio_jobs a SET state = 'queued', attempts = 0, not_before = NULL, last_error = NULL, updated_at = now()
          WHERE a.id = ANY($1::bigint[]) AND a.state = 'failed'
            AND NOT EXISTS (SELECT 1 FROM audio_jobs l
                             WHERE l.state IN ('queued', 'running') AND l.subject_kind = a.subject_kind
                               AND l.subject_key = a.subject_key AND l.slot = a.slot)`,
        [keep],
      )).rowCount;
    }
    if (owned) await client.query('COMMIT');
    return requeued;
  } catch (err) {
    if (owned) await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    if (owned) client.release();
  }
}

// The slot table's job per (kind, key, slot) (SOMET-596): the slot's latest
// job (LATEST_ORDER above), reported only if it is queued, running or
// failed. A slot whose latest job is `done` therefore shows no job at all,
// even with older failed rows left behind: it has sound now, and listing the
// stale failure would put it in the failed filter and the by-cause panel for
// a problem that is gone.
async function slotJobs(db) {
  return (await db.query(
    `SELECT id, subject_kind, subject_key, slot, status, error, attempts, updated_at FROM (
       SELECT DISTINCT ON (subject_kind, subject_key, slot)
              id, subject_kind, subject_key, slot, state AS status, last_error AS error, attempts, updated_at
         FROM audio_jobs
        ORDER BY ${LATEST_ORDER}
     ) latest
     WHERE status IN ('queued', 'running', 'failed')
     ORDER BY subject_kind, subject_key, slot`,
  )).rows;
}

async function clear(db, { states = ['queued', 'failed', 'done'] } = {}) {
  const allowed = states.filter((s) => s === 'queued' || s === 'failed' || s === 'done');
  if (!allowed.length) return 0;
  return (await db.query('DELETE FROM audio_jobs WHERE state = ANY($1)', [allowed])).rowCount;
}

// The by-cause panel's "Delete these N": removes only FAILED rows among
// `ids`. A failed row is never claimed, so this is safe while a drain runs;
// an id that is queued, running or done is left alone.
async function deleteFailed(db, ids) {
  if (!ids.length) return 0;
  return (await db.query(
    "DELETE FROM audio_jobs WHERE state = 'failed' AND id = ANY($1::bigint[])", [ids],
  )).rowCount;
}

module.exports = {
  DRAIN_ORDER,
  MAX_ATTEMPTS,
  backoffMs,
  failureReasons,
  enqueue,
  claimNext,
  hasClaimable,
  promptWritten,
  release,
  complete,
  fail,
  requeueOrphans,
  nextClaimableAt,
  stats,
  recent,
  retryFailed,
  deleteFailed,
  slotJobs,
  clear,
};
