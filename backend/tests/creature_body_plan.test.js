'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { BODY_PLANS, CLASSIFY_CHUNK, classify, parseAnswer } = require('../src/services/creatureBodyPlan.js');

const WOLF = { id: 1, name: 'Grey Wolf', prompt: 'a wolf' };
const ORC = { id: 2, name: 'Orc', prompt: 'an orc' };

const answer = (...pairs) => ({ creatures: pairs.map(([id, shape]) => ({ id, shape })) });

test('parseAnswer reads one shape per creature', () => {
  assert.deepEqual([...parseAnswer(answer([1, 'quadruped'], [2, 'humanoid']), [WOLF, ORC])], [[1, 'quadruped'], [2, 'humanoid']]);
  assert.deepEqual([...parseAnswer(answer([1, 'blob'], [2, 'multileg']), [WOLF, ORC])], [[1, 'blob'], [2, 'multileg']]);
});

test('an unknown shape, an unasked id, a missing entry or "undecided" stays unset', () => {
  assert.deepEqual([...parseAnswer(answer([1, 'hexapod'], [99, 'humanoid']), [WOLF, ORC])], []);
  assert.deepEqual([...parseAnswer(answer([1, 'undecided']), [WOLF, ORC])], []);
  assert.deepEqual([...parseAnswer(null, [WOLF, ORC])], []);
});

test('a full chunk fits in the longest answer the service gives', async () => {
  let sent;
  const many = Array.from({ length: CLASSIFY_CHUNK }, (_, i) => ({ id: 10000 + i, name: 'x', prompt: 'y' }));
  await classify({}, many, { complete: async (_db, req) => { sent = req; return { ok: true, json: answer() }; } });
  assert.ok(sent.maxTokens <= 1000, `${sent.maxTokens} tokens asked`);
  assert.deepEqual(sent.jsonSchema.properties.creatures.items.properties.shape.enum, [...BODY_PLANS, 'undecided']);
});

test('the prompt lets the model decline when the text names no body', async () => {
  let sent;
  await classify({}, [WOLF], { complete: async (_db, req) => { sent = req; return { ok: true, json: null }; } });
  assert.match(sent.system, /undecided/);
  assert.match(sent.system, /Size words/);
});

test('classify sends every creature and surfaces a busy provider', async () => {
  let sent;
  const got = await classify({}, [WOLF, ORC], {
    complete: async (_db, req) => { sent = req; return { ok: true, json: answer([1, 'quadruped'], [2, 'humanoid']) }; },
  });
  assert.equal(got.get(1), 'quadruped');
  assert.match(sent.prompt, /1: Grey Wolf - a wolf/);
  assert.match(sent.prompt, /2: Orc - an orc/);
  await assert.rejects(
    classify({}, [WOLF], { complete: async () => ({ ok: false, busy: true, error: 'held' }) }),
    (err) => err.busy === true && /held/.test(err.message),
  );
});

test('blob and multileg are body values beside the old ones', () => {
  assert.deepEqual(BODY_PLANS, ['humanoid', 'quadruped', 'other', 'blob', 'multileg']);
});

test('the prompt names blob and multileg bodies, and other no longer claims slimes or spiders', async () => {
  let sent;
  await classify({}, [WOLF], { complete: async (_db, req) => { sent = req; return { ok: true, json: null }; } });
  assert.match(sent.system, /^blob:.*slime/im);
  assert.match(sent.system, /^multileg:.*spider.*crab/im);
  const otherLine = sent.system.split('\n').find((l) => l.startsWith('other:'));
  assert.ok(otherLine);
  assert.doesNotMatch(otherLine, /slime|spider|insect/i);
});
