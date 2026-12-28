// Per-row prompt actions for effects: Regenerate asks the text model once (busy is a 409 the
// admin can retry), an edit saves a new version, Revert goes back to the default prompt.
'use strict';
const express = require('express');
const spritePrompts = require('../services/spritePrompts.js');
const subjectDescriber = require('../services/subjectDescriber.js');

// A per-row Regenerate holds an HTTP request open, and proxies (cloudflared)
// cut at about 100 s: the text-model call gets less than that.
const REGENERATE_TIMEOUT_MS = 75000;

const isUniqueViolation = (err) => Boolean(err && err.code === '23505');

function spritePromptRoutes(pool, adminGuard, { describer = subjectDescriber, timeoutMs = REGENERATE_TIMEOUT_MS } = {}) {
  const router = express.Router();
  // Subjects being regenerated right now (kind|key): a double-click must not
  // run the text model twice.
  const inFlight = new Set();
  router.use(adminGuard);
  router.use(express.json());

  // The subject, or an answer already sent. Express has URL-decoded :key.
  async function subjectFor(req, res) {
    const { kind, key } = req.params;
    if (!spritePrompts.PROMPT_KINDS.includes(kind)) {
      res.status(400).json({ error: 'unknown prompt kind' });
      return null;
    }
    const subject = await spritePrompts.describerSubject(pool, kind, key);
    if (!subject) {
      res.status(404).json({ error: `${kind} "${key}" not found` });
      return null;
    }
    return subject;
  }

  const fail = (res, err, what) => {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    if (isUniqueViolation(err)) return res.status(409).json({ error: 'the prompt was changed at the same moment; try again' });
    console.error(`sprite prompts: ${what} failed:`, err);
    return res.status(500).json({ error: `could not ${what} the prompt` });
  };

  router.post('/:kind/:key/regenerate', async (req, res) => {
    let subject;
    try {
      subject = await subjectFor(req, res);
    } catch (err) {
      return fail(res, err, 'regenerate');
    }
    if (!subject) return undefined;
    const { kind, key } = req.params;
    const flight = `${kind}|${key}`;
    if (inFlight.has(flight)) return res.status(409).json({ error: 'already regenerating' });
    inFlight.add(flight);
    try {
      // One attempt, bounded: busy and timed out both come back as busy.
      const { text, model } = await spritePrompts.regeneratePrompt(pool, kind, key, { describer, subject, timeoutMs });
      return res.json({ kind, key, prompt: text, source: 'description', model: model ?? null });
    } catch (err) {
      if (err && err.status) return res.status(err.status).json({ error: err.message });
      if (err && err.busy) return res.status(409).json({ error: `text model busy: ${err.message}` });
      // Another writer made a version active at the same moment (one-active index).
      if (isUniqueViolation(err)) return res.status(409).json({ error: 'already regenerating' });
      console.error('sprite prompts: regenerate failed:', err);
      return res.status(502).json({ error: (err && err.message) || 'text model failed' });
    } finally {
      inFlight.delete(flight);
    }
  });

  router.put('/:kind/:key', async (req, res) => {
    try {
      const subject = await subjectFor(req, res);
      if (!subject) return undefined;
      const { kind, key } = req.params;
      const text = req.body && typeof req.body.text === 'string' ? req.body.text : '';
      const saved = await spritePrompts.savePrompt(pool, kind, key, text);
      return res.status(201).json({ prompt: saved.text, source: 'description' });
    } catch (err) {
      return fail(res, err, 'save');
    }
  });

  router.delete('/:kind/:key', async (req, res) => {
    try {
      const subject = await subjectFor(req, res);
      if (!subject) return undefined;
      const { kind, key } = req.params;
      const template = subject.basePrompt;
      const current = (await spritePrompts.spritePromptsFor(pool, kind, new Map([[key, template]]))).get(key);
      let cleared = false;
      if (current.source !== 'template') cleared = (await spritePrompts.revertPrompt(pool, kind, key)).cleared === true;
      return res.json({ cleared, prompt: template, source: 'template' });
    } catch (err) {
      return fail(res, err, 'revert');
    }
  });

  return router;
}

module.exports = spritePromptRoutes;
