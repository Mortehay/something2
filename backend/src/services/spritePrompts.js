// The prompts effects are drawn from: an effect's active description, else its colour-word
// default; and the edits the Sprites tab makes to them (regenerate, save, revert). Stored in
// art_prompt_descriptions with origin = 'sprite'. Creatures, heroes and props are described
// from the Art tab.
'use strict';

const desc = require('./artPromptDescriptions.js');
const effectKinds = require('./effectKinds.js');
const effectCatalog = require('./effectCatalog.js');
const subjectDescriber = require('./subjectDescriber.js');

const PROMPT_KINDS = Object.keys(effectKinds.EFFECT_KINDS);

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

function assertKind(kind) {
  if (!PROMPT_KINDS.includes(kind)) throw httpError(400, `unknown prompt kind: ${kind}`);
}

// A buff is described by its skill's English name; its key stays the skill id.
const effectSubject = (kind, fx) => ({
  kind, key: fx.name, name: fx.nameEn || fx.name,
  basePrompt: effectCatalog.subjectPrompt(fx),
  row: { type: fx.kind },
});

// One effect as the text model needs it, or null when it is not in this DB.
async function describerSubject(db, kind, key) {
  assertKind(kind);
  const fx = await effectCatalog.findEffectSubject(db, kind, key);
  return fx ? effectSubject(kind, fx) : null;
}

// The prompt for every key in `templates` (key -> default prompt).
async function spritePromptsFor(db, kind, templates) {
  assertKind(kind);
  const active = await desc.listActive(db, kind);
  const out = new Map();
  for (const [key, template] of templates) {
    const a = active.get(key);
    out.set(key, a
      ? { prompt: a.text, source: 'description', descriptionId: a.id, origin: a.origin ?? null }
      : { prompt: template, source: 'template', descriptionId: null, origin: null });
  }
  return out;
}

async function subjectOr404(db, kind, key) {
  assertKind(kind);
  const subject = await describerSubject(db, kind, key);
  if (!subject) throw httpError(404, `${kind} "${key}" not found`);
  return subject;
}

// Ask the text model for a new prompt. Describer errors (busy included)
// propagate unchanged so the caller can say so. A caller that already has the
// `subject` passes it.
// `timeoutMs` (the Sprite tab's per-row button) bounds the text-model call: on
// expiry it fails as busy and nothing is written, even if the model answers later.
async function regeneratePrompt(db, kind, key, { describer = subjectDescriber, subject: given = null, timeoutMs = null } = {}) {
  assertKind(kind);
  if (given && (given.kind !== kind || given.key !== key)) {
    throw httpError(400, `subject ${given.kind} "${given.key}" is not ${kind} "${key}"`);
  }
  const subject = given || await subjectOr404(db, kind, key);
  const asked = describer.describeSubject(db, subject, { length: 'medium', ...(timeoutMs ? { timeoutMs } : {}) });
  let timer = null;
  const { text, model } = await (timeoutMs
    ? Promise.race([asked, new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(Object.assign(
        new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`), { busy: true, timedOut: true },
      )), timeoutMs);
    })]).finally(() => clearTimeout(timer))
    : asked);
  await desc.replace(db, kind, key, {
    text, length: 'medium', model, sourcePrompt: subject.basePrompt, origin: 'sprite',
  });
  return { text, model };
}

// A hand-edited prompt. Refused rather than truncated when too long.
async function savePrompt(db, kind, key, text) {
  assertKind(kind);
  const body = String(text == null ? '' : text).trim();
  if (body.length < 1 || body.length > desc.MAX_TEXT) {
    throw httpError(400, `prompt must be 1-${desc.MAX_TEXT} characters`);
  }
  const subject = await subjectOr404(db, kind, key);
  return desc.replace(db, kind, key, {
    text: body, model: null, sourcePrompt: subject.basePrompt, origin: 'sprite',
  });
}

// Back to the template: deactivates the active description whatever its
// origin (owner ruling). Older versions stay readable.
async function revertPrompt(db, kind, key) {
  assertKind(kind);
  const active = await desc.getActive(db, kind, key);
  if (!active) return { cleared: false, reason: 'none' };
  return { cleared: await desc.clear(db, kind, key) };
}

module.exports = {
  PROMPT_KINDS, describerSubject, spritePromptsFor, regeneratePrompt, savePrompt,
  revertPrompt,
};
