// Why an art job failed, and what the admin should do about it.
const test = require('node:test');
const assert = require('node:assert');
const { classify, groupFailures, KINDS } = require('../src/services/artFailures.js');

const AWAY = 'Forge Assets did not answer. Is the asset computer on?';
const TOKEN = 'Forge Assets refused our token. Check FORGE_ASSETS_TOKEN.';
const CUT_OFF = 'Forge Assets found a problem in the picture: The subject is cut off.';
const SQUARE = 'The picture is only 24.6% transparent; the background was not removed, so it would show as a square.';

test('trouble with the service is retryable; a rejected token also says where to fix it', () => {
  assert.deepEqual([classify(AWAY).kind, classify(AWAY).retryable, classify(AWAY).action], [KINDS.UNREACHABLE, true, 'requeue']);
  const auth = classify(TOKEN);
  assert.deepEqual([auth.kind, auth.retryable, auth.action], [KINDS.AUTH, true, 'fix_config']);
  assert.match(auth.detail, /FORGE_ASSETS_TOKEN/);
});

test('a bad picture needs a new seed: the same one draws the same picture', () => {
  for (const [err, kind] of [[CUT_OFF, KINDS.CONTENT_CHECK], [SQUARE, KINDS.CONTENT_UNKEYED]]) {
    const c = classify(err);
    assert.deepEqual([c.kind, c.retryable, c.action], [kind, false, 'reseed'], err);
  }
});

test('an unknown or missing reason never blocks a retry', () => {
  for (const e of ['something new', 'claimed but never resolved; worker presumed lost', null, undefined, '']) {
    assert.deepEqual([classify(e).kind, classify(e).retryable], [KINDS.UNKNOWN, true]);
  }
});

test('failures are grouped by cause, the ones needing a decision first', () => {
  const row = (key, last_error) => ({ subject_kind: 'item', subject_key: key, last_error });
  const groups = groupFailures([row('a', AWAY), row('b', SQUARE), row('c', AWAY)]);
  assert.deepEqual(groups.map((g) => [g.kind, g.count, g.subjects.map((s) => s.key)]),
    [[KINDS.CONTENT_UNKEYED, 1, ['b']], [KINDS.UNREACHABLE, 2, ['a', 'c']]]);
  assert.equal(groups[0].example, SQUARE);
  assert.deepEqual([groupFailures([]), groupFailures(null)], [[], []]);
});
