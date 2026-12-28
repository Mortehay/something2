// A drawn effect becomes a see-through one-frame strip.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { effectArgs, toEffectStrip } = require('../src/services/effectPicture.js');
const { readAtlas } = require('../src/services/effectSprites.js');
const { inspectPng } = require('../src/services/vfxSprite.js');

const drawing = (w, h, shapes) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 6, g: 4, b: 8 } } })
  .composite(shapes.map(([left, top, width, height, background]) => ({ input: { create: { width, height, channels: 3, background } }, left, top })))
  .png().toBuffer();
const at = async (png, x, y) => [...await sharp(png).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer()];

test('black turns see-through, a bright colour stays, a dim one becomes a faint bright one', async () => {
  const pic = await drawing(200, 200, [[50, 50, 50, 100, { r: 255, g: 128, b: 0 }], [100, 50, 50, 100, { r: 128, g: 64, b: 0 }]]);
  const { png, atlas } = await toEffectStrip(pic, { kind: 'aura', size: 64, blend: 'additive' });
  assert.equal(inspectPng(png).width, 64);
  assert.equal((await at(png, 16, 2))[3], 255);
  const dim = await at(png, 48, 32);
  assert.ok(dim[3] > 90 && dim[3] < 150, String(dim));
  assert.ok(dim[0] > 245, String(dim));
  assert.deepEqual([atlas.frames, atlas.loop, atlas.blend], [1, true, 'additive']);
});

test('a bolt starts at the left edge and a beam fills its 4:1 cell; both can be approved', async () => {
  const bolt = await toEffectStrip(await drawing(200, 200, [[90, 60, 20, 80, 'red']]), { kind: 'projectile', size: 96, blend: 'alpha' });
  assert.equal((await at(bolt.png, 2, 48))[3], 255);
  assert.equal((await at(bolt.png, 90, 48))[3], 0);
  const beam = await toEffectStrip(await drawing(400, 100, [[0, 40, 400, 20, 'red']]), { kind: 'beam', size: 96, blend: 'additive' });
  const { width, height } = await sharp(beam.png).metadata();
  assert.deepEqual([width, height], [384, 96]);
  assert.equal(readAtlas(bolt.atlas, { kind: 'projectile' }).tailPivot, true);
  assert.equal(readAtlas(beam.atlas, { kind: 'beam' }).tailPivot, true);
});

test('an empty picture is refused', async () => {
  await assert.rejects(toEffectStrip(await drawing(64, 64, []), { kind: 'burst', size: 64, blend: 'alpha' }), /empty/);
});

test('the request says what to draw, on black, with a numeric seed', () => {
  for (const kind of ['projectile', 'beam', 'burst', 'aura']) {
    const args = effectArgs({ kind, prompt: 'p'.repeat(1000), seed: '959603229' });
    assert.ok(args.prompt.startsWith('ppp') && args.prompt.length <= 2000 && /black/.test(args.prompt), kind);
    assert.strictEqual(args.seed, 959603229);
    assert.equal(args.transparent, false);
  }
});
