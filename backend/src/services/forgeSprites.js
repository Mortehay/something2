// Animated sprites made with forge-assets, one subject at a time through these steps:
//
//   waiting -> views -> review_views -> animating -> review_animations -> done
//
// A person approves the still views before they are animated, and the animations before they
// reach the game. review() passes on exactly the version they clicked; nothing here approves
// anything by itself.
const crypto = require('node:crypto');
const assetStore = require('./assetStore.js');
const { packSheet, SheetError, DIRECTIONS } = require('./forgeSpriteSheet.js');
const { plainSubject } = require('./forgePrompt.js');
const artDescriptions = require('./artPromptDescriptions.js');
const bodyPlans = require('./creatureBodyPlan.js');
const { requestAutoShrink } = require('./imageAutoShrink.js');

const ENDED = ['done', 'failed', 'cancelled'];
const JOB_ENDED = ['done', 'failed', 'cancelled'];
const VIEWS = DIRECTIONS.map(([, view]) => view);
const VIEW_COUNT = 2;
const POLL_MS = 15000;
// Sprites sent to the service at a time; its queue is shared with other projects.
const MAX_OPEN = 8;
const MAX_DETAIL = 400;
const MAX_DESCRIPTION = 300;
const HERO_BODY_PX = 64;
const MAX_BODY_PX = 224;
// How much larger than their own size the game draws bosses (frontend core/bossDrawSize.js).
const BOSS_SCALE = Object.freeze({ miniboss: 1.5, dungeon_elite: 2, dungeon_end: 2.5, world: 3 });

const ACTIONS = Object.freeze({
  move: 'walks with steady steps, whatever is held stays in the same hand and hardly moves',
  'close-attack': 'strikes hard straight ahead, then returns to the stance',
  'distant-attack': 'aims and shoots straight ahead, then returns to the stance',
  spell: 'raises the empty hand high and pushes the open palm forward, then returns to the stance',
  damage: 'flinches back from a hit, then returns to the stance',
  death: 'the knees give way, the body falls and ends lying flat and still on the ground',
});
const ANIMAL_ACTIONS = Object.freeze({
  move: 'walks forward on four legs with even steps, head level',
  'close-attack': 'lunges forward and bites, all four legs stay on the ground, then returns to the stance',
  spell: 'lowers the body, throws the head back and roars, then returns to the stance',
  death: 'the legs give way, the animal falls and ends lying flat and still on its side',
});
const DEFAULT_ACTIONS = Object.freeze(['move', 'close-attack', 'spell', 'damage', 'death']);
const KEEP = 'every held thing keeps its shape and number, no magic effects, no fire, no dust';
const FROM_BEHIND = 'seen from behind in every frame, never turns around, the face is never shown';
const VIEW_DETAIL = 'same body, colours, clothes and weapon as in the picture, nothing added; '
  + 'completely plain flat background, no ground, no cast shadow under the feet';

class SpriteError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'SpriteError';
    this.status = status;
  }
}

// The library picture behind a stored image key, or null when forge-assets did not make it.
function sourceOf(imageKey) {
  const key = String(imageKey || '');
  const picked = key.match(/\/(s2-[a-z0-9-]+)-(v\d{3})\.png$/);
  if (picked) return `${picked[1]}@${picked[2]}`;
  const stored = key.match(/\/(s2-[a-z0-9-]+)\/forge_\d+\/static\.png$/);
  return stored ? `${stored[1]}@v001` : null;
}

function actionDetail(action, view, bodyPlan) {
  const text = (bodyPlan === 'quadruped' && ANIMAL_ACTIONS[action]) || ACTIONS[action];
  return [view === 'NW' && FROM_BEHIND, text, KEEP].filter(Boolean).join('; ').slice(0, MAX_DETAIL);
}

// How tall the body is in the sheet: as tall as the game draws it.
function bodyPx({ appearance_variant: variant, display_height: height, boss_tier: tier }) {
  if (variant != null) return HERO_BODY_PX;
  return Math.min(MAX_BODY_PX, Math.round((Number(height) || HERO_BODY_PX) * (BOSS_SCALE[tier] || 1)));
}

const SUBJECTS = `
  SELECT e.id AS entity_type_id, NULL::smallint AS appearance_variant, e.name, e.image, e.prompt, e.body_plan,
         e.boss_tier, e.display_height, e.sprite->>'atlas_key' AS sheet
    FROM entity_types e WHERE e.is_creature
  UNION ALL
  SELECT e.id, a.variant, e.name || ' ' || a.variant, a.image, NULL, 'humanoid', NULL, NULL, a.sprite->>'atlas_key'
    FROM character_appearances a JOIN entity_types e ON e.id = a.entity_type_id AND e.is_playable`;
const subjectKey = (r) => `${r.entity_type_id}:${r.appearance_variant ?? 0}`;

function createForgeSprites({ pool, client, store = assetStore, classify = bodyPlans.classify, pollMs = POLL_MS, maxOpen = MAX_OPEN, log = console }) {
  let timer = null;
  let ticking = null;

  async function row(id) {
    const found = (await pool.query(
      `SELECT f.*, s.name, s.body_plan, s.boss_tier, s.display_height
         FROM forge_sprites f JOIN (${SUBJECTS}) s
           ON s.entity_type_id = f.entity_type_id AND s.appearance_variant IS NOT DISTINCT FROM f.appearance_variant
        WHERE f.id = $1`, [id],
    )).rows[0];
    if (!found) throw new SpriteError(404, 'No such sprite.');
    return found;
  }

  // `from`: change the row only while it is still at that step, so a slow tick cannot undo a
  // cancel and two clicks cannot start the same work twice.
  async function update(id, { from = null, status, jobs, error }) {
    try {
      const { rowCount } = await pool.query(
        `UPDATE forge_sprites SET status = COALESCE($2, status), jobs = COALESCE($3::jsonb, jobs),
                error = $4, updated_at = now() WHERE id = $1 AND ($5::text IS NULL OR status = $5)`,
        [id, status ?? null, jobs ? JSON.stringify(jobs) : null, error ?? null, from],
      );
      return rowCount === 1;
    } catch (err) {
      if (err.code === '23505') throw new SpriteError(409, 'Another sprite of this subject is already being made.');
      throw err;
    }
  }

  async function subjects() {
    const [all, latest] = await Promise.all([
      pool.query(`SELECT * FROM (${SUBJECTS}) s ORDER BY appearance_variant IS NULL, name`),
      pool.query(`SELECT DISTINCT ON (entity_type_id, COALESCE(appearance_variant, 0))
                         id, entity_type_id, appearance_variant, status, error, actions, jobs, updated_at
                    FROM forge_sprites ORDER BY entity_type_id, COALESCE(appearance_variant, 0), id DESC`),
    ]);
    const sets = new Map(latest.rows.map((r) => [subjectKey(r), r]));
    return all.rows.map((s) => {
      const set = sets.get(subjectKey(s));
      return {
        entity_id: s.entity_type_id, variant: s.appearance_variant, name: s.name, boss_tier: s.boss_tier,
        body_plan: s.body_plan, image: s.image, has_source: Boolean(sourceOf(s.image)), has_sheet: Boolean(s.sheet),
        set: set ? {
          id: set.id, status: set.status, error: set.error, actions: set.actions, updated_at: set.updated_at,
          jobs_done: set.jobs.filter((j) => JOB_ENDED.includes(j.state)).length, jobs_total: set.jobs.length,
        } : null,
      };
    });
  }

  // Which body each creature has; animals are told to walk on four legs. A person's choice is
  // never replaced by the text model's; null lets the model decide again.
  async function setBody(ids, plan) {
    const { rowCount } = await pool.query(
      `UPDATE entity_types SET body_plan = $2, body_plan_source = $3
        WHERE id = ANY($1::int[]) AND is_creature AND NOT COALESCE(is_playable, false)`,
      [ids, plan, plan === null ? null : 'admin'],
    );
    return rowCount;
  }

  async function detectBody(ids) {
    const { rows } = await pool.query(
      `SELECT id, name, prompt FROM entity_types
        WHERE id = ANY($1::int[]) AND is_creature AND NOT COALESCE(is_playable, false)
          AND body_plan_source IS DISTINCT FROM 'admin'`,
      [ids],
    );
    const found = rows.length ? await classify(pool, rows) : new Map();
    for (const [id, plan] of found) {
      // eslint-disable-next-line no-await-in-loop
      await pool.query(
        `UPDATE entity_types SET body_plan = $2, body_plan_source = 'llm'
          WHERE id = $1 AND body_plan_source IS DISTINCT FROM 'admin'`, [id, plan],
      );
    }
    return { detected: Object.fromEntries(found), undecided: rows.map((r) => r.id).filter((id) => !found.has(id)) };
  }

  async function describe(subject) {
    const [kind, key] = subject.appearance_variant != null
      ? ['character_appearance', subject.name.replace(/ (\d)$/, ':$1')] : ['entity', subject.name];
    const active = await artDescriptions.getActive(pool, kind, key);
    const text = (active && active.text) || plainSubject(subject.prompt) || subject.name;
    return text.length < 3 ? `a ${text}` : text.slice(0, MAX_DESCRIPTION);
  }

  // targets: [{ entity_id, variant }] -> { queued: [id], skipped: [{ name, reason }] }
  async function enqueue(targets, { actions = DEFAULT_ACTIONS, userId = null } = {}) {
    if (!actions.length || actions.some((a) => !ACTIONS[a])) throw new SpriteError(400, 'Choose at least one known animation.');
    if (actions.includes('close-attack') && actions.includes('distant-attack')) {
      throw new SpriteError(400, 'Choose one attack: close or distant. The game has one attack animation.');
    }
    const known = new Map((await pool.query(`SELECT * FROM (${SUBJECTS}) s`)).rows.map((r) => [subjectKey(r), r]));
    const queued = [];
    const skipped = [];
    for (const t of targets) {
      const subject = known.get(`${t.entity_id}:${t.variant ?? 0}`);
      const source = subject && sourceOf(subject.image);
      if (!source) {
        skipped.push({ name: subject ? subject.name : String(t.entity_id), reason: subject ? 'its picture was not made with Forge Assets' : 'not a creature or hero' });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const description = await describe(subject);
      // eslint-disable-next-line no-await-in-loop
      const { rows } = await pool.query(
        `INSERT INTO forge_sprites (entity_type_id, appearance_variant, source, description, actions, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING RETURNING id`,
        [subject.entity_type_id, subject.appearance_variant, source, description, actions, userId],
      );
      if (rows[0]) queued.push(rows[0].id);
      else skipped.push({ name: subject.name, reason: 'already being made' });
    }
    return { queued, skipped };
  }

  const setName = (r) => `s2-${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '')}-sprite-${r.id}`;

  // Sends a job that has no id yet. A refusal ends the job; a service that is away does not.
  async function send(r, job) {
    try {
      const answer = await client.call(job.tool, { ...job.args, name: r.set_name, clientRef: job.ref });
      return { ...job, id: answer.jobId, state: 'queued' };
    } catch (err) {
      if (err.code !== 'tool_error' || /queue is full|too many|try again later/i.test(err.message)) throw err;
      return { ...job, state: 'failed', error: err.message };
    }
  }

  async function check(r, job) {
    if (JOB_ENDED.includes(job.state)) return job;
    if (!job.id) return send(r, job);
    try {
      const now = await client.call('job_get', { jobId: job.id });
      return { ...job, state: now.state, error: now.error ? String(now.error.message || now.error).slice(0, 300) : null };
    } catch (err) {
      if (err.code !== 'tool_error') throw err;
      return { ...job, state: 'failed', error: err.message };
    }
  }

  const newJob = (r, step, tool, args) => ({ ref: `${r.set_name}-${step}-${crypto.randomUUID().slice(0, 8)}`, step, tool, args, id: null, state: 'new' });

  async function startViews(r) {
    const name = r.set_name || setName(r);
    await pool.query('UPDATE forge_sprites SET set_name = $2 WHERE id = $1', [r.id, name]);
    try {
      await client.call('sprite_create', { name, source: r.source, description: r.description });
    } catch (err) {
      if (err.code !== 'tool_error') throw err;
      if (!/exist/i.test(err.message)) { await update(r.id, { from: 'waiting', status: 'failed', error: err.message }); return; }
    }
    const named = { ...r, set_name: name };
    await update(r.id, { from: 'waiting', status: 'views', jobs: [newJob(named, 'views', 'sprite_views', { directions: VIEWS, count: VIEW_COUNT, detail: VIEW_DETAIL })] });
  }

  // The back view gets its own job, because it needs its own words.
  function animationJobs(r) {
    return r.actions.flatMap((action) => [['S', 'SW'], ['NW']].map((directions) => newJob(r, action, 'sprite_animate', {
      action, directions, detail: actionDetail(action, directions[0], r.body_plan),
    })));
  }

  const approvedIn = (cells, view) => (cells?.[view] || []).filter((v) => v.status === 'approved').at(-1);

  async function animateIfApproved(r) {
    const set = await client.call('sprite_get', { name: r.set_name });
    if (!VIEWS.every((d) => approvedIn(set.views, d))) return;
    await update(r.id, { from: 'review_views', status: 'animating', jobs: animationJobs(r) });
  }

  async function advance(r) {
    const jobs = [];
    for (const job of r.jobs) {
      // eslint-disable-next-line no-await-in-loop
      jobs.push(await check(r, job));
      // Saved one by one: an id that is lost costs only a repeated request, but progress is kept.
      // eslint-disable-next-line no-await-in-loop
      if (!await update(r.id, { from: r.status, jobs: [...jobs, ...r.jobs.slice(jobs.length)] })) return;
    }
    if (!jobs.every((j) => JOB_ENDED.includes(j.state))) return;
    const failed = jobs.filter((j) => j.state === 'failed');
    const error = failed.length ? `${failed.length} of ${jobs.length} jobs failed: ${failed[0].error || 'no reason given'}` : null;
    if (r.status === 'views' && !jobs.some((j) => j.state === 'done')) {
      await update(r.id, { from: 'views', status: 'failed', error: error || 'The views were cancelled in Forge Assets.' });
    } else if (r.status === 'views') {
      await update(r.id, { from: 'views', status: 'review_views', error });
      await animateIfApproved(r);
    } else {
      await update(r.id, { from: 'animating', status: 'review_animations', error });
    }
  }

  async function runTick() {
    const { rows } = await pool.query(
      "SELECT id, status FROM forge_sprites WHERE status IN ('waiting', 'views', 'animating') ORDER BY id",
    );
    let open = rows.filter((r) => r.status !== 'waiting').length;
    for (const { id, status } of rows) {
      if (status === 'waiting' && open >= maxOpen) continue;
      if (status === 'waiting') open += 1;
      // eslint-disable-next-line no-await-in-loop
      const r = await row(id);
      // eslint-disable-next-line no-await-in-loop
      if (r.status === 'waiting') await startViews(r);
      // eslint-disable-next-line no-await-in-loop
      else if (r.status === 'views' || r.status === 'animating') await advance(r);
    }
  }

  function tick() {
    if (!ticking) ticking = runTick().finally(() => { ticking = null; });
    return ticking;
  }

  const shown = (v) => ({ version: v.version, status: v.status, note: v.note || '', view_changed: v.viewChanged === true });
  const perView = (cells) => Object.fromEntries(VIEWS.map((d) => [d, (cells?.[d] || []).map(shown)]));

  async function detail(id) {
    const r = await row(id);
    const out = { id: r.id, name: r.name, status: r.status, error: r.error, actions: r.actions, description: r.description, views: perView(null), cells: {} };
    if (!r.set_name) return out;
    const set = await client.call('sprite_get', { name: r.set_name });
    out.views = perView(set.views);
    for (const a of r.actions) out.cells[a] = perView(set.cells?.[a]);
    return out;
  }

  // Records a person's decision about one version. When the last view is approved, the
  // animations they asked for are started.
  async function review(id, { action = null, direction, version, status }) {
    const r = await row(id);
    if (!r.set_name) throw new SpriteError(409, 'There is nothing to review yet.');
    if (!VIEWS.includes(direction) || !/^v\d{3}$/.test(version || '') || !['approved', 'rejected'].includes(status)
        || (action !== null && !r.actions.includes(action))) throw new SpriteError(400, 'That is not a version of this sprite.');
    await client.call('sprite_review', { name: r.set_name, direction, version, status, ...(action && { action }) });
    if (!action && r.status === 'review_views') await animateIfApproved(r);
  }

  // Makes another version of one view or one animation, with the person's own words.
  async function redo(id, { action = null, direction, detail: words = '' }) {
    const r = await row(id);
    if (!['review_views', 'review_animations', 'done'].includes(r.status)) throw new SpriteError(409, 'Wait until this step is finished.');
    if (!VIEWS.includes(direction) || (action !== null && !r.actions.includes(action))) throw new SpriteError(400, 'That is not a part of this sprite.');
    if (action === null && r.status !== 'review_views') throw new SpriteError(409, 'The animations are made from the approved views. Start a new sprite to change a view.');
    const typed = String(words).trim();
    if (typed.length > MAX_DETAIL) throw new SpriteError(400, `Use at most ${MAX_DETAIL} characters.`);
    const job = action
      ? newJob(r, action, 'sprite_animate', { action, directions: [direction], detail: typed || actionDetail(action, direction, r.body_plan) })
      : newJob(r, 'views', 'sprite_views', { directions: [direction], count: VIEW_COUNT, detail: typed || VIEW_DETAIL });
    if (!await update(id, { from: r.status, status: action ? 'animating' : 'views', jobs: [job] })) throw new SpriteError(409, 'This sprite has just changed. Look again.');
  }

  async function picture(id, { action = null, direction, version }) {
    const r = await row(id);
    const set = r.set_name ? await client.call('sprite_get', { name: r.set_name }) : null;
    const found = ((action ? set?.cells?.[action] : set?.views)?.[direction] || []).find((v) => v.version === version);
    if (!found) throw new SpriteError(404, 'No such picture.');
    return client.download(action ? found.preview : found.image);
  }

  // Packs the approved animations into a sheet and gives it to the subject in the game.
  async function use(id) {
    const r = await row(id);
    if (!['review_animations', 'done'].includes(r.status)) throw new SpriteError(409, 'The animations are not ready yet.');
    const set = await client.call('sprite_get', { name: r.set_name });
    const strips = {};
    const missing = [];
    for (const action of r.actions) {
      strips[action] = {};
      for (const view of VIEWS) {
        const version = approvedIn(set.cells?.[action], view);
        if (!version) { missing.push(`${action} ${view}`); continue; }
        // eslint-disable-next-line no-await-in-loop
        strips[action][view] = (await client.download(version.strip)).buffer;
      }
    }
    if (missing.length) throw new SpriteError(409, `Approve these first: ${missing.join(', ')}.`);
    let sheet;
    try {
      sheet = await packSheet(strips, { bodyPx: bodyPx(r) });
    } catch (err) {
      if (err instanceof SheetError) throw new SpriteError(422, err.message);
      throw err;
    }
    const base = `${store.BUCKET()}/${r.set_name}/${Date.now()}`;
    const sprite = { atlas_key: `${base}/sheet.png`, manifest_key: `${base}/sheet.json`, static_frame: 'idle/s/0' };
    await store.putObject(sprite.atlas_key, sheet.png, 'image/png');
    await store.putObject(sprite.manifest_key, Buffer.from(JSON.stringify(sheet.manifest)), 'application/json');
    const hero = r.appearance_variant != null;
    await pool.query(
      `UPDATE ${hero ? 'character_appearances' : 'entity_types'} SET sprite = $1, render_mode = 'static', updated_at = now()
        WHERE ${hero ? 'entity_type_id = $2 AND variant = $3' : 'id = $2'}`,
      [JSON.stringify(sprite), r.entity_type_id, ...(hero ? [r.appearance_variant] : [])],
    );
    await update(id, { status: 'done' });
    requestAutoShrink();
    return sprite;
  }

  async function cancel(id) {
    const r = await row(id);
    if (ENDED.includes(r.status)) return;
    for (const job of r.jobs.filter((j) => j.id && !JOB_ENDED.includes(j.state))) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await client.call('job_cancel', { jobId: job.id });
      } catch (err) {
        if (err.code !== 'tool_error') throw err; // a refusal means the job has already ended
      }
    }
    await update(id, { status: 'cancelled' });
  }

  function start() {
    if (timer || !client.configured) return;
    timer = setInterval(() => {
      tick().catch((err) => log.warn('forge sprites:', err.message));
    }, pollMs);
    timer.unref();
  }

  function stop() {
    clearInterval(timer);
    timer = null;
  }

  return { subjects, setBody, detectBody, enqueue, detail, review, redo, picture, use, cancel, tick, start, stop };
}

module.exports = { createForgeSprites, SpriteError, sourceOf, bodyPx, actionDetail, ACTIONS, DEFAULT_ACTIONS };
