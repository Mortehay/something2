// The text call against a fake forge-assets client that checks what it is given.
const test = require('node:test');
const assert = require('node:assert/strict');
const { complete } = require('../src/services/textProvider.js');
const { createForgeClient, ForgeError } = require('../src/services/forgeClient.js');

const SCHEMA = { type: 'object', properties: { entity: { type: 'string' } }, required: ['entity'] };
const REQ = { system: 'Name the source.', prompt: 'describe wolf', temperature: 0.4, maxTokens: 64 };

function fakeClient(answer) {
  const calls = [];
  return {
    calls,
    call: async (...a) => { calls.push(a); if (answer instanceof Error) throw answer; return answer; },
  };
}

test('a request with a shape gets the object back', async () => {
  const client = fakeClient({ entity: 'a grey wolf' });
  const r = await complete(null, { ...REQ, jsonSchema: SCHEMA }, { client, timeoutMs: 9000 });
  assert.deepEqual([r.ok, r.json, r.via], [true, { entity: 'a grey wolf' }, 'forge']);
  const [tool, args, opts] = client.calls[0];
  assert.equal(tool, 'text_generate');
  assert.deepEqual(args, {
    instruction: 'Name the source.', input: 'describe wolf', schema: SCHEMA, model: 'writer', maxTokens: 64, temperature: 0.4,
  });
  assert.deepEqual(opts, { timeoutMs: 9000 });
});

test('a request for plain text gets text, not JSON', async () => {
  const client = fakeClient({ text: 'a grey wolf' });
  const r = await complete(null, REQ, { client });
  assert.deepEqual([r.ok, r.text, r.json], [true, 'a grey wolf', null]);
  assert.deepEqual(client.calls[0][1].schema.required, ['text']);
  assert.ok(client.calls[0][1].maxTokens > 64, 'room for the braces and the field name');
});

test('the token count stays inside what the service takes', async () => {
  for (const [asked, sent] of [[2, 16], [5000, 1000]]) {
    const client = fakeClient({ entity: 'x' });
    await complete(null, { ...REQ, jsonSchema: SCHEMA, maxTokens: asked }, { client }); // eslint-disable-line no-await-in-loop
    assert.equal(client.calls[0][1].maxTokens, sent);
  }
});

test('a service that is away reads as busy; a refusal and a bad answer do not', async () => {
  const away = await complete(null, REQ, { client: fakeClient(new ForgeError('unreachable', 'Forge Assets did not answer.')) });
  assert.deepEqual([away.ok, away.busy, away.error], [false, true, 'Forge Assets did not answer.']);
  const refused = await complete(null, REQ, { client: fakeClient(new ForgeError('tool_error', 'The schema is too long.')) });
  assert.deepEqual([refused.ok, refused.busy], [false, false]);
  const empty = await complete(null, REQ, { client: fakeClient(null) });
  assert.deepEqual([empty.ok, empty.busy], [false, false]);
});

test('a request longer than the service takes is refused before it is sent', async () => {
  const client = fakeClient({ text: 'x' });
  const r = await complete(null, { ...REQ, prompt: 'x'.repeat(12001) }, { client });
  assert.deepEqual([r.ok, r.busy, client.calls.length], [false, false, 0]);
});

test('without an address and a token it says so and does not throw', async () => {
  const r = await complete(null, REQ, { client: createForgeClient({}) });
  assert.equal(r.ok, false);
  assert.match(r.error, /not set up/);
});
