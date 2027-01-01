// Draws the art queue on forge-assets.
//
// dispatch() claims a few jobs and draws them; startDrain() runs the whole queue in the
// background, prompts first, then pictures. The queue's state machine is in artJobQueue.js.
const queue = require('./artJobQueue.js');
const catalogSubjects = require('./catalogSubjects.js');
const history = require('./artGenerations.js');
const promptNotes = require('./artPromptNotes.js');
const descriptions = require('./artPromptDescriptions.js');
const subjectDescriber = require('./subjectDescriber.js');
const failures = require('./artFailures.js');
const forgePrompt = require('./forgePrompt.js');
const { ENGINE } = require('./forgeImages.js');
const { loadBiomes } = require('./biomes.js');

// One at a time: the service has one GPU, and its queue is shared with other projects.
const DEFAULT_CONCURRENCY = () => parseInt(process.env.ART_DISPATCH_CONCURRENCY || '1', 10);

// How many DIFFERENT subjects must fail in a row before the service is judged down. One
// subject failing repeatedly is a bad subject and must not stop the rest.
const BREAKER_TRIP = () => parseInt(process.env.ART_BREAKER_TRIP || '3', 10);

const MAX_IDLE_WAIT_MS = () => parseInt(process.env.ART_DRAIN_MAX_WAIT_MS || '60000', 10);

const messageOf = (err) => String(err && err.message ? err.message : err);

// Subjects by key, each kind's list read once. A failed read is not remembered.
function subjectResolver(db, subjects = catalogSubjects) {
  const byKind = new Map();
  return async function get(kind, key) {
    if (!byKind.has(kind)) {
      const reg = subjects.registryFor(kind);
      if (!reg) throw new Error(`unknown subject kind: ${kind}`);
      const loading = reg.list(db).then((list) => new Map(list.map((s) => [s.key, s])));
      byKind.set(kind, loading);
      loading.catch(() => byKind.delete(kind));
    }
    return (await byKind.get(kind)).get(key) || null;
  };
}

async function biomeOf(db, subject) {
  return subject.biome ? (await loadBiomes(db, [subject.biome]))[0] || null : null;
}

// `args` is exactly what is sent; the rest identifies the job.
async function requestForSubject(db, job, subject, reg) {
  const { phrase, promptModel } = await descriptions.subjectPhrase(
    db, job.subject_kind, job.subject_key, subject.basePrompt,
  );
  const seed = Number(job.seed);
  let args;
  if (reg.generationKind === 'tile') {
    args = forgePrompt.tileArgs({ base: subject.basePrompt, phrase, biome: await biomeOf(db, subject), seed });
  } else {
    const { corrections, avoid } = promptNotes.splitNotes(
      await promptNotes.listActive(db, job.subject_kind, job.subject_key),
    );
    args = forgePrompt.objectArgs({
      phrase: forgePrompt.iconPhrase(job.subject_kind, {
        name: catalogSubjects.labelSubject(subject.name), phrase, written: phrase !== subject.basePrompt,
      }),
      kind: forgePrompt.forgeKind(job.subject_kind, subject.row),
      pose: forgePrompt.iconPose(job.subject_kind, subject.row || {}, phrase), corrections, avoid, seed,
    });
  }
  return { purpose: 'art', ref: String(job.id), label: subject.name || subject.key, args, promptModel };
}

async function runOne(db, job, {
  images, resolveSubject = subjectResolver(db), subjects = catalogSubjects,
} = {}) {
  const startedAt = Date.now();
  const label = `${job.subject_kind}/${job.subject_key}`;
  let sent = null;
  let promptModel = null;

  const fail = async (message) => {
    await history.record(db, { job, model: ENGINE, req: sent, outcome: 'failed', error: message, promptModel });
    // A service that is away answers at once; that must not use up the subject's attempts.
    const refundAttempt = Date.now() - startedAt < queue.FAST_FAULT_MS() && failures.classify(message).retryable;
    const row = await queue.fail(db, job.id, new Error(message), { refundAttempt });
    return {
      id: job.id, ok: false, error: message, subject: label, terminal: Boolean(row && row.state === 'failed'),
    };
  };

  const reg = subjects.registryFor(job.subject_kind);
  if (!reg) return fail(`unknown subject kind: ${job.subject_kind}`);
  const subject = await resolveSubject(job.subject_kind, job.subject_key);
  if (!subject) return fail(`subject ${label} is no longer in the catalogue`);

  let result;
  try {
    const { promptModel: model, ...spec } = await requestForSubject(db, job, subject, reg);
    promptModel = model;
    sent = { ...spec.args, concept: await images.concept() };
    result = await images.make(spec);
  } catch (err) {
    return fail(messageOf(err));
  }
  try {
    await reg.write(db, job.subject_key, result.image_key);
  } catch (err) {
    return fail(`image ${result.image_key} was generated but could not be recorded: ${messageOf(err)}`);
  }
  await history.record(db, {
    job, model: ENGINE, req: sent, outcome: 'done', imageKey: result.image_key, promptModel,
  });
  await queue.complete(db, job.id);
  return { id: job.id, ok: true, imageKey: result.image_key, subject: label };
}

// Writes a new description for a queued subject, before its picture is drawn.
async function writePromptForJob(db, job, {
  subjects = catalogSubjects,
  describer = subjectDescriber,
  descriptionStore = descriptions,
  resolveSubject = subjectResolver(db, subjects),
} = {}) {
  if (!subjects.registryFor(job.subject_kind)) throw new Error(`unknown subject kind: ${job.subject_kind}`);
  if (!subjects.takesDescription(job.subject_kind)) {
    throw new Error(`${job.subject_kind} builds its own prompt and cannot regenerate one`);
  }
  const subject = await resolveSubject(job.subject_kind, job.subject_key);
  if (!subject) throw new Error(`subject ${job.subject_kind}/${job.subject_key} is no longer in the catalogue`);
  const written = await describer.describeSubject(db, subject, { length: 'medium' });
  await descriptionStore.replace(db, job.subject_kind, job.subject_key, {
    text: written.text, length: 'medium', model: written.model, sourcePrompt: subject.basePrompt,
  });
  return written;
}

const stableJson = (obj) => JSON.stringify(Object.keys(obj).sort().map((k) => [k, obj[k]]));

// Would this failed job send something different now? If not, the same seed draws the
// same picture and a plain retry is pointless.
async function requestChangedSinceFailure(db, job, {
  subjects = catalogSubjects, resolveSubject = subjectResolver(db, subjects), concept = null,
} = {}) {
  const { rows: [last] } = await db.query(
    `SELECT composed_prompt, params FROM art_generations
      WHERE art_job_id = $1 AND outcome = 'failed'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [job.id],
  );
  if (!last || last.composed_prompt == null) return false;
  if (!last.params?.concept) return true; // drawn by an engine that is gone
  const reg = subjects.registryFor(job.subject_kind);
  const subject = reg && await resolveSubject(job.subject_kind, job.subject_key);
  if (!subject) return false;
  const now = { ...(await requestForSubject(db, job, subject, reg)).args, concept };
  return stableJson({ prompt: now.prompt, ...history.paramsFrom(now) })
    !== stableJson({ prompt: last.composed_prompt, ...history.paramsFrom(last.params) });
}

// Claims up to `limit` jobs and draws them. onResult may return 'stop'; jobs not yet
// started then go back to the queue untouched.
async function dispatch(db, {
  images, limit = 10, concurrency = DEFAULT_CONCURRENCY(), onResult = null, subjects = catalogSubjects,
  shouldStop = () => false,
} = {}) {
  const claimed = await queue.claim(db, limit);
  const resolveSubject = subjectResolver(db, subjects);
  const results = [];
  let cursor = 0;
  let stopped = false;
  const worker = async () => {
    while (!stopped && cursor < claimed.length) {
      if (shouldStop()) { stopped = true; return; }
      const job = claimed[cursor];
      cursor += 1;
      const result = await runOne(db, job, { images, resolveSubject, subjects }); // eslint-disable-line no-await-in-loop
      results.push(result);
      if (onResult && onResult(result) === 'stop') stopped = true;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));

  if (stopped) await queue.release(db, claimed.slice(cursor).map((j) => j.id));
  return {
    claimed: claimed.length,
    done: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  };
}

// The one background run this process may have.
let run = null;

function runStatus() {
  if (!run) return { running: false, last: null };
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt,
    passes: run.passes,
    done: run.done,
    failed: run.failed,
    phase: run.phase,
    prompts_written: run.promptsWritten,
    stopping: run.stopping,
    waiting_until: run.waitingUntil,
    error: run.error,
  };
}

// Finishes the subjects in flight, then stops.
function stopDrain() {
  if (!run || !run.running) return false;
  run.stopping = true;
  return true;
}

async function waitUntil(self, when) {
  const until = Math.min(new Date(when).getTime(), Date.now() + MAX_IDLE_WAIT_MS());
  self.waitingUntil = new Date(when).toISOString();
  while (Date.now() < until && !self.stopping) {
    await new Promise((r) => { setTimeout(r, Math.min(500, until - Date.now())); }); // eslint-disable-line no-await-in-loop
  }
  self.waitingUntil = null;
}

/* eslint-disable no-await-in-loop */
async function writeQueuedPrompts(db, self, write) {
  self.phase = 'prompt';
  while (!self.stopping) {
    const job = await queue.claimPrompt(db);
    if (job) {
      try {
        await write(job);
        await queue.promptWritten(db, job.id);
        self.promptsWritten += 1;
      } catch (err) {
        const row = await queue.fail(db, job.id, err, { refundAttempt: err?.busy === true });
        if (row && row.state === 'failed') self.failed += 1;
      }
    } else {
      const state = await queue.promptQueueState(db);
      if (state.queued === 0) return;
      if (state.ready === 0) {
        if (!state.next) return;
        await waitUntil(self, state.next);
      }
    }
  }
}

async function drain(db, self, opts) {
  const promptDeps = { ...opts.promptDeps };
  const promptSubject = subjectResolver(db, promptDeps.subjects || catalogSubjects);
  const write = (job) => (opts.writePromptForJob || writePromptForJob)(db, job, {
    ...promptDeps, resolveSubject: promptSubject,
  });
  const failing = new Set(); // different subjects that failed since the last success

  while (!self.stopping) {
    await writeQueuedPrompts(db, self, write);
    if (self.stopping) return;

    self.phase = 'image';
    let tripped = null;
    const onResult = (r) => {
      if (r.ok) { self.done += 1; failing.clear(); return null; }
      if (r.terminal) self.failed += 1;
      const cause = failures.classify(r.error);
      if (!cause.retryable) return null; // the subject's own fault, not the service's
      failing.add(r.subject);
      if (failing.size < BREAKER_TRIP()) return null;
      tripped = cause;
      return 'stop';
    };
    const out = await dispatch(db, {
      images: opts.images, limit: opts.limit, concurrency: opts.concurrency, subjects: opts.subjects,
      onResult, shouldStop: () => self.stopping,
    });
    self.passes += 1;

    if (tripped) {
      self.error = `stopped after ${failing.size} different subjects failed in a row. ${tripped.label}: ${tripped.detail} `
        + 'Nothing was lost: they are still queued. Start the batch again afterwards.';
      return;
    }
    if (out.claimed === 0) {
      const next = await queue.nextClaimableAt(db);
      if (!next) return;
      await waitUntil(self, next);
    }
  }
}
/* eslint-enable no-await-in-loop */

// Returns at once; poll runStatus().
function startDrain(db, opts = {}) {
  if (run && run.running) {
    throw Object.assign(new Error('an art batch is already running'), { code: 'ALREADY_RUNNING' });
  }
  const self = {
    running: true, stopping: false, startedAt: new Date().toISOString(), finishedAt: null,
    passes: 0, done: 0, failed: 0, promptsWritten: 0, phase: null, waitingUntil: null, error: null,
  };
  run = self;
  drain(db, self, opts)
    .catch((err) => { self.error = messageOf(err); })
    .finally(() => {
      self.phase = null;
      self.running = false;
      self.finishedAt = new Date().toISOString();
    });
  return runStatus();
}

function __resetRun() {
  if (run) run.stopping = true;
  run = null;
}

module.exports = {
  dispatch, runOne, requestForSubject, subjectResolver, writePromptForJob, requestChangedSinceFailure,
  startDrain, stopDrain, runStatus, __resetRun, DEFAULT_CONCURRENCY,
};
