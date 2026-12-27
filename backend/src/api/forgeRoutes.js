// Forge Assets admin tab: connection state, the concept this game uses, and recent jobs.
// The service's token stays in the backend; pictures are fetched here and passed on.
const express = require('express');
const { requireAdmin } = require('../auth/middleware.js');
const { ForgeError, fromEnv } = require('../services/forgeClient.js');
const { ForgeJobError, createForgeJobs } = require('../services/forgeJobs.js');
const { getSetting, setSetting } = require('../services/gameSettings.js');

const TEXTS = { world: 1000, image: 1000, figures: 1000, maps: 1000, models: 1000 };
const DEFAULT_TEST_PROMPT = 'a wooden treasure chest with iron bands, closed';

// Never 401: the frontend would sign the admin out over the service's token.
const FORGE_STATUS = { not_configured: 503, unauthorized: 502, unreachable: 502, bad_response: 502, tool_error: 400 };
const JOB_STATUS = { not_found: 404, already_running: 409, still_sending: 409 };

// The concept texts from a request body, or a reason why they can't be used.
function readConcept(body, { titleRequired }) {
  const out = {};
  if (body?.title !== undefined || titleRequired) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > 80) return { error: 'The title must have 1 to 80 characters.' };
    out.title = title;
  }
  for (const [key, max] of Object.entries(TEXTS)) {
    if (body?.[key] === undefined) continue;
    if (typeof body[key] !== 'string' || body[key].length > max) return { error: `${key} must be text of at most ${max} characters.` };
    out[key] = body[key];
  }
  if (Object.keys(out).length === 0) return { error: 'Nothing to change.' };
  return { value: out };
}

const publicJob = (r) => ({
  id: r.id, purpose: r.purpose, ref: r.ref, name: r.asset_name, concept: r.concept, state: r.state,
  prompt: r.request?.prompt || null, progress: r.progress, versions: r.versions, error: r.error,
  created_at: r.created_at, finished_at: r.finished_at,
});

function forgeRoutes(pool, { client = fromEnv(), jobs = createForgeJobs({ pool, client }) } = {}) {
  const router = express.Router();
  router.use(requireAdmin(pool));

  const handler = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof ForgeError) return res.status(FORGE_STATUS[err.code] || 502).json({ error: err.message, code: err.code });
      if (err instanceof ForgeJobError) return res.status(JOB_STATUS[err.code] || 400).json({ error: err.message, code: err.code });
      if (err.status === 400) return res.status(400).json({ error: err.message });
      console.error('forge route failed', err);
      return res.status(500).json({ error: 'Forge Assets request failed' });
    }
    return undefined;
  };

  const jobId = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id < 1 || id > 2147483647) throw new ForgeJobError('not_found', 'No such job.');
    return id;
  };

  router.get('/status', handler(async (req, res) => {
    try {
      const s = await client.call('service_status');
      const gpu = s.comfyui?.devices?.[0];
      res.json({
        connected: true,
        gpu: gpu ? { name: gpu.name, vramFreeGiB: gpu.vramFreeGiB, vramTotalGiB: gpu.vramTotalGiB } : null,
        diskFreeGiB: s.disk?.freeGiB ?? null,
        waiting: s.queue?.waiting ?? 0,
        busy: Boolean(s.queue?.running),
      });
    } catch (err) {
      if (!(err instanceof ForgeError)) throw err;
      res.json({ connected: false, code: err.code, message: err.message });
    }
  }));

  router.get('/concepts', handler(async (req, res) => {
    const [chosen, concepts] = await Promise.all([getSetting(pool, 'forge_concept'), client.call('concept_list')]);
    res.json({ chosen, chosenExists: concepts.some((c) => c.id === chosen), concepts: concepts.map(({ id, title, preset }) => ({ id, title, preset })) });
  }));

  router.get('/concepts/:id', handler(async (req, res) => {
    const [concept, styles] = await Promise.all([client.call('concept_get', { concept: req.params.id }), getSetting(pool, 'forge_sound_styles')]);
    res.json({ ...concept, sound: styles[concept.id] || {} });
  }));

  router.post('/concepts', handler(async (req, res) => {
    const { value, error } = readConcept(req.body, { titleRequired: true });
    if (error) return res.status(400).json({ error });
    return res.status(201).json(await client.call('concept_create', value));
  }));

  router.patch('/concepts/:id', handler(async (req, res) => {
    const { value, error } = readConcept(req.body, { titleRequired: false });
    if (error) return res.status(400).json({ error });
    return res.json(await client.call('concept_update', { ...value, concept: req.params.id }));
  }));

  // Kept by the game, so ready-made concepts can have one too.
  router.put('/concepts/:id/sound', handler(async (req, res) => {
    const { id } = await client.call('concept_get', { concept: req.params.id });
    const { voices = '', effects = '', music = '' } = req.body || {};
    const styles = { ...await getSetting(pool, 'forge_sound_styles'), [id]: { voices, effects, music } };
    return res.json({ sound: (await setSetting(pool, 'forge_sound_styles', styles)).value[id] });
  }));

  router.put('/concept', handler(async (req, res) => {
    const id = req.body?.concept;
    if (typeof id !== 'string' || !id) return res.status(400).json({ error: 'Choose a concept.' });
    await client.call('concept_get', { concept: id });
    return res.json({ chosen: (await setSetting(pool, 'forge_concept', id)).value });
  }));

  router.get('/jobs', handler(async (req, res) => {
    res.json({ jobs: (await jobs.list(20)).map(publicJob) });
  }));

  router.post('/jobs/test', handler(async (req, res) => {
    const prompt = req.body?.prompt === undefined ? DEFAULT_TEST_PROMPT : req.body.prompt;
    if (typeof prompt !== 'string' || prompt.trim().length < 3 || prompt.length > 500) {
      return res.status(400).json({ error: 'Describe the picture in 3 to 500 characters.' });
    }
    const row = await jobs.submit({
      tool: 'generate_image', purpose: 'test', label: 'test', concept: req.body?.concept, userId: req.user.id,
      args: { kind: 'prop', prompt: prompt.trim(), width: 768, height: 768 },
    });
    return res.status(202).json(publicJob(row));
  }));

  router.post('/jobs/:id/cancel', handler(async (req, res) => {
    res.json(publicJob(await jobs.cancel(jobId(req))));
  }));

  router.get('/jobs/:id/preview', handler(async (req, res) => {
    const row = await jobs.get(jobId(req));
    const version = row?.versions?.[0];
    if (!version || row.tool !== 'generate_image') return res.status(404).json({ error: 'No picture yet.' });
    const { links = {} } = await client.call('asset_get', { name: version.name, version: version.version });
    const { buffer, contentType } = await client.download(links['final.webp'] || links['original.png']);
    if (!/^image\/(webp|png)$/.test(contentType)) return res.status(502).json({ error: 'Forge Assets sent something that is not a picture.' });
    res.set('Content-Type', contentType).set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'private, max-age=300');
    return res.send(buffer);
  }));

  return router;
}

module.exports = forgeRoutes;
