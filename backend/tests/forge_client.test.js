const test = require('node:test');
const assert = require('node:assert');
const { createForgeClient, ForgeError, fromEnv } = require('../src/services/forgeClient.js');

const URL_ = 'http://forge.test:8765/mcp';
const TOKEN = 'secret-token-value';

const toolResult = (text, isError) => ({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], ...(isError ? { isError } : {}) } });
const sse = (obj, status = 200) => new Response(`event: message\ndata: ${JSON.stringify(obj)}\n\n`, { status, headers: { 'content-type': 'text/event-stream' } });
const plain = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

function client(reply) {
  const calls = [];
  const c = createForgeClient({ url: URL_, token: TOKEN, fetchImpl: async (url, init) => { calls.push({ url, init }); return reply(url, init); } });
  return { c, calls };
}
const rejectsWith = (p, code) => assert.rejects(p, (e) => {
  assert.ok(e instanceof ForgeError, `expected ForgeError, got ${e}`);
  assert.strictEqual(e.code, code);
  assert.ok(!`${e.message}${e.stack}`.includes(TOKEN), 'the token leaked into the error');
  return true;
});

test('call posts tools/call with the token and parses the event-stream answer', async () => {
  const { c, calls } = client(() => sse(toolResult('{"id":"job-1"}')));
  assert.deepStrictEqual(await c.call('generate_image', { name: 's2-a' }), { id: 'job-1' });
  assert.strictEqual(calls[0].url, URL_);
  assert.strictEqual(calls[0].init.headers.Authorization, `Bearer ${TOKEN}`);
  const body = JSON.parse(calls[0].init.body);
  assert.strictEqual(body.method, 'tools/call');
  assert.deepStrictEqual(body.params, { name: 'generate_image', arguments: { name: 's2-a' } });
});

test('a plain JSON answer works too', async () => {
  const { c } = client(() => plain(toolResult('[1,2]')));
  assert.deepStrictEqual(await c.call('concept_list'), [1, 2]);
});

test('a token given with its Bearer prefix is not doubled', async () => {
  let seen;
  const c = createForgeClient({ url: URL_, token: `Bearer ${TOKEN}`, fetchImpl: async (u, init) => { seen = init.headers.Authorization; return sse(toolResult('{}')); } });
  await c.call('service_status');
  assert.strictEqual(seen, `Bearer ${TOKEN}`);
});

test('isError becomes tool_error carrying the service\'s own sentence', async () => {
  const { c } = client(() => sse(toolResult('No job with id 1.', true)));
  await assert.rejects(c.call('job_get', { jobId: '1' }), (e) => e.code === 'tool_error' && e.message === 'No job with id 1.');
});

test('failures are sorted into codes and never carry the token', async () => {
  await rejectsWith(client(() => plain({ error: `bad ${TOKEN}` }, 401)).c.call('x'), 'unauthorized');
  await rejectsWith(client(() => { throw new Error(`connect ECONNREFUSED ${TOKEN}`); }).c.call('x'), 'unreachable');
  await rejectsWith(client(() => plain({}, 503)).c.call('x'), 'unreachable');
  await rejectsWith(client(() => new Response('<html>', { status: 200 })).c.call('x'), 'bad_response');
  await rejectsWith(client(() => sse(toolResult('not json'))).c.call('x'), 'bad_response');
  await rejectsWith(client(() => plain({ jsonrpc: '2.0', id: 1, error: { message: 'no such tool' } })).c.call('x'), 'bad_response');
});

test('without an address or token nothing is sent', async () => {
  for (const env of [{}, { FORGE_ASSETS_URL: URL_ }, { FORGE_ASSETS_TOKEN: TOKEN }, { FORGE_ASSETS_URL: 'file:///etc/passwd', FORGE_ASSETS_TOKEN: TOKEN }]) {
    const c = fromEnv(env);
    assert.strictEqual(c.configured, false);
    await rejectsWith(c.call('service_status'), 'not_configured');
  }
  assert.strictEqual(fromEnv({ FORGE_ASSETS_URL: URL_, FORGE_ASSETS_TOKEN: TOKEN }).configured, true);
});

test('download fetches from the service origin only', async () => {
  const { c, calls } = client(() => new Response(Buffer.from([1, 2, 3]), { status: 200, headers: { 'content-type': 'image/png' } }));
  const got = await c.download('/files/s2-a/v001/original.png');
  assert.deepStrictEqual([...got.buffer], [1, 2, 3]);
  assert.strictEqual(got.contentType, 'image/png');
  assert.strictEqual(calls[0].url, 'http://forge.test:8765/files/s2-a/v001/original.png');
  await c.download('http://forge.test:8765/sprites/a/sheets/move.png');
  const before = calls.length;
  for (const bad of ['http://evil.test/files/a', '//evil.test/files/a', '/api/concepts', '/files/../api/concepts', '/files/%2e%2e/api/concepts', 'file:///files/a']) {
    await rejectsWith(c.download(bad), 'bad_response');
  }
  assert.strictEqual(calls.length, before, 'a refused link must not be requested');
});

test('download refuses a file over the size cap', async () => {
  const { c } = client(() => new Response(Buffer.alloc(50), { status: 200 }));
  await rejectsWith(c.download('/files/a/v001/original.png', { maxBytes: 10 }), 'bad_response');
});
