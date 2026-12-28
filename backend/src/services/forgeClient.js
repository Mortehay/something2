// Client for the forge-assets MCP service, which makes every picture, sprite and sound.
//
// The service is stateless: each tool call is one POST, answered with a single JSON-RPC
// message (event-stream or plain JSON). A tool's text is JSON on success and a sentence for
// a person when it refuses. Errors never carry the token or the raw network error.
const { safeFetch, readCapped, unsafeUrlReason } = require('./safeFetch.js');

const CALL_TIMEOUT_MS = 30000;
const DOWNLOAD_TIMEOUT_MS = 120000;
const MAX_ANSWER_BYTES = 8 * 1024 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const FILE_PATHS = ['/files/', '/sprites/'];

class ForgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ForgeError';
    this.code = code;
  }
}

function parseMessage(text) {
  const data = text.split(/\r?\n/).filter((l) => l.startsWith('data:'));
  return JSON.parse(data.length ? data[data.length - 1].slice(5) : text);
}

function createForgeClient({ url, token, fetchImpl = fetch } = {}) {
  const configured = Boolean(url && token) && !unsafeUrlReason(url);
  const auth = /^Bearer /i.test(token || '') ? token : `Bearer ${token}`;

  async function request(target, init, timeoutMs, maxBytes) {
    if (!configured) {
      throw new ForgeError('not_configured', 'Forge Assets is not set up: FORGE_ASSETS_URL and FORGE_ASSETS_TOKEN are needed.');
    }
    let res;
    let read;
    try {
      res = await safeFetch(target, {
        ...init,
        headers: { ...init.headers, Authorization: auth },
        signal: AbortSignal.timeout(timeoutMs),
      }, { fetchImpl });
      read = await readCapped(res, maxBytes);
    } catch (_) {
      throw new ForgeError('unreachable', 'Forge Assets did not answer. Is the asset computer on?');
    }
    if (res.status === 401 || res.status === 403) {
      throw new ForgeError('unauthorized', 'Forge Assets refused our token. Check FORGE_ASSETS_TOKEN.');
    }
    if (res.status >= 500) throw new ForgeError('unreachable', `Forge Assets has a problem (HTTP ${res.status}).`);
    if (!res.ok) throw new ForgeError('bad_response', `Forge Assets answered HTTP ${res.status}.`);
    if (read.error) throw new ForgeError('bad_response', `Forge Assets: ${read.error}.`);
    return { res, buffer: read.buffer };
  }

  async function call(tool, args = {}, { timeoutMs = CALL_TIMEOUT_MS } = {}) {
    const { buffer } = await request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
    }, timeoutMs, MAX_ANSWER_BYTES);
    const unreadable = () => new ForgeError('bad_response', `Forge Assets gave an answer to ${tool} that could not be read.`);
    let result;
    try { result = parseMessage(buffer.toString('utf8')).result; } catch (_) { throw unreadable(); }
    const text = result?.content?.find((c) => c.type === 'text')?.text;
    if (typeof text !== 'string') throw unreadable();
    if (result.isError) throw new ForgeError('tool_error', text.slice(0, 500));
    try { return JSON.parse(text); } catch (_) { throw unreadable(); }
  }

  // Links come from the service's answers, so a link is only followed to the service itself.
  async function download(link, { maxBytes = MAX_FILE_BYTES } = {}) {
    let target = null;
    if (configured) {
      try { target = new URL(link, url); } catch (_) { /* refused below */ }
      if (!target || target.origin !== new URL(url).origin || !FILE_PATHS.some((p) => target.pathname.startsWith(p))) {
        throw new ForgeError('bad_response', 'Forge Assets gave a download link outside its own files.');
      }
    }
    const { res, buffer } = await request(target?.toString(), { method: 'GET' }, DOWNLOAD_TIMEOUT_MS, maxBytes);
    return { buffer, contentType: res.headers.get('content-type') || 'application/octet-stream' };
  }

  return { configured, call, download };
}

function fromEnv(env = process.env, opts = {}) {
  return createForgeClient({ url: env.FORGE_ASSETS_URL, token: env.FORGE_ASSETS_TOKEN, ...opts });
}

module.exports = { createForgeClient, fromEnv, ForgeError };
