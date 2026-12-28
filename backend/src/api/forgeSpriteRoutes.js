// The Sprites tab: queue sprites, look at what was made, approve, and put them in the game.
const express = require('express');
const { ForgeError } = require('../services/forgeClient.js');
const { SpriteError, ACTIONS, DEFAULT_ACTIONS } = require('../services/forgeSprites.js');
const { BODY_PLANS, CLASSIFY_CHUNK } = require('../services/creatureBodyPlan.js');

const MAX_TARGETS = 1000;
const MAX_ID = 2147483647;
const isId = (n) => Number.isInteger(n) && n > 0 && n <= MAX_ID;

const idsFrom = (list, max) => (Array.isArray(list) && list.length > 0 && list.length <= max && list.every(isId) ? [...new Set(list)] : null);

function targetsFrom(list) {
  if (!Array.isArray(list) || !list.length || list.length > MAX_TARGETS) return null;
  const ok = list.every((t) => t && isId(t.entity_id) && (t.variant == null || (Number.isInteger(t.variant) && t.variant >= 1 && t.variant <= 5)));
  return ok ? list.map((t) => ({ entity_id: t.entity_id, variant: t.variant ?? null })) : null;
}

function forgeSpriteRoutes(sprites, adminGuard) {
  const router = express.Router();
  router.use(adminGuard);

  const handler = (fn) => async (req, res) => {
    try {
      const id = req.params.id === undefined ? null : Number(req.params.id);
      if (id !== null && !isId(id)) throw new SpriteError(404, 'No such sprite.');
      await fn(req, res, id);
    } catch (err) {
      if (err instanceof SpriteError) return res.status(err.status).json({ error: err.message });
      // Never 401: the frontend would sign the admin out over the service's token.
      if (err instanceof ForgeError) return res.status(err.code === 'tool_error' ? 400 : 502).json({ error: err.message, code: err.code });
      console.error('sprite route failed', err);
      return res.status(500).json({ error: 'The sprite request failed' });
    }
    return undefined;
  };

  router.get('/', handler(async (req, res) => {
    res.json({ subjects: await sprites.subjects(), actions: Object.keys(ACTIONS), default_actions: DEFAULT_ACTIONS, bodies: BODY_PLANS, detect_limit: CLASSIFY_CHUNK });
  }));

  router.post('/', handler(async (req, res) => {
    const targets = targetsFrom(req.body?.targets);
    if (!targets) return res.status(400).json({ error: `Choose 1 to ${MAX_TARGETS} creatures or heroes.` });
    const { actions } = req.body;
    if (actions !== undefined && !(Array.isArray(actions) && actions.every((a) => typeof a === 'string'))) {
      return res.status(400).json({ error: 'actions must be a list of names.' });
    }
    return res.status(202).json(await sprites.enqueue(targets, { ...(actions && { actions: [...new Set(actions)] }), userId: req.user?.id ?? null }));
  }));

  router.post('/body', handler(async (req, res) => {
    const ids = idsFrom(req.body?.entity_ids, MAX_TARGETS);
    const plan = req.body?.body_plan ?? null;
    if (!ids || (plan !== null && !BODY_PLANS.includes(plan))) return res.status(400).json({ error: 'Choose creatures and one of the known bodies.' });
    return res.json({ updated: await sprites.setBody(ids, plan) });
  }));

  router.post('/body/detect', handler(async (req, res) => {
    const ids = idsFrom(req.body?.entity_ids, CLASSIFY_CHUNK);
    if (!ids) return res.status(400).json({ error: `Choose 1 to ${CLASSIFY_CHUNK} creatures.` });
    try {
      return res.json(await sprites.detectBody(ids));
    } catch (err) {
      return res.status(err.busy ? 503 : 502).json({ error: `The text model could not answer: ${err.message}` });
    }
  }));

  router.get('/:id', handler(async (req, res, id) => { res.json(await sprites.detail(id)); }));

  router.get('/:id/picture', handler(async (req, res, id) => {
    const { action = null, direction, version } = req.query;
    const { buffer, contentType } = await sprites.picture(id, { action, direction, version });
    if (!/^image\/(webp|png)$/.test(contentType)) return res.status(502).json({ error: 'Forge Assets sent something that is not a picture.' });
    res.set('Content-Type', contentType).set('X-Content-Type-Options', 'nosniff').set('Cache-Control', 'private, max-age=3600');
    return res.send(buffer);
  }));

  router.post('/:id/review', handler(async (req, res, id) => {
    const { action = null, direction, version, status } = req.body || {};
    await sprites.review(id, { action, direction, version, status });
    res.json(await sprites.detail(id));
  }));

  router.post('/:id/redo', handler(async (req, res, id) => {
    const { action = null, direction, detail = '' } = req.body || {};
    if (typeof detail !== 'string') return res.status(400).json({ error: 'detail must be text.' });
    await sprites.redo(id, { action, direction, detail });
    return res.json(await sprites.detail(id));
  }));

  router.post('/:id/use', handler(async (req, res, id) => { res.json({ sprite: await sprites.use(id) }); }));

  router.post('/:id/cancel', handler(async (req, res, id) => {
    await sprites.cancel(id);
    res.json({ ok: true });
  }));

  return router;
}

module.exports = forgeSpriteRoutes;
