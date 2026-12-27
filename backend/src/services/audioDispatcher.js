// backend/src/services/audioDispatcher.js
//
// Game audio slice 2 (spec §2 "Dispatcher"). The loop that turns queued
// audio_jobs rows into stored clips. Modelled on artDispatcher.js's drain
// half (startDrain/stopDrain/runStatus) -- the differences follow directly
// from audioJobQueue.js's own differences from art's queue:
//   * ONE JOB AT A TIME, in groups (music, ambience, sfx): forge-assets has one
//     graphics card and one shared queue, so sending more at once gains nothing.
//   * REQUEUE ORPHANS AT EVERY START, same reason as art: nodemon restarts on
//     ANY backend edit, which kills a running drain mid-job and leaves its row
//     stuck in 'running' until something notices. Doing it first, before the
//     first claim, is the restart-recovery step -- a crash never loses a job,
//     only costs it one attempt (audioJobQueue.requeueOrphans refunds that
//     too).
//     A sound already asked for is picked up again, not made twice (forgeAudio).
//   * PHASES. A drain runs CYCLES over the whole queue:
//       1. write every pending prompt with the text model;
//       2. make the sounds of each drain group, in DRAIN_ORDER;
//       3. repeat, until both phases come up empty.
//     Work enqueued during phase 2 waits for the next cycle. The text model's
//     box holds one model at a time: a switch it refuses (409: something else
//     is queued or pinned) PAUSES the drain -- visible as `waiting` -- and is
//     retried; it never fails a job.
const audioJobQueue = require('./audioJobQueue');
const audioGeneration = require('./audioGeneration');
const { subjectExists, cueFor } = require('./audioSubjects');
const { createForgeAudio } = require('./forgeAudio');
const rap = require('./remoteAudioProvider');
const aiProviders = require('./aiProviders');
const textProvider = require('./textProvider');
const audioPrompts = require('./audioPrompts');
const { writeSlotPrompt } = require('./audioPromptWriter');
const { loadPromptCatalog } = require('./audioPromptContext');

// How many consecutive job failures end the drain rather than working
// through the rest of the queue.
//
// Same reasoning as art's BREAKER_TRIP: one job failing repeatedly is a bad
// subject and the queue's own MAX_ATTEMPTS already caps that (it stops being
// retried and lands in 'failed'). Several DIFFERENT jobs failing back to back
// is the SERVICE, not the subjects -- and once it is down, ploughing through
// the rest of the queue just converts every remaining job into a failure at
// whatever rate it answers, wasting attempts on subjects that were fine.
// Only stopping bounds that; concurrency doesn't apply here since jobs run
// one at a time already.
//
// An unset/blank env var is the normal case (parseInt('', 10) -> NaN) and
// must fall through to the default rather than making the breaker
// unreachable; a hand-typed '0' or negative value is a misconfiguration with
// the same fix.
function envInt(name, fallback) {
  const v = parseInt(process.env[name], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}
const BREAKER_TRIP = () => envInt('AUDIO_BREAKER_TRIP', 3);

// The longest the drain will sit waiting for a backoff to expire before
// looking again. Not a cap on the backoff itself (fail() computes that) --
// only on how long a single wait goes without rechecking for a stop request
// or a job whose backoff already passed.
const MAX_WAIT_MS = () => envInt('AUDIO_DRAIN_MAX_WAIT_MS', 60000);

// The floor under any computed idle wait. Without it, clock skew between
// this process and Postgres (or a not_before that SKIP LOCKED just barely
// missed) can compute a wait of 0ms or less, which would turn "sleep until
// the backoff passes" into a tight claim/nextClaimableAt hot loop against the
// database instead of an actual wait.
const MIN_IDLE_WAIT_MS = 250;

// The first wait after the box refuses a model switch; it doubles per refusal
// up to MAX_WAIT_MS. There is no limit on how long the drain waits (plan
// 2026-10-03: a box pinned by hand pauses the run until it is unpinned or
// the run is stopped) -- it is visible as runStatus().waiting.
const SWITCH_WAIT_MS = () => envInt('AUDIO_SWITCH_WAIT_MS', 5000);
// A prompt job with no active text provider fails with this, rather than
// waiting: waiting cannot fix configuration.
const NO_TEXT_PROVIDER = 'no text provider — add one under AI Providers';
// Same for an active text provider whose model is blank: there is no brain
// model to switch the box to, and waiting cannot fix that either.
const NO_TEXT_MODEL = 'the text provider has no model set';

// The default prompt step for one claimed prompt job: the real writer
// (audioPromptWriter.writeSlotPrompt), box only -- there is no silent CPU
// fallback in a batch. `cache` lives for one prompt phase, so the catalog
// snapshot is read once per phase, not once per job.
// A job that is not forced and whose slot gained a non-empty prompt since it
// was queued has nothing left to write: it is reported written without a
// model call.
async function writeJobPrompt(db, job, deps, cache) {
  const kind = job.subject_kind;
  const key = job.subject_key;
  const { slot } = job;
  const before = await audioPrompts.getActive(db, kind, key, slot);
  if (!cache.catalog) cache.catalog = await loadPromptCatalog(db);
  const cue = job.clip_kind === 'sfx' ? await cueFor(db, kind, key, slot) : null;
  const write = () => writeSlotPrompt(db, {
    kind, key, slot, hint: job.hint,
  }, {
    tp: deps.tp,
    catalog: cache.catalog,
    cue,
    boxOnly: true,
    // A hand edit saved while the model writes wins (writeSlotPrompt returns
    // { conflict }), forced or not.
    expectActiveId: before ? before.id : null,
  });
  let r = await write();
  // The catalog snapshot is per phase, so a subject added after it was read
  // (and queued since) looks unknown: read the catalog again, once.
  if (!r.ok && r.error === 'unknown subject') {
    cache.catalog = await loadPromptCatalog(db);
    r = await write();
  }
  return r;
}

// Real defaults. Every DB access, the generate call and the sleep are
// injected as `deps` so a test can drive the loop without a provider or a
// real clock -- `startDrain`'s own test enqueues real rows and fakes only
// `resolveAudioProvider`/`generateForSlot`/`sleep`.
const REAL_DEPS = {
  queue: audioJobQueue,
  generateForSlot: audioGeneration.generateForSlot,
  ready: (db) => createForgeAudio({ pool: db }).configured,
  subjectExists,
  sleep: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  now: () => Date.now(),
  // The phases (plan 2026-10-03). switchModel is the box's model gateway;
  // the text provider is loaded the way textProvider.complete loads it; tp is
  // what the default writePrompt hands the real writer.
  switchModel: rap.switchModel,
  loadTextProvider: (db) => aiProviders.loadActiveProviderWithSecret(db, 'text'),
  tp: textProvider,
  writePrompt: writeJobPrompt,
};

// The deps startDrain falls back to when called without its own. Task 4's
// routes start drains this way, so their tests inject fakes through
// __setDeps rather than threading deps through every route handler.
let defaultDeps = REAL_DEPS;

function __setDeps(deps) {
  defaultDeps = deps ? { ...REAL_DEPS, ...deps } : REAL_DEPS;
}

// Sleep in slices short enough to notice a stop request. `deps.sleep` is the
// primitive (real: setTimeout; test: instant) -- slicing is what makes a
// 60-second real wait interruptible, not the sleep function itself.
const SLICE_MS = 1000;
async function sleepSliced(ms, self, deps) {
  let remaining = ms;
  while (remaining > 0) {
    if (self.stopping) return;
    const step = Math.min(SLICE_MS, remaining);
    // eslint-disable-next-line no-await-in-loop
    await deps.sleep(step);
    remaining -= step;
  }
}

// Whether forge-assets is set up on this server. Without it no job can run.
function ready(db, deps = defaultDeps) {
  return deps.ready(db);
}

// A job's bookkeeping write (complete/fail) can itself throw -- e.g. FK 23503
// when complete() points at a clip a concurrent delete removed in between.
// Left to the drain's top-level catch, that one write ended the WHOLE drain
// with 'error' and left the job stuck in 'running'. Instead it costs only
// this job: logged, marked failed if the database still lets us, counted as
// failed, and the loop moves on. Returns true when `write` succeeded.
async function bookkeep(db, deps, self, job, write) {
  try {
    await write();
    return true;
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    console.error(`audio drain: bookkeeping for job ${job.id} failed`, err);
    try {
      await deps.queue.fail(db, job.id, `bookkeeping failed: ${msg}`, { retryable: false });
    } catch (failErr) {
      // Still 'running'; the next drain's requeueOrphans picks it up.
      console.error(`audio drain: could not mark job ${job.id} failed`, failErr);
    }
    self.failed += 1;
    self.error = msg;
    return false;
  }
}

// The text model's box saying "not now" (409/503), not that anything is wrong.
function isBusy(result) {
  return Boolean(result.retryable) && (result.status === 409 || result.status === 503);
}
const errorText = (err) => (err && err.message ? err.message : String(err));

// --- The drain --------------------------------------------------------------
//
// One module-level run, same as art's: two drains against one queue is not a
// speed-up (SKIP LOCKED already makes them safe) and would just make "one
// job at a time" a lie by running two boxes' worth of jobs concurrently.
let run = null;

function runStatus() {
  if (!run) {
    return {
      running: false,
      started_at: null,
      finished_at: null,
      done: 0,
      failed: 0,
      retried: 0,
      current: null,
      stopping: false,
      stopped_reason: null,
      error: null,
      requeued_orphans: 0,
      phase: null,
      waiting: null,
      prompts_written: 0,
      last_progress_at: null,
      scope: null,
    };
  }
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt || null,
    done: run.done,
    failed: run.failed,
    retried: run.retried,
    current: run.current || null,
    stopping: run.stopping,
    stopped_reason: run.stoppedReason || null,
    error: run.error || null,
    requeued_orphans: run.requeuedOrphans,
    // 'prompt' | 'audio' while a phase runs, else null.
    phase: run.phase || null,
    // { model, reason, since } while the box refuses a model switch.
    waiting: run.waiting ? { ...run.waiting } : null,
    // Liveness for the panel: prompts this run wrote (the done count does
    // not move during the prompt phase) and when a job last finished in any
    // way -- done, prompt written, retried or failed.
    prompts_written: run.promptsWritten,
    last_progress_at: run.lastProgressAt || null,
    // SOMET-592 defect 2: null means an UNSCOPED drain (today's whole-queue
    // behaviour -- a page-level "Generate All"/dispatch call, or any batch
    // POST /admin/jobs with no scope requested), which claims across every
    // batch exactly as before. An array is the one or more batch_ids a
    // SCOPED drain (a single slot card's own Generate/Write click) will ever
    // claim from -- see claimNext's batchIds and runCovers below.
    scope: run.batchIds ? [...run.batchIds] : null,
  };
}

// Flags a stop. The loop checks it before every claim, inside every sleep, and
// while waiting for a sound: that job goes back to the queue, and the service
// carries on with it, so the next start picks the finished sound up.
function stopDrain() {
  if (run && run.running) run.stopping = true;
  return runStatus();
}

// SOMET-592 defect 2, the concurrency edge case: whether the CURRENTLY
// RUNNING drain will, on its own, ever claim `batchId` (or, with no
// argument, whether it covers an UNSCOPED request -- a page-level "Generate
// All"/dispatch call, or a batch POST /admin/jobs with no scope of its own).
//
// Called from audioRoutes.js's ALREADY_RUNNING handling: today, a second
// startDrain call hitting ALREADY_RUNNING was always treated as success --
// "the running drain will pick these jobs up regardless" -- which was true
// of every drain before this fix, because every drain was unscoped. That
// stops being true once a drain can be scoped to one batch: a second
// Generate click enqueues a NEW batch while a drain scoped to a DIFFERENT
// batch is still running, and that running drain will never widen to claim
// it (see startDrain's comment for why it does not try to). Reporting
// started:true in that case would silently strand the new job -- queued
// forever, with the UI none the wiser. This function is the honest answer
// the route needs instead:
//   * no run, or not running -> false (nothing is running to cover anything,
//     though callers only ask this from inside an ALREADY_RUNNING catch, so
//     a live run is implied).
//   * the running drain is UNSCOPED (batchIds === null) -> true, always --
//     it claims across every batch exactly as every drain did before this
//     fix, whatever the new request asked for.
//   * the running drain is SCOPED -> true only if `batchId` is exactly one
//     of the batches it already watches (never true for a brand-new batch,
//     since nothing widens a scoped drain's list after it starts); an
//     unscoped request (no `batchId`) is never covered by a scoped drain,
//     because "everything" is precisely what it was scoped to exclude.
function runCovers(batchId) {
  if (!run || !run.running) return false;
  if (run.batchIds === null) return true;
  return batchId != null && run.batchIds.includes(batchId);
}

// Starts a background drain. Returns immediately; poll runStatus().
//
// A PLAIN SYNCHRONOUS FUNCTION: `run` is set, and the loop is kicked off as a
// detached async IIFE, before this returns. That ordering is what makes a
// second call in the same tick see `run.running === true` and throw
// ALREADY_RUNNING -- if `run` were set inside the async body, two calls
// issued back to back (no await between them) would both pass the check.
//
// `opts.batchId` (SOMET-592 defect 2): confines this drain to ONE enqueue's
// batch_id. Set ONCE here, at creation, and never mutated afterwards --
// every claim/hasClaimable/nextClaimableAt call below reads the live
// `self.batchIds` array (never a value captured earlier), but nothing in
// this file ever widens or extends it after the drain starts. That is a
// deliberate simplicity choice over the alternative (letting a second
// caller's request join an in-flight scoped drain's watch list): mutating
// shared state concurrently with the drain's own async idle/stop decisions
// opens a race (a widen landing between "nothing left under the old scope"
// and the drain actually stopping would be silently lost). Instead a scoped
// drain is immutable for its whole life, and runCovers (below) tells a
// second caller the honest truth about whether this run will ever reach
// their batch -- see audioRoutes.js's ALREADY_RUNNING handling.
function startDrain(db, opts = {}) {
  if (run && run.running) {
    const err = new Error('an audio batch is already running');
    err.code = 'ALREADY_RUNNING';
    throw err;
  }

  const deps = opts.deps ? { ...defaultDeps, ...opts.deps } : defaultDeps;

  run = {
    running: true,
    stopping: false,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    done: 0,
    failed: 0,
    retried: 0,
    current: null,
    stoppedReason: null,
    error: null,
    requeuedOrphans: 0,
    phase: null,
    waiting: null,
    promptsWritten: 0,
    lastProgressAt: null,
    batchIds: opts.batchId ? [opts.batchId] : null,
  };
  const self = run;
  // Distinct from `self.failed`/`self.retried`: those are lifetime totals for
  // the whole drain, this is reset on every success (spec: "reset the
  // consecutive-failure count") and is only what the breaker looks at.
  let consecutiveFailures = 0;

  // --- Model switching ------------------------------------------------------
  //
  // `settledModel` is the model this drain last switched the text box to in
  // the current prompt phase; a switch to it again is skipped until a call is
  // refused, which clears it.
  let settledModel = null;

  // Make `model` the box's model. True once it is (or once the box answered
  // something other than busy -- an old box with no gateway, say: the drain
  // then goes ahead and the call itself reports what is wrong), false when
  // the drain was stopped while waiting. A busy refusal (409/503) waits with
  // a doubling backoff, as long as it takes, with run.waiting set so the UI
  // shows it. Never force mode (rap.switchModel never sends it).
  async function ensureModel(model, provider) {
    if (!model || !provider) return true;
    if (settledModel === model) return true;
    let delay = SWITCH_WAIT_MS();
    for (;;) {
      if (self.stopping) return false;
      let r;
      try {
        // eslint-disable-next-line no-await-in-loop
        r = await deps.switchModel(provider, model);
      } catch (err) {
        r = { ok: false, error: errorText(err) };
      }
      if (r.ok || !isBusy(r)) {
        if (!r.ok) console.warn(`audio drain: switching the box to ${model} failed, going ahead without it: ${r.error}`);
        settledModel = model;
        self.waiting = null;
        return true;
      }
      if (!self.waiting || self.waiting.model !== model) {
        self.waiting = { model, reason: String(r.error), since: new Date().toISOString() };
      } else {
        self.waiting.reason = String(r.error);
      }
      // eslint-disable-next-line no-await-in-loop
      await sleepSliced(delay, self, deps);
      delay = Math.min(delay * 2, MAX_WAIT_MS());
    }
  }

  // A provider fault just happened: 'breaker' when it is the one that trips.
  function recordFault() {
    consecutiveFailures += 1;
    return consecutiveFailures >= BREAKER_TRIP() ? 'breaker' : undefined;
  }

  // One job's failed result -> requeue (retry) or failed, counted.
  async function failJob(job, result, opts = {}) {
    let outcome;
    if (await bookkeep(db, deps, self, job, async () => {
      outcome = await deps.queue.fail(db, job.id, result.error, { retryable: Boolean(result.retryable), ...opts });
    })) {
      if (outcome === 'retry') self.retried += 1; else self.failed += 1;
      self.error = String(result.error);
      self.lastProgressAt = new Date().toISOString();
    }
  }

  // One job's successful result -> done. True when the write succeeded.
  async function completeJob(job, result) {
    if (!(await bookkeep(db, deps, self, job, () => deps.queue.complete(db, job.id, result.clip ? result.clip.id : null)))) return false;
    self.done += 1;
    self.lastProgressAt = new Date().toISOString();
    return true;
  }

  // A prompt-phase job: write its slot's prompt with the text model.
  //   written, or a hand edit won the race (conflict) -> the slot has a
  //     prompt: needs_prompt cleared, prompt-only done, any other job back
  //     to the queue for the audio phase (attempt refunded);
  //   busy -> refunded, backoff and pause, exactly as a busy audio call;
  //   anything else -> failed with the writer's own error.
  async function runPrompt(job, textProv, cache) {
    self.current = {
      id: job.id,
      subject_kind: job.subject_kind,
      subject_key: job.subject_key,
      slot: job.slot,
      drain_group: job.drain_group,
      task: 'prompt',
      started_at: new Date().toISOString(),
    };
    let r;
    try {
      // A job that is not forced and whose slot gained a non-empty prompt
      // since it was queued has nothing left to write -- checked before the
      // text provider, so a missing one does not fail a job that needs none.
      const before = job.force_prompt ? null : await audioPrompts.getActive(db, job.subject_kind, job.subject_key, job.slot);
      if (before && before.text) r = { ok: true, row: before, skipped: true };
    } catch (err) {
      r = { ok: false, error: errorText(err) };
    }
    if (!r && !textProv) {
      await failJob(job, { error: NO_TEXT_PROVIDER, retryable: false });
      return undefined;
    }
    if (!r && !textProv.model) {
      await failJob(job, { error: NO_TEXT_MODEL, retryable: false });
      return undefined;
    }
    if (!r) {
      try {
        r = await deps.writePrompt(db, job, deps, cache);
      } catch (err) {
        r = { ok: false, error: errorText(err) };
      }
    }
    if (r.ok || r.conflict) {
      let state;
      if (await bookkeep(db, deps, self, job, async () => { state = await deps.queue.promptWritten(db, job.id); })) {
        if (state === 'done') self.done += 1;
        self.promptsWritten += 1;
        self.lastProgressAt = new Date().toISOString();
      }
      return undefined;
    }
    if (r.busy) {
      settledModel = null;
      await failJob(job, { error: r.error, retryable: true }, { refundAttempt: true });
      return 'pause';
    }
    await failJob(job, { error: r.error || 'the prompt could not be written', retryable: false });
    return undefined;
  }

  // Makes one job's sounds. Returns what the loop does next: undefined (claim
  // the next job), 'pause' (sleep one backoff first), 'stopped' or 'breaker'.
  async function runSound(job) {
    self.current = {
      id: job.id,
      subject_kind: job.subject_kind,
      subject_key: job.subject_key,
      slot: job.slot,
      drain_group: job.drain_group,
      task: 'audio',
      started_at: new Date().toISOString(),
    };
    let result;
    try {
      // A world or creature can be deleted or renamed while its job waits.
      if (await deps.subjectExists(db, job.subject_kind, job.subject_key, job.slot)) {
        result = await deps.generateForSlot(db, {
          ref: job.id,
          subjectKind: job.subject_kind,
          subjectKey: job.subject_key,
          slot: job.slot,
          clipKind: job.clip_kind,
          style: job.style,
          prompt: job.prompt,
          variants: job.variants,
          // bigint comes back from pg as a string.
          seed: job.seed == null ? undefined : Number(job.seed),
        }, { stopped: () => self.stopping });
      } else {
        result = { ok: false, error: 'subject no longer exists', retryable: false };
      }
    } catch (err) {
      result = { ok: false, error: errorText(err), retryable: false };
    }

    if (result.ok) {
      if (await completeJob(job, result)) consecutiveFailures = 0;
      if (result.error) self.error = result.error;
      return undefined;
    }
    if (result.stopped) {
      await bookkeep(db, deps, self, job, () => deps.queue.release(db, [job.id]));
      return 'stopped';
    }
    // Busy or away says nothing about the job, so its attempt is given back.
    // Only faults count towards the breaker, and only a finished job resets it.
    await failJob(job, result, { refundAttempt: Boolean(result.busy || result.away) });
    if (result.busy) return 'pause';
    return result.fault ? recordFault() : undefined;
  }

  // 'pause' sleeps one backoff before claiming again. 'stopped' when a stop landed.
  async function afterClaim(next) {
    if (next === 'pause') await sleepSliced(deps.queue.backoffMs(1), self, deps);
    return self.stopping ? 'stopped' : undefined;
  }

  // Phase 1: every claimable prompt job, under the text model. 'idle' when
  // there was nothing to do (no switch was made), 'ran', or 'stopped'.
  async function promptPhase() {
    if (!(await deps.queue.hasClaimable(db, { phase: 'prompt', batchIds: self.batchIds }))) return 'idle';
    self.phase = 'prompt';
    const textProv = await deps.loadTextProvider(db);
    // /api/text/models lists ids without the gateway's prefix (plan Task 0).
    // Only the box text provider sits behind the model gateway; any other
    // adapter (Ollama, OpenAI-compatible) is called directly, no switch.
    const textModel = textProv && textProv.model && textProvider.isBoxText(textProv) ? `brain:${textProv.model}` : null;
    const cache = {};
    settledModel = null; // a phase boundary always switches (see settledModel)
    for (;;) {
      if (self.stopping) return 'stopped';
      // eslint-disable-next-line no-await-in-loop
      if (textModel && !(await ensureModel(textModel, textProv))) return 'stopped';
      // eslint-disable-next-line no-await-in-loop
      const job = await deps.queue.claimNext(db, { phase: 'prompt', batchIds: self.batchIds });
      if (!job) return 'ran';
      // eslint-disable-next-line no-await-in-loop
      const next = await runPrompt(job, textProv, cache);
      self.current = null;
      // eslint-disable-next-line no-await-in-loop
      if ((await afterClaim(next)) === 'stopped') return 'stopped';
    }
  }

  // Phase 2: the sounds, in DRAIN_ORDER. 'idle', 'ran', 'stopped' or 'breaker'.
  async function audioPhase() {
    let ran = false;
    for (;;) {
      if (self.stopping) return 'stopped';
      // eslint-disable-next-line no-await-in-loop
      const job = await deps.queue.claimNext(db, { phase: 'audio', batchIds: self.batchIds });
      if (!job) return ran ? 'ran' : 'idle';
      ran = true;
      self.phase = 'audio';
      // eslint-disable-next-line no-await-in-loop
      const next = await runSound(job);
      self.current = null;
      if (next === 'breaker' || next === 'stopped') return next;
      // eslint-disable-next-line no-await-in-loop
      if ((await afterClaim(next)) === 'stopped') return 'stopped';
    }
  }
  (async () => {
    try {
      // RESTART RECOVERY. A nodemon reload (any backend edit) kills a running
      // drain mid-job and leaves its row stuck in 'running'.
      self.requeuedOrphans = await deps.queue.requeueOrphans(db);

      if (!(await ready(db, deps))) {
        const err = new Error('Forge Assets is not set up on this server');
        err.code = 'NOT_CONFIGURED';
        throw err;
      }

      for (;;) {
        if (self.stopping) { self.stoppedReason = 'stopped'; break; }

        // eslint-disable-next-line no-await-in-loop
        const prompted = await promptPhase();
        if (prompted === 'stopped') { self.stoppedReason = 'stopped'; break; }
        // eslint-disable-next-line no-await-in-loop
        const audio = await audioPhase();
        self.phase = null;
        self.current = null;
        if (audio === 'stopped') { self.stoppedReason = 'stopped'; break; }
        if (audio === 'breaker') { self.stoppedReason = audio; break; }
        if (prompted === 'idle' && audio === 'idle') {
          // Nothing claimable does not mean the queue is empty -- it also
          // happens when every remaining job is sitting out its retry
          // backoff. Ending the drain on that would silently strand a queue
          // full of retryable jobs; nextClaimableAt tells the two apart.
          // eslint-disable-next-line no-await-in-loop
          const next = await deps.queue.nextClaimableAt(db, { batchIds: self.batchIds });
          if (!next) { self.stoppedReason = 'empty'; break; }
          const rawWaitMs = new Date(next).getTime() - deps.now();
          const waitMs = Math.min(Math.max(rawWaitMs, MIN_IDLE_WAIT_MS), MAX_WAIT_MS());
          // eslint-disable-next-line no-await-in-loop
          await sleepSliced(waitMs, self, deps);
          if (self.stopping) { self.stoppedReason = 'stopped'; break; }

        }
      }
    } catch (err) {
      // Anything that escaped the per-job handlers above (requeueOrphans,
      // claimNext, forge-assets not being set up, a DB connection drop) ends
      // the whole drain rather than the loop retrying forever against a
      // database it can no longer reach.
      self.error = err && err.message ? err.message : String(err);
      if (err && err.code === 'NOT_CONFIGURED') self.stoppedReason = 'not_configured';
      else if (!self.stoppedReason) self.stoppedReason = 'error';
    } finally {
      self.current = null;
      self.phase = null;
      self.waiting = null;
      self.running = false;
      self.finishedAt = new Date().toISOString();
    }
  })();

  return runStatus();
}

// Tests only: forget the run so one case cannot leave another looking busy.
function __resetRun() { run = null; }

module.exports = {
  startDrain,
  stopDrain,
  runStatus,
  runCovers,
  __resetRun,
  __setDeps,
  ready,
  NO_TEXT_PROVIDER,
  NO_TEXT_MODEL,
};
