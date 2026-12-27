const queue = require('./artJobQueue.js');
const remote = require('./remoteImageProvider.js');
const catalogSubjects = require('./catalogSubjects.js');
const { pngHasAlpha, readObjectHead } = require('./bulkImageRegeneration.js');
const { alphaProfile, MIN_TRANSPARENT_PCT } = require('./pngAlpha.js');
const assetStore = require('./assetStore.js');
const aiProviders = require('./aiProviders.js');
const history = require('./artGenerations.js');
const promptNotes = require('./artPromptNotes.js');
const descriptions = require('./artPromptDescriptions.js');
const subjectDescriber = require('./subjectDescriber.js');
const failures = require('./artFailures.js');
const localArt = require('./localArtGenerator.js');
const { FORGE_PROVIDER } = require('./forgeImages.js');
const forgePrompt = require('./forgePrompt.js');
const rap = require('./remoteAudioProvider.js');
const { loadBiomes } = require('./biomes.js');
const {
  buildObjectPrompt, BACKDROP, CUTOUT_BACKDROP, OBJECT_NEGATIVES, ENTITY_FRAMING,
} = require('./objectPrompt.js');

// SOMET-540. The loop that turns queued art jobs into images.
//
// It owns almost no logic of its own, and that is the design. The provider
// call already exists in remoteImageProvider (template substitution, auth,
// safeFetch, size caps, image decode, sheet manifest, storage write) and is
// well covered; re-implementing any of it here would create a second path
// that drifts. This module is the part that was missing: deciding what to work
// on next, running a bounded number at once, and recording the outcome
// durably.
//
// HOW THE TWO JOB CONCEPTS FIT TOGETHER, because there are deliberately two.
// remoteImageProvider's in-memory registry tracks ONE generation so the admin
// UI can poll it; art_jobs tracks the BATCH so it survives a restart. The
// dispatcher creates a registry job per attempt, runs it, reads the verdict,
// and writes that verdict to the durable row. Neither replaces the other.

// A cap, not a target. The remote decides how much parallelism actually helps;
// this only stops us from opening 617 sockets at once.
// ONE AT A TIME, measured rather than cautious. The remote card's effective
// headroom -- free VRAM plus what torch has reserved and can reuse -- sits
// UNDER 7GB in normal operation, which is one SDXL pipeline. Two concurrent
// generations need two pipelines' worth of activations, so a default of 2 was
// asking the driver for memory that is not there; that request is the
// dxgkio_make_resident ENOMEM behind every fault this provider has had.
//
// Raise it only for a provider known to have headroom for it.
const DEFAULT_CONCURRENCY = () => parseInt(process.env.ART_DISPATCH_CONCURRENCY || '1', 10);

// How many DIFFERENT subjects may fail in a row before the drain gives up.
//
// Distinct subjects is the whole point: one subject failing three times is a
// bad subject and the attempt cap already handles it. Three different subjects
// failing in a row is the PROVIDER, and continuing then just converts the rest
// of the queue into failures at whatever rate the failures come back -- which,
// when a provider is faulted and answering in 60ms, is fast. Concurrency does
// not bound that; only stopping does.
const BREAKER_TRIP = () => parseInt(process.env.ART_BREAKER_TRIP || '3', 10);

// --- The resolution precondition ------------------------------------------
//
// THE MOST EXPENSIVE MISTAKE AVAILABLE HERE, measured 2026-09-04 (SOMET-536).
//
// SDXL trains at 1024. Asked for one object at 512 -- half that -- it does not
// draw a smaller object, it REPEATS the object: a 3x4 sprite sheet, an
// inventory panel, or a scene with a floor. Same checkpoint, same prompts,
// same seeds, resolution the only variable: 2 of 8 subjects usable at 512,
// 6 of 8 at 1024. At 512 the cutout could not key most of them either, because
// the model paints a panel instead of the flat backdrop the keying depends on.
//
// This is worth a hard precondition rather than a comment because the failure
// is invisible in aggregate: 617 sprite sheets look like 617 images and the
// job rows all say `done`. Nothing downstream can tell the difference, and the
// error is only discoverable by eye, one subject at a time.
const MIN_OBJECT_PX = () => parseInt(process.env.ART_MIN_OBJECT_PX || '1024', 10);

// What will ACTUALLY be sent for a dimension.
//
// remoteImageProvider only substitutes {{placeholders}}; a template that
// hardcodes `"width": 512` sends 512 no matter what the caller asks for, so
// reading the request is not enough -- the template has to be read.
//
// Returns null when the answer is not knowable: a missing key means the remote
// applies its own default, which we cannot see from here.
function templatePx(provider, key) {
  const t = provider && provider.request_template;
  if (!t || typeof t !== 'object') return null;
  const v = t[key];
  if (typeof v === 'number') return v;
  // A placeholder means WE choose the value, so it is not a refusal case.
  if (typeof v === 'string' && /^\{\{\s*\w+\s*\}\}$/.test(v.trim())) return null;
  if (typeof v === 'string' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

// Refuse only what we can positively see is too small.
//
// The same rule the entity alpha guard already follows -- "a header we cannot
// parse is NOT treated as a failure" -- for the same reason: this exists to
// catch one known, specific misconfiguration, not to reject every provider
// whose template it cannot fully read.
function providerSizeRefusal(provider, minPx = MIN_OBJECT_PX()) {
  const w = templatePx(provider, 'width');
  const h = templatePx(provider, 'height');
  const seen = [w, h].filter((n) => Number.isFinite(n));
  if (seen.length === 0) return null;
  const smallest = Math.min(...seen);
  if (smallest >= minPx) return null;
  return `provider "${provider && provider.name ? provider.name : provider && provider.id}" `
    + `renders at ${w || '?'}x${h || '?'}, below the ${minPx}px minimum for an isolated object. `
    + 'Below SDXL\'s native resolution the model repeats the subject -- it returns a sprite '
    + 'sheet or a panel rather than one object, and the cutout cannot key it. '
    + `Set the provider's request_template width/height to ${minPx}, or use "{{width}}"/"{{height}}" `
    + 'to let the caller choose.';
}

// --- Subjects -------------------------------------------------------------
//
// A job row stores only (kind, key, seed) -- deliberately not the prompt. The
// prompt is composed from code, so fixing a prompt applies to jobs that are
// already queued rather than to the next batch only.
//
// Memoised per dispatch call: `list` is one query for a whole kind, and
// resolving 617 jobs one at a time would be 617 full-catalogue queries.
function subjectResolver(db, subjects = catalogSubjects) {
  const byKind = new Map();
  return async function get(kind, key) {
    if (!byKind.has(kind)) {
      const reg = subjects.registryFor(kind);
      if (!reg) throw new Error(`unknown subject kind: ${kind}`);
      // The PROMISE is cached, not the result: concurrent callers (the requeue
      // check runs one per failed subject at once) would otherwise all miss
      // and each run the full-catalogue query.
      const loading = reg.list(db).then((list) => new Map(list.map((s) => [s.key, s])));
      byKind.set(kind, loading);
      loading.catch(() => byKind.delete(kind));
    }
    return (await byKind.get(kind)).get(key) || null;
  };
}

// The base prompt is a PLAIN SUBJECT and buildObjectPrompt adds the framing --
// the wrapper is shared with the entity path on purpose, so icons and world
// props are not two divergent house styles. See catalogSubjects.js's header
// for why a base that carries its own styling fights this.
//
// `kind: 'object'` is the GENERATION kind (isolated, needs a cutout), which is
// a different axis from the subject kind: an item, a skill and a passive label
// are all objects to draw.
// SOMET-777. ENTITY_FRAMING ("the entire figure from head to feet") is for
// FIGURES -- creatures, playable characters and the person point kinds. Said
// to a prop it drew pebbles as a knight and lily pads as a girl. A subject
// with no row (an older caller) keeps the framing it always had.
const PERSON_POINT_KINDS = new Set(['quest_giver', 'blacksmith']);
function isFigure(row) {
  if (!row) return true;
  return row.is_creature === true || row.is_playable === true || PERSON_POINT_KINDS.has(row.point_kind);
}

async function biomeOf(db, subject) {
  return subject.biome ? (await loadBiomes(db, [subject.biome]))[0] || null : null;
}

async function requestForSubject(db, job, subject, reg, provider) {
  const generationKind = reg.generationKind;
  // A kind that composes its own prompt does so (tiles need their biome's
  // palette and exclusions, which is a database read). Everything else is an
  // isolated object and takes the shared wrapper.
  // SOMET-548. A kind that composes its own prompt (tiles) is left alone:
  // corrections are an OBJECT feature. (A tile's subject description IS used
  // since SOMET-682; only notes stay object-only.)
  // SOMET-558. Notes now take TWO routes, because negation does not survive the
  // positive prompt: CLIP has no reliable "not", so an exclusion written there
  // conditions the very thing it names IN. `splitNotes` decides which is which
  // from the stored kind -- it is not guessed from the text.
  //
  // SOMET-549 still holds for the reshape half: the note's words PLUS its
  // region as a phrase, composed in one place so the prompt cannot disagree
  // with what the UI showed.
  const { corrections, avoid } = reg.composePrompt
    ? { corrections: [], avoid: [] }
    : promptNotes.splitNotes(
      await promptNotes.listActive(db, job.subject_kind, job.subject_key),
    );
  // SOMET-551. A written description replaces the catalogue's templated
  // subject phrase when one exists. With none stored this resolves to
  // subject.basePrompt and the composed prompt is byte-for-byte unchanged --
  // which matters: 87 items already have art generated from the template, and
  // a silent prompt change would alter a regeneration for reasons nobody could
  // see. SOMET-682: tiles take one too -- it replaces the tile's base, and
  // composePrompt still adds the biome's palette and style around it.
  const { phrase, promptModel } = await descriptions.subjectPhrase(
    db, job.subject_kind, job.subject_key, subject.basePrompt,
  );

  if (provider && provider.forge) {
    const seed = Number(job.seed);
    const args = generationKind === 'tile'
      ? forgePrompt.tileArgs({ base: subject.basePrompt, phrase, biome: await biomeOf(db, subject), seed })
      : forgePrompt.objectArgs({
        phrase: forgePrompt.iconPhrase(job.subject_kind, {
          name: catalogSubjects.labelSubject(subject.name), phrase, written: phrase !== subject.basePrompt,
        }),
        kind: forgePrompt.forgeKind(job.subject_kind, subject.row), corrections, avoid, seed,
      });
    return { ...args, purpose: 'art', ref: String(job.id), label: subject.name || subject.key, args, promptModel };
  }

  // SOMET-535. The LOCAL backend gets the plain subject phrase: sprite-gen's
  // build_object_prompt adds its own isolated-object framing and keys a WHITE
  // backdrop, so the remote wrapper (magenta backdrop, "only X and nothing
  // else") would double-frame it and name the wrong backdrop colour. A tile's
  // composed biome prompt is what the interactive local path sends too.
  const isLocal = Boolean(provider && provider.local);
  let prompt;
  if (reg.composePrompt) prompt = await reg.composePrompt(db, subject, phrase);
  else if (isLocal) prompt = phrase;
  else {
    prompt = buildObjectPrompt(phrase, {
      backdrop: backdropFor(provider),
      corrections,
      // SOMET-683. Entity kind only; items, skills and passives are unchanged.
      framing: job.subject_kind === 'entity' && isFigure(subject.row) ? ENTITY_FRAMING : '',
    });
  }

  const req = {
    subject: subject.name || subject.key,
    kind: generationKind,
    prompt,
    // Carried so the history can record WHO wrote the prompt, not only which
    // image model drew it. Stripped before the provider sees the body.
    promptModel,
    seed: Number(job.seed),
    frames: 1,                       // never a sheet
    // Terms for negative_prompt rather than the prompt. Merged into the
    // provider body by remoteImageProvider, which owns the template.
    //
    // The house framing exclusions lead, then the operator's. Objects ONLY:
    // a tile is legitimately full of ground and floor, and steering a terrain
    // texture away from them would ruin every tile in the catalogue.
    negative: generationKind === 'object' ? [...OBJECT_NEGATIVES, ...avoid] : avoid,
  };
  // THE NATIVE-RESOLUTION ASK IS FOR OBJECTS ONLY. A seamless tile is not an
  // isolated subject and does not tile-repeat the way an off-native object
  // does; forcing 1024 on the terrain provider would change working art for
  // no reason. Honoured only by a {{width}} template either way.
  if (generationKind === 'object' && !isLocal) {
    req.width = MIN_OBJECT_PX();
    req.height = MIN_OBJECT_PX();
  }
  return req;
}

// WHICH BACKDROP THE PROMPT SHOULD ASK FOR.
//
// A provider that cuts out server-side ("cutout": true) needs no particular
// colour, and naming magenta actively harms it -- SDXL bleeds the backdrop into
// the subject, which turned an entire canary batch a uniform magenta. A
// provider that does NOT cut out is feeding the chroma-key step downstream,
// which keys magenta by contract, so it keeps it.
//
// Read from the template rather than configured separately: the same field that
// decides whether a cutout happens should decide what the prompt asks for, or
// the two drift and the failure is invisible until someone looks at the art.
function backdropFor(provider) {
  const t = provider && provider.request_template;
  return (t && t.cutout === true) ? CUTOUT_BACKDROP : BACKDROP;
}

// --- One job --------------------------------------------------------------

// Run one claimed job to completion and record the outcome.
//
// `generate`, `buildRequest` and `writeArt` are injected so a test can drive
// this without a provider. The defaults are the real thing; a stub asserts the
// dispatcher's own behaviour rather than re-testing the provider call.
async function runOne(db, job, {
  provider,
  generate = remote.runGeneration,
  buildRequest,
  writeArt,
  resolveSubject,
  subjects = catalogSubjects,
  deps = {},
} = {}) {
  let req;
  let registryId = null;

  // What was ACTUALLY sent, when we can see it. runGeneration publishes the
  // final payload on the registry entry once the template has been merged, so
  // this reports steps, cfg_scale and the sampler rather than only the size the
  // dispatcher asked for. Before that point (or after an eviction) it falls
  // back to our own request, which is honest: a subject that never reached the
  // provider has no sent payload, and recording the intent is the useful fact.
  const sentOrIntended = () => {
    const doc = registryId ? remote.getJob(registryId) : null;
    return (doc && doc.sentBody) || req;
  };

  // When the provider call began, for the fast-fault refund below. Set at the
  // top rather than beside `generate` so a failure BEFORE the call (an unknown
  // subject, a missing registry) is also measured -- those are our own faults
  // and resolve instantly, and charging the subject an attempt for them is the
  // same mistake in a different coat.
  const startedAt = Date.now();

  // SOMET-547. Every failure in this function goes through `fail`, and every
  // success through the tail, so those two points are the whole history.
  const fail = async (message) => {
    await history.record(db, {
      job, provider, req: sentOrIntended(), outcome: 'failed', error: message,
      // From OUR request, not the sent body -- the provider payload has no such
      // field, and reading it from there would silently record null forever.
      promptModel: req && req.promptModel,
    });
    // SOMET-558. A fault the provider returned faster than it could possibly
    // have drawn anything is not an attempt at this subject, so it does not
    // cost one. Gated on the failure being PROVIDER-class as well as fast: a
    // subject whose own cutout keyed it away is a real attempt however quickly
    // it came back, and refunding that would retry a hopeless subject forever.
    const subject = `${job.subject_kind}/${job.subject_key}`;
    // SOMET-680. The box's model gateway refused the call because another
    // model holds the card. Not an attempt at the subject and not a backoff:
    // the drain switches the box and the subject goes straight back. Released
    // rather than refunded, because refunds are capped and a batch can meet
    // this once per prompt phase.
    if (rap.isGatewayRefusal(message)) {
      await queue.release(db, [job.id], { lastError: message });
      return {
        id: job.id, ok: false, error: message, subject, terminal: false,
        gatewayRefusal: true, providerId: job.provider_id,
      };
    }
    // SOMET-684. Another process (llm-server, outside the gateway) holds the
    // card. Not an attempt and not a fault: released, and the drain moves this
    // model's work to the back until the box's named idle time has passed.
    if (remote.isCardHeld(message)) {
      await queue.release(db, [job.id], { lastError: message });
      return {
        id: job.id, ok: false, error: message, subject, terminal: false,
        cardHeld: true, model: job.box_model ?? null, waitMs: remote.cardHeldWaitMs(message),
      };
    }
    const elapsed = Date.now() - startedAt;
    const refundAttempt = elapsed < queue.FAST_FAULT_MS()
      && failures.classify(message).retryable;
    const row = await queue.fail(db, job.id, new Error(message), { refundAttempt });
    return {
      id: job.id, ok: false, error: message,
      subject,
      // SOMET-538. Whether this failure ENDED the job. A retryable one puts it
      // back in `queued`, where the console still counts it as owed; counting
      // it as failed too made the progress card double count it.
      terminal: Boolean(row && row.state === 'failed'),
    };
  };
  // Only an OBJECT gets the cutout guards. A tile is legitimately opaque, and
  // checking it as an object would refuse every tile in the catalogue.
  // Defaults to 'object' for an injected buildRequest, which is what every
  // caller that supplies one is generating.
  let generationKind = 'object';
  if (buildRequest) {
    req = await buildRequest(job);
  } else {
    const subject = await resolveSubject(job.subject_kind, job.subject_key);
    // A queued subject that no longer exists is a failure with a reason, not a
    // crash: labels move when the passive tree is reseeded, and a catalogue
    // row can be renamed between enqueue and dispatch.
    if (!subject) {
      return fail(`subject ${job.subject_kind}/${job.subject_key} is no longer in the catalogue`);
    }
    const reg = subjects.registryFor(job.subject_kind);
    if (!reg) return fail(`unknown subject kind: ${job.subject_kind}`);
    req = await requestForSubject(db, job, subject, reg, provider);
    generationKind = reg.generationKind;
  }

  // A connector job with no provider to send it to (a local-only drain that
  // met a connector row) fails with the reason instead of crashing inside the
  // provider call.
  if (!provider && !buildRequest) {
    return fail(`no AI provider for this connector job -- start the batch with a provider`);
  }

  registryId = remote.createJob();
  try {
    await generate(registryId, provider, req, deps);
  } catch (err) {
    // runGeneration reports failure through the registry rather than throwing,
    // so reaching here means something unexpected escaped it. Recorded as a
    // normal failure: an exception must not take the loop down and leave the
    // row stuck in `running` until requeueStale notices.
    return fail(String(err && err.message ? err.message : err));
  }
  const doc = remote.getJob(registryId);
  // A missing doc means the registry evicted it mid-run (it is TTL- and
  // size-bounded). Treated as a failure rather than a success: we cannot see
  // that an image was stored, and marking done on no evidence is exactly the
  // "green over nothing" shape this repo keeps finding.
  if (!doc) return fail('generation result was evicted before it could be read');
  if (doc.status !== 'done') {
    return fail(doc.error || 'generation failed with no reason given');
  }

  const imageKey = doc.result && doc.result.image_key;
  // Done with nothing to point at is not done. Without this the queue would
  // report a perfect batch while every subject still rendered as a blank slot.
  if (!imageKey) return fail('generation finished without an image_key');

  const write = writeArt || defaultWriteArt;
  try {
    await write(db, job, imageKey, { provider, deps, generationKind, subjects });
  } catch (err) {
    return fail(`image ${imageKey} was generated but could not be recorded: `
      + `${err && err.message ? err.message : err}`);
  }

  await history.record(db, {
    job, provider, req: sentOrIntended(), outcome: 'done', imageKey,
    promptModel: req && req.promptModel,
  });
  await queue.complete(db, job.id);
  return {
    id: job.id, ok: true, imageKey, result: doc.result,
    subject: `${job.subject_kind}/${job.subject_key}`,
  };
}

// Write a fresh model-authored subject phrase before image generation. Forced
// batches use boxOnly: no CPU fallback, but any active text provider (the GPU
// box, Ollama or an OpenAI-compatible one) may write it.
async function writePromptForJob(db, job, {
  subjects = catalogSubjects,
  describer = subjectDescriber,
  descriptionStore = descriptions,
  resolveSubject = null,
} = {}) {
  const reg = subjects.registryFor(job.subject_kind);
  if (!reg) throw new Error(`unknown subject kind: ${job.subject_kind}`);
  if (!subjects.takesDescription(job.subject_kind)) {
    throw new Error(`${job.subject_kind} builds its own prompt and cannot regenerate one`);
  }
  const getSubject = resolveSubject || subjectResolver(db, subjects);
  const subject = await getSubject(job.subject_kind, job.subject_key);
  if (!subject) {
    throw new Error(`subject ${job.subject_kind}/${job.subject_key} is no longer in the catalogue`);
  }
  const written = await describer.describeSubject(db, subject, {
    length: 'medium', boxOnly: true,
  });
  await descriptionStore.replace(db, job.subject_kind, job.subject_key, {
    text: written.text, length: 'medium', model: written.model,
    sourcePrompt: subject.basePrompt,
  });
  return written;
}

// Point the subject at its new image, through SOMET-535's registry -- items
// write item_types.icon, skills and passive labels write catalog_art.
//
// THE ALPHA GUARD, same rule and same reasoning as bulkImageRegeneration's:
// every subject here is an isolated object, Stable Diffusion has no alpha
// channel, and an opaque square renders as a grey block in an icon slot. Only
// a PNG that positively says "no alpha" is refused; a header we cannot read is
// allowed through, because this catches one known failure rather than
// everything unfamiliar.
async function defaultWriteArt(db, job, imageKey, {
  provider, deps = {}, generationKind = 'object', subjects = catalogSubjects,
} = {}) {
  // BOTH CUTOUT GUARDS ARE OBJECT-ONLY. A seamless ground texture is supposed
  // to be a fully opaque square -- running either check over a tile would
  // reject the entire terrain catalogue, and it would look like the provider
  // had broken rather than like the guard being pointed at the wrong thing.
  if (generationKind === 'object') {
    const head = await readObjectHead(imageKey, deps.store).catch(() => null);
    if (pngHasAlpha(head) === false) {
      throw new Error('the provider returned an image with no transparency; an icon '
        + 'must be a cutout or it renders as an opaque square');
    }

    // AN ALPHA CHANNEL IS NOT A CUTOUT. Found by looking at a live batch: a
    // passive label came back as a scene with the magenta backdrop never keyed
    // -- 90% opaque, alpha channel present, colour type 6. It passed the header
    // check above, passed the provider's own 422 (which fires near 1%), and was
    // recorded as a success. In an icon slot it is a magenta square.
    //
    // Not for forge-assets: its cutouts are stored cropped, and were measured before that.
    //
    // Skipped entirely when the object cannot be read or decoded: same rule as
    // everything else here, refuse only what we can positively see is wrong.
    const bytes = provider?.forge ? null : await readWholeObject(imageKey, deps.store).catch(() => null);
    const profile = bytes && alphaProfile(bytes);
    if (profile && profile.transparentPct < MIN_TRANSPARENT_PCT()) {
      throw new Error(`the provider returned an image that is only `
        // Floored to one decimal, never rounded: toFixed(0) turned 24.6 into
        // "25% (floor 25%)", which reads as the guard refusing a value that
        // met it (SOMET-601). Flooring keeps the shown value below the floor.
        + `${(Math.floor(profile.transparentPct * 10) / 10).toFixed(1)}% transparent (floor `
        + `${MIN_TRANSPARENT_PCT()}%); the backdrop was not keyed out, so this `
        + 'would render as a coloured square rather than an icon');
    }
  }

  const reg = subjects.registryFor(job.subject_kind);
  if (!reg) throw new Error(`unknown subject kind: ${job.subject_kind}`);
  await reg.write(db, job.subject_key, imageKey, provider ? provider.id : null);
}

// The whole object, because the alpha profile needs every scanline: PNG
// filtering is sequential, so there is no reading part of one. ~150-300KB an
// image at 1024, which is a fair price for the only check that can tell a
// cutout from a coloured square.
async function readWholeObject(key, store = assetStore) {
  const stream = await store.getObjectStream(key);
  const chunks = [];
  return new Promise((resolve, reject) => {
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

// The pre-claim precondition, aware of WHAT IS QUEUED.
//
// The 1024 minimum is an OBJECT rule. Refusing a 512 provider outright would
// block a perfectly correct tile batch -- the terrain provider renders seamless
// textures at 512 and should. So the queue is asked which kinds are actually
// waiting, and the rule applies only if an object kind is among them.
//
// Still checked BEFORE claiming, which is the point: a misconfiguration costs
// nothing and leaves the queue untouched, rather than burning an attempt on
// every one of hundreds of rows.
async function objectSizeRefusal(db, provider, subjects = catalogSubjects, loadProvider) {
  // Which (kind, provider) pairs are actually waiting. A job carries its type's
  // pin, so the provider a subject will use is not necessarily the one this
  // batch was started with.
  const { rows } = await db.query(
    // Only connector rows: the 1024 rule is about SDXL on a remote provider. Counting them would refuse -- or
    // offer to delete -- local work against a provider it never touches.
    `SELECT subject_kind, provider_id, count(*)::int AS n
       FROM art_jobs WHERE state = 'queued' AND backend = 'connector'
      GROUP BY subject_kind, provider_id ORDER BY subject_kind, provider_id`);
  // EVERY blocking group, not the first. The console offers to drop exactly
  // these rows so the rest of the queue can run, and a refusal that named one
  // group at a time would have the admin drop, retry and be refused again.
  const blocked = [];
  // refusal text -> the kinds it blocks, so the message names EVERY blocked
  // kind (SOMET-593: it named only the first row's kind, though skill was
  // blocked alongside item).
  const kindsByRefusal = new Map();
  for (const r of rows) {
    const reg = subjects.registryFor(r.subject_kind);
    if (!reg || reg.generationKind !== 'object') continue;   // tiles are exempt
    const p = await resolveJobProvider(db, r.provider_id, provider, loadProvider);
    const refusal = providerSizeRefusal(p);
    if (!refusal) continue;
    const kinds = kindsByRefusal.get(refusal) || [];
    if (!kinds.includes(r.subject_kind)) kinds.push(r.subject_kind);
    kindsByRefusal.set(refusal, kinds);
    blocked.push({
      kind: r.subject_kind,
      // The row's own value, NULL included: that is what a scoped clear has to
      // match. An unpinned row resolves to the batch provider, named here.
      provider_id: r.provider_id,
      provider_name: p && p.name ? p.name : null,
      width: templatePx(p, 'width'),
      height: templatePx(p, 'height'),
      count: r.n,
    });
  }
  if (kindsByRefusal.size === 0) return null;
  const message = [...kindsByRefusal]
    .map(([refusal, kinds]) => `${refusal} (queued ${kinds.join(' and ')} jobs use it)`)
    .join(' ');
  const err = new Error(message);
  err.code = 'PROVIDER_TOO_SMALL';
  err.blocked = blocked;
  return err;
}

// The provider a job will actually be sent to: its own pin when it has one,
// otherwise the batch's. Loaded WITH ITS SECRET, because a pinned provider is
// only useful if we can authenticate to it.
//
// Memoised on the db handle for the life of a dispatch call -- a 617-row batch
// of pinned types would otherwise re-read the same handful of rows constantly.
const providerCache = new WeakMap();
async function resolveJobProvider(db, providerId, batchProvider, loadProvider) {
  if (!Number.isInteger(providerId)) return batchProvider;
  if (batchProvider && batchProvider.id === providerId) return batchProvider;
  const load = loadProvider || aiProviders.loadImageProviderWithSecret;
  let cache = providerCache.get(db);
  if (!cache) { cache = new Map(); providerCache.set(db, cache); }
  if (!cache.has(providerId)) cache.set(providerId, await load(db, providerId));
  // A pin whose provider was deleted (ON DELETE SET NULL cannot help once the
  // row is gone), or that names the audio profile, degrades to the batch's rather than failing the job -- the
  // same choice resolveGenerationTarget makes for a dangling pin.
  return cache.get(providerId) || batchProvider;
}

// SOMET-544. Would a plain retry of this failed job send anything different?
//
// A content failure is refused a plain requeue because the seed is derived
// from the subject, so the same request comes back as the same image. That
// holds only while the REQUEST is unchanged -- and most of what goes into it is
// code and provider config, not per-subject rows: the backdrop moved white ->
// grey in SOMET-545 without touching a single subject, and every cutout that
// failed on white was still refused a retry that would now succeed.
//
// So the question is answered by rebuilding the body this subject would be
// sent now and comparing it with the one recorded when it failed
// (art_generations, SOMET-547). Built through requestForSubject and
// remote.buildBody -- the same two steps a real run takes -- so the comparison
// cannot drift from what would actually be sent.
//
// Compared against the provider that drew the failure: whichever provider a
// later drain picks is unknown here, and "the same provider would now get a
// different request" is the claim that justifies spending a generation.
//
// Every "cannot tell" answers false -- no recorded attempt, a deleted provider,
// a subject gone from the catalogue -- which keeps the 409 the caller already
// had. The cost of a wrong true is a wasted generation; of a wrong false, only
// that the operator uses reseed, as before.
function stableJson(obj) {
  return JSON.stringify(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

async function requestChangedSinceFailure(db, job, {
  subjects = catalogSubjects,
  loadProvider = aiProviders.loadImageProviderWithSecret,
  resolveSubject = null,
  concept = null,
} = {}) {
  const { rows } = await db.query(
    `SELECT composed_prompt, provider_id, params FROM art_generations
      WHERE art_job_id = $1 AND outcome = 'failed'
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [job.id],
  );
  const last = rows[0];
  const isForge = job.backend === 'forge';
  if (!last || last.composed_prompt == null || (!isForge && !Number.isInteger(last.provider_id))) return false;
  const reg = subjects.registryFor(job.subject_kind);
  if (!reg) return false;
  const getSubject = resolveSubject || subjectResolver(db, subjects);
  const subject = await getSubject(job.subject_kind, job.subject_key);
  if (!subject) return false;
  const same = (body) => stableJson({ prompt: body.prompt || null, ...history.paramsFrom(body) })
    === stableJson({ prompt: last.composed_prompt, ...history.paramsFrom(last.params || {}) });
  if (isForge) {
    // Without recorded params nothing was sent, so there is nothing to compare.
    if (!last.params?.concept) return false;
    return !same({ ...(await requestForSubject(db, job, subject, reg, FORGE_PROVIDER)).args, concept });
  }
  const provider = await loadProvider(db, last.provider_id);
  // A local provider has no template and its failures record no sent body.
  if (!provider || provider.local) return false;

  const body = remote.buildBody(provider, await requestForSubject(db, job, subject, reg, provider));
  // Both sides through paramsFrom's whitelist, and the prompt normalised the
  // way record() stores it, so only a real difference can register.
  return !same(body);
}

// The longest a drain will sit waiting for a backoff to expire before looking
// again. Not a cap on the backoff itself -- the loop re-checks and waits again
// -- only on how long it goes without noticing a stop request or new work.
const MAX_IDLE_WAIT_MS = () => parseInt(process.env.ART_DRAIN_MAX_WAIT_MS || '60000', 10);
// First wait after the box answers a model switch with busy (409/503); doubles
// up to MAX_IDLE_WAIT_MS. Same default as the audio drain's.
// Shared with the Sprite tab's prompt phase.
const { SWITCH_WAIT_MS } = require('./promptPhase.js');
// SOMET-684. Held-card answers tolerated (each followed by the idle time the
// box names, ~2 min) before the drain stops as busy. Reset by any drawn image.
// Shared with the Sprite tab's prompt phase: one held-wait rule.
const MAX_HELD_WAITS = require('./promptPhase.js').maxHeldWaits;

// Sleep that a stop request cuts short. Polled rather than timer-cancelled
// because stopDrain only flips a flag -- it has no handle to clear, and a
// batch that ignores Stop for a full backoff would read as a hung button.
async function sleepUnlessStopping(ms, self, stepMs = 500) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (self.stopping) return;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => { setTimeout(r, Math.min(stepMs, until - Date.now())); });
  }
}

// --- The batch ------------------------------------------------------------

// Claim and run up to `limit` jobs, at most `concurrency` at a time.
//
// Returns what it did, so a caller (an admin endpoint, a CLI, a test) can
// report honestly rather than guessing. Nothing here loops forever: a batch is
// driven by calling this repeatedly, which keeps the scheduling decision --
// how often, for how long, whether to stop -- with the caller instead of
// burying it in a daemon.
async function dispatch(db, {
  provider,
  limit = 10,
  concurrency = DEFAULT_CONCURRENCY(),
  onResult = null,
  generate,
  // SOMET-535. What draws a backend='local' job; injected by tests.
  // forgeImages draws backend='forge' jobs.
  localGenerate = localArt.runGeneration,
  forgeImages = null,
  buildRequest,
  writeArt,
  subjects = catalogSubjects,
  loadProvider,
  deps = {},
  skipBlocked = false,
  onBlocked = null,
  shouldStop = null,
  // SOMET-684. The model the box has loaded (claimed first) and the models
  // whose card is held (left queued). See artJobQueue.claim.
  preferModel = null,
  skipModels = [],
} = {}) {
  // Checked BEFORE claiming, so a misconfigured provider costs nothing and
  // leaves the queue untouched rather than burning an attempt on every row.
  // Skipped when the caller builds its own requests -- it is then not this
  // module's business what gets sent.
  //
  // `skipBlocked` (SOMET-594) is the running drain's mode: a 512 group queued
  // MID-BATCH used to stop the whole drain, taking every good 1024 subject
  // down with it. The drain now leaves the blocked groups queued and draws the
  // rest; the refusal still stands for them, reported as `blocked`.
  let blocked = [];
  if (!buildRequest) {
    const err = await objectSizeRefusal(db, provider, subjects, loadProvider);
    if (err && !skipBlocked) throw err;
    if (err) blocked = err.blocked;
  }
  // Reported BEFORE the pass runs: a pass is `limit` generations long, and a
  // status that only learned of a blocked group at its end would hide the
  // group -- and the action to remove it -- for minutes.
  if (onBlocked) onBlocked(blocked);
  const exclude = blocked.map((b) => ({ kind: b.kind, provider_id: b.provider_id }));

  const claimed = await queue.claim(db, limit, {
    exclude, batchProviderId: provider && Number.isInteger(provider.id) ? provider.id : null,
    preferModel, skipModels,
  });
  if (claimed.length === 0) return { claimed: 0, done: 0, failed: 0, results: [], blocked };

  const resolveSubject = subjectResolver(db, subjects);
  const results = [];
  let cursor = 0;
  // SOMET-558. `onResult` may stop the pass. Without it the breaker could only
  // be consulted AFTER a whole pass returned, so its threshold was unreachable:
  // a wedged provider answering in 200ms resolved all ten claimed jobs in under
  // two seconds, and BREAKER_TRIP=3 tripped at ten every time. The guard was
  // real, configured, and disarmed by the granularity of the thing it guarded.
  let aborted = false;
  // Stop finishes the subject in flight and releases the rest. Without this
  // the drain read its stop flag only between passes, so Stop still drew every
  // remaining claimed subject -- up to nine at limit 10 -- one after another.
  let stopped = false;
  // A fixed pool of workers pulling from a shared cursor, rather than slicing
  // the list into equal chunks: subjects do not take equal time, and chunking
  // would leave one worker finishing long after the others idled.
  const workers = Array.from({ length: Math.max(1, concurrency) }, async () => {
    for (;;) {
      if (aborted || stopped) return;
      if (shouldStop && shouldStop()) { stopped = true; return; }
      const i = cursor;
      cursor += 1;
      if (i >= claimed.length) return;
      const job = claimed[i];
      // SOMET-535. art_jobs.backend decides WHO draws it. A 'local' job goes
      // to sprite-gen and is never resolved to the batch's remote provider --
      // that fallback is how "Local" jobs used to be drawn remotely.
      const isLocal = job.backend === 'local';
      const isForge = job.backend === 'forge';
      // The job's own provider, not the batch's, when its type is pinned.
      let jobProvider = provider;
      if (isLocal) jobProvider = localArt.LOCAL_PROVIDER;
      else if (isForge) jobProvider = FORGE_PROVIDER;
      else if (!buildRequest) {
        jobProvider = await resolveJobProvider(db, job.provider_id, provider, loadProvider);
      }
      const result = await runOne(db, job, {
        provider: jobProvider,
        generate: isForge ? forgeImages.runGeneration : (isLocal ? localGenerate : generate),
        buildRequest,
        writeArt,
        resolveSubject,
        subjects,
        deps,
      });
      results.push(result);
      // Checked the instant a result lands, so the pass stops on the third
      // consecutive provider failure rather than on the tenth.
      if (onResult && onResult(result) === 'stop') { aborted = true; return; }
    }
  });
  await Promise.all(workers);

  // An aborted pass must not leave its untouched remainder claimed. claim()
  // stamped every one of them, so without this the breaker would strand
  // `limit - processed` jobs in `running` for an hour -- trading the failure
  // this fix prevents for a different one.
  if (aborted || stopped) {
    const resolved = new Set(results.map((r) => r.id));
    await queue.release(db, claimed.filter((j) => !resolved.has(j.id)).map((j) => j.id));
  }

  return {
    claimed: claimed.length,
    done: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
    blocked,
    // One model per claim, so this is the model the whole pass needed.
    model: claimed[0].box_model ?? null,
  };
}

module.exports = {
  dispatch,
  runOne,
  DEFAULT_CONCURRENCY,
  MIN_OBJECT_PX,
  providerSizeRefusal,
  objectSizeRefusal,
  requestForSubject,
  subjectResolver,
  backdropFor,
  resolveJobProvider,
  writePromptForJob,
  requestChangedSinceFailure,
};

// --- The drain ------------------------------------------------------------
//
// `dispatch` deliberately does one bounded pass, so the scheduling decision
// stays with the caller. But the caller here is an HTTP request, and a batch
// is hours long at ~20s an image -- so ONE caller expresses that decision once,
// and this keeps pulling until the queue is empty or someone stops it.
//
// Not a queue of its own and not a counter: progress is read from the catalog
// (does this subject have art?) and from art_jobs, both of which are the truth.
// This object only answers "is something running right now, and why did it
// stop", which nothing else can tell you.
let run = null;

function runStatus() {
  if (!run) return { running: false, last: null };
  return {
    running: run.running,
    started_at: run.startedAt,
    finished_at: run.finishedAt || null,
    passes: run.passes,
    done: run.done,
    failed: run.failed,
    phase: run.phase || null,
    prompts_written: run.promptsWritten || 0,
    stopping: run.stopping,
    // null unless the drain is currently sitting out a retry backoff.
    waiting_until: run.waitingUntil || null,
    error: run.error || null,
    // SOMET-594. Queued groups this drain is leaving alone because they would
    // render below the object minimum -- the same shape /dispatch's 400 uses,
    // so the console offers the same Remove action for them.
    blocked: run.blocked || [],
  };
}

function stopDrain() {
  if (!run || !run.running) return false;
  run.stopping = true;
  return true;
}

// Starts a background drain. Returns immediately; poll runStatus().
//
// Refuses to start a second one, because two drains against one queue is not a
// speed-up -- SKIP LOCKED already makes them safe, but they would compete for
// the same remote and make the concurrency cap a lie.
function startDrain(db, opts = {}) {
  if (run && run.running) {
    const err = new Error('an art batch is already running');
    err.code = 'ALREADY_RUNNING';
    throw err;
  }
  // The resolution precondition is NOT checked here against the batch
  // provider alone: every queued job carries its own provider pin, so a 512
  // batch provider is correct for a tile batch and irrelevant to a pinned
  // entity batch. The /dispatch route awaits the queue-aware
  // objectSizeRefusal before calling this, and dispatch() re-checks each pass
  // -- skipping, not stopping on, a group that turns up blocked mid-batch.
  run = {
    running: true, stopping: false, startedAt: new Date().toISOString(),
    finishedAt: null, passes: 0, done: 0, failed: 0, error: null,
    waitingUntil: null, blocked: [], phase: null, promptsWritten: 0,
  };
  // Distinct subjects that have failed on the PROVIDER since the last success.
  // A Set, not a counter: the same subject failing repeatedly says nothing
  // about the provider, and the attempt cap already ends that.
  const brokenSubjects = new Set();
  // SOMET-680. The model a gateway refusal named in the current pass, and the
  // model the drain last switched the box to because of one without seeing a
  // success since. A second refusal for that same model stops the drain as
  // "busy": the switch did not take, and switching again would spin.
  let refusal = null;
  let refusalSwitch = null;
  // SOMET-684. Work ordered around the box's models. `boxModel` is the model
  // the last successful pass drew with -- loaded, so claimed first. `held`
  // maps a model whose card was found held to when to try it again; its jobs
  // stay queued behind everything else meanwhile. `heldHits` counts the
  // held-card answers since the last drawn image, and bounds them.
  let boxModel = null;
  const held = new Map();
  const heldModels = () => [...held].filter(([, until]) => until > Date.now()).map(([m]) => m);
  let heldHit = null;
  let heldHits = 0;
  const switchModel = opts.switchModel || rap.switchModel;
  const self = run;
  // Makes `model` the box's active model through its gateway. Normal mode
  // only -- never force, which would cut off whatever else the box is doing.
  // A busy answer (409/503) is waited out with a doubling backoff that Stop
  // cuts short; any other answer goes ahead, and the next generation reports
  // whatever is actually wrong. False only when the drain was stopped.
  async function switchBoxTo(provider, model) {
    if (!provider) return true;
    let delay = SWITCH_WAIT_MS();
    for (;;) {
      if (self.stopping) return false;
      let r;
      try {
        // eslint-disable-next-line no-await-in-loop
        r = await switchModel(provider, model);
      } catch (err) {
        r = { ok: false, error: err && err.message ? err.message : String(err) };
      }
      const busy = !r.ok && r.retryable && (r.status === 409 || r.status === 503);
      if (!busy) {
        if (!r.ok) console.warn(`art drain: switching the box to ${model} failed, going ahead: ${r.error}`);
        self.waitingUntil = null;
        return true;
      }
      self.waitingUntil = new Date(Date.now() + delay).toISOString();
      // eslint-disable-next-line no-await-in-loop
      await sleepUnlessStopping(delay, self);
      delay = Math.min(delay * 2, MAX_IDLE_WAIT_MS());
    }
  }
  const promptSubjects = (opts.promptDeps && opts.promptDeps.subjects) || catalogSubjects;
  const promptResolveSubject = subjectResolver(db, promptSubjects);

  (async () => {
    try {
      for (;;) {
        if (self.stopping) break;
        // Prompt phase first across the whole queue, avoiding a text/image
        // model swap for every individual subject.
        self.phase = 'prompt';
        for (;;) {
          if (self.stopping) break;
          const promptJob = await queue.claimPrompt(db);
          if (promptJob) {
            try {
              await (opts.writePromptForJob || writePromptForJob)(db, promptJob, {
                ...opts.promptDeps, resolveSubject: promptResolveSubject,
              });
              await queue.promptWritten(db, promptJob.id);
              self.promptsWritten += 1;
              // The text model just took the card ON PURPOSE, so the next
              // gateway refusal is a fresh one that deserves its own switch,
              // not proof that the last switch failed (SOMET-680).
              refusalSwitch = null;
            } catch (err) {
              const row = await queue.fail(db, promptJob.id, err, { refundAttempt: err && err.busy === true });
              // Only a job this failure ENDED is failed; one back in `queued`
              // is still owed and the console counts it there (SOMET-538).
              if (row && row.state === 'failed') self.failed += 1;
            }
            continue;
          }
          const promptState = await queue.promptQueueState(db);
          if (promptState.queued === 0) break;
          if (promptState.ready > 0) continue;
          if (!promptState.next) break;
          const waitMs = Math.min(
            Math.max(new Date(promptState.next).getTime() - Date.now(), 0),
            MAX_IDLE_WAIT_MS(),
          );
          self.waitingUntil = new Date(promptState.next).toISOString();
          await sleepUnlessStopping(waitMs, self);
          self.waitingUntil = null;
        }
        if (self.stopping) break;
        self.phase = 'image';
        // The breaker now runs as each result lands (SOMET-558), so a wedged
        // provider stops the pass at BREAKER_TRIP instead of after all `limit`
        // claimed jobs have been converted into failures.
        let tripped = false;
        // What the LAST counted failure was, so the stop message can name it.
        // SOMET-601: a revoked token tripped this as "looks down", and the
        // operator went looking for a dead GPU box that was answering fine.
        let lastCause = null;
        const onResult = (r) => {
          // Counted HERE, per job, not from dispatch()'s return value. The
          // pass returns only after all `limit` claimed jobs, so a per-pass
          // tally sat at 0 while ten subjects landed in the catalogue and the
          // console's progress card read "0 of 41" beside a header showing 9
          // new images (SOMET-538 re-validation, observed live).
          // And failed counts only TERMINAL failures. A retryable one returns
          // the job to `queued`, which batchProgress already counts as
          // remaining -- counting it here as well read "2 of 4 · 50%" with
          // nothing drawn and ended "2 drawn, 2 failed" when nothing failed.
          if (r.ok) self.done += 1; else if (r.terminal) self.failed += 1;
          if (r.ok) { brokenSubjects.clear(); refusalSwitch = null; heldHits = 0; return null; }
          // Ends the pass at once: every subject behind it would be refused
          // the same way, and the switch has to happen before the next claim.
          if (r.gatewayRefusal) {
            if (!refusal) refusal = { model: rap.requestedModel(r.error), error: r.error, providerId: r.providerId };
            return 'stop';
          }
          // Ends the pass too: the rest of it needs the same held model.
          if (r.cardHeld) {
            if (!heldHit) heldHit = r;
            return 'stop';
          }
          // Only PROVIDER-class failures count. A subject whose cutout keyed
          // away its own image says nothing about the provider's health, and
          // tripping on it would stop a perfectly good batch -- exactly the
          // mistake an external watchdog made here before the distinction
          // existed.
          const cause = failures.classify(r.error);
          if (!cause.retryable) return null;
          lastCause = cause;
          brokenSubjects.add(r.subject);
          if (brokenSubjects.size < BREAKER_TRIP()) return null;
          tripped = true;
          return 'stop';
        };
        const out = await dispatch(db, {
          ...opts, onResult, skipBlocked: true, onBlocked: (b) => { self.blocked = b; },
          shouldStop: () => self.stopping,
          preferModel: boxModel, skipModels: heldModels(),
        });
        self.passes += 1;
        // '' is a local pass: sprite-gen drew it, the box still has its model.
        if (out.done > 0 && out.model) boxModel = out.model;

        if (refusal) {
          const { model, error, providerId } = refusal;
          refusal = null;
          if (!model || refusalSwitch === model) {
            self.error = `stopped: the GPU box is busy with another model -- it refused ${model || 'the image model'} `
              + `again after the batch switched to it (${error}). Nothing was lost: the subjects are still `
              + 'queued. Start the batch again once the box is free.';
            break;
          }
          refusalSwitch = model;
          const target = await resolveJobProvider(db, providerId, opts.provider, opts.loadProvider);
          if (!(await switchBoxTo(target, model))) break;
          boxModel = model;
          continue;
        }

        // THE CIRCUIT BREAKER fired inside the pass; this only reports it.
        if (tripped) {
          self.error = lastCause && lastCause.kind === failures.KINDS.AUTH
            ? `stopped after ${brokenSubjects.size} different subjects in a row were refused `
              + `as unauthorised -- the provider rejected its token. ${lastCause.detail} `
              + 'Then start the batch again. Nothing was lost: they are still queued.'
            : `stopped after ${brokenSubjects.size} different subjects failed on the `
              + 'provider in a row -- it looks down rather than the subjects being bad. '
              + 'Nothing was lost: they are queued and will retry.';
          break;
        }
        // SOMET-684. The held model goes to the back of the queue: the loop
        // returns to the prompt phase (work for the text model that holds the
        // card) and then to every other model's images, before waiting. Every
        // bounce counts, however it came about, so a box that never lets go
        // stops the batch as busy rather than cycling claim-bounce-wait.
        if (heldHit) {
          heldHits += 1;
          if (heldHits > MAX_HELD_WAITS()) {
            self.error = `stopped: the GPU box's card is still held by another process after ${MAX_HELD_WAITS()} `
              + `waits (${heldHit.error}). It is busy, not down. Nothing was lost: the subjects are still `
              + 'queued. Start the batch again once the box is free.';
            break;
          }
          held.set(heldHit.model ?? '', Date.now() + heldHit.waitMs);
          heldHit = null;
          continue;
        }

        // Nothing else fits: wait for the earliest held card -- or for a job
        // in backoff, if one becomes ready sooner.
        if (out.claimed === 0 && heldModels().length > 0) {
          const next = await queue.nextClaimableAt(db, {
            exclude: self.blocked.map((b) => ({ kind: b.kind, provider_id: b.provider_id })),
          });
          const until = Math.min(
            ...heldModels().map((m) => held.get(m)),
            next ? new Date(next).getTime() : Infinity,
          );
          self.waitingUntil = new Date(until).toISOString();
          await sleepUnlessStopping(Math.max(until - Date.now(), 0), self);
          self.waitingUntil = null;
          if (self.stopping) break;
          continue;
        }
        // SOMET-543. Nothing claimed no longer means the queue is empty: it
        // also happens when every remaining job is serving its retry backoff.
        // Treating the second as the first would END A BATCH with 90 subjects
        // still to draw -- which is exactly what a naive backoff does to this
        // loop, and the reason nextClaimableAt exists.
        //
        // Waiting here does NOT make this a daemon. It waits only for work
        // ALREADY IN the queue to become eligible again; a queue that is
        // genuinely empty still ends the batch, so enqueueing more remains an
        // explicit act that starts another drain.
        if (out.claimed === 0) {
          const next = await queue.nextClaimableAt(db, {
            exclude: self.blocked.map((b) => ({ kind: b.kind, provider_id: b.provider_id })),
          });
          if (!next) break;
          const waitMs = Math.min(
            Math.max(new Date(next).getTime() - Date.now(), 0),
            MAX_IDLE_WAIT_MS(),
          );
          // Surfaced so a caller polling the status can say "retrying at ..."
          // rather than showing a batch that looks hung.
          self.waitingUntil = new Date(next).toISOString();
          await sleepUnlessStopping(waitMs, self);
          self.waitingUntil = null;
          if (self.stopping) break;
          continue;
        }
      }
    } catch (err) {
      self.error = err && err.message ? err.message : String(err);
    } finally {
      self.phase = null;
      self.running = false;
      self.finishedAt = new Date().toISOString();
    }
  })();

  return runStatus();
}

// A scoped clear removed these groups: stop reporting them as blocked. Without
// this a finished drain's status keeps offering to remove rows already gone,
// and a running one does until its next pass re-checks.
function forgetBlocked(groups) {
  if (!run || !Array.isArray(run.blocked) || !Array.isArray(groups)) return;
  const gone = new Set(groups.map((g) => `${g.kind}|${g.provider_id ?? ''}`));
  run.blocked = run.blocked.filter((b) => !gone.has(`${b.kind}|${b.provider_id ?? ''}`));
}

// run.blocked is a snapshot from the drain's last pass, and the console builds
// its "Remove N blocked job(s)" offer from it. Rows can leave the queue without
// a scoped clear -- the unscoped "Clear N pending", or by hand -- and a finished
// drain never re-checks, so the offer outlived its rows and its button cleared
// 0 of them. `queued` is the CURRENT queue as [{ kind, provider_id, count }]:
// keep only the blocked groups still in it, at their current counts.
function retainBlocked(queued) {
  if (!run || !Array.isArray(run.blocked) || !Array.isArray(queued)) return;
  const now = new Map(queued.map((g) => [`${g.kind}|${g.provider_id ?? ''}`, Number(g.count)]));
  run.blocked = run.blocked
    .filter((b) => now.get(`${b.kind}|${b.provider_id ?? ''}`) > 0)
    .map((b) => ({ ...b, count: now.get(`${b.kind}|${b.provider_id ?? ''}`) }));
}

// Tests only: forget the run so one case cannot leave another looking busy.
//
// It STOPS the run it forgets. Nulling `run` alone left the drain's loop going
// untracked: stopDrain() reads `run`, so once it was null nothing could stop
// that loop, and it kept claiming whatever the NEXT test queued (SOMET-538:
// art_jobs_api_db's freshPool after-hook resets before the test's own
// stopDrain runs -- t.after is FIFO -- and 'clear also takes claimed rows'
// then saw a third row claimed by a previous case's orphaned drain).
function __resetRun() {
  if (run) run.stopping = true;
  run = null;
}

module.exports.startDrain = startDrain;
module.exports.stopDrain = stopDrain;
module.exports.runStatus = runStatus;
module.exports.forgetBlocked = forgetBlocked;
module.exports.retainBlocked = retainBlocked;
module.exports.__resetRun = __resetRun;
