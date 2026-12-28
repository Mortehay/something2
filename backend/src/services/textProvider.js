// Asks the text model on forge-assets for text: art descriptions, sound prompts and body
// types. The service always answers with JSON of a given shape, so a caller that wants
// plain text gets a one-field shape here.
//
// Never throws: { ok, text, json, model, ms, via } or { ok: false, error, busy, via }.
// `busy` means the service is away or overloaded, so asking again later makes sense.
const { fromEnv } = require('./forgeClient.js');

// The model runs on a processor, one request at a time, and may have to load first.
const TIMEOUT_MS = () => Number(process.env.TEXT_PROVIDER_TIMEOUT_MS) || 300000;
const VIA = 'forge';
const MODEL = 'writer';
const MAX_INSTRUCTION = 4000;
const MAX_INPUT = 12000;
const TOKENS = { min: 16, max: 1000 };
// Braces, quotes and the field name around a plain text.
const JSON_OVERHEAD_TOKENS = 24;
const PLAIN_TEXT = Object.freeze({
  type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false,
});

async function complete(_db, request, { client = fromEnv(), timeoutMs = null } = {}) {
  const fail = (error, busy = false) => ({ ok: false, error, busy, via: VIA });
  const instruction = request.system || 'Follow the request in the input.';
  if (instruction.length > MAX_INSTRUCTION || request.prompt.length > MAX_INPUT) {
    return fail('The request for the text model is too long.');
  }
  const wanted = (request.maxTokens > 0 ? request.maxTokens : 256) + (request.jsonSchema ? 0 : JSON_OVERHEAD_TOKENS);
  const started = Date.now();
  let json;
  try {
    json = await client.call('text_generate', {
      instruction,
      input: request.prompt,
      schema: request.jsonSchema || PLAIN_TEXT,
      model: MODEL,
      maxTokens: Math.min(TOKENS.max, Math.max(TOKENS.min, Math.ceil(wanted))),
      temperature: Number.isFinite(request.temperature) ? request.temperature : 0.15,
    }, { timeoutMs: timeoutMs > 0 ? timeoutMs : TIMEOUT_MS() });
  } catch (err) {
    return fail(err.message, err.code === 'unreachable');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return fail('The text model gave no usable answer.');
  return {
    ok: true,
    text: request.jsonSchema ? JSON.stringify(json) : String(json.text || ''),
    json: request.jsonSchema ? json : null,
    model: `forge:${MODEL}`,
    ms: Date.now() - started,
    via: VIA,
  };
}

module.exports = { complete };
