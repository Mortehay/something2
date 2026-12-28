// Packing animation strips: rows, directions, the body's size and place, and what is refused.
const test = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { packSheet, SheetError } = require('../src/services/forgeSpriteSheet.js');

const S = 60;
// A strip of 8 frames. `figure(i)` -> [left, top, width, height] of a solid block in frame i.
async function strip(color, figure = () => [25, 10, 10, 40]) {
  const layers = [];
  for (let i = 0; i < 8; i += 1) {
    for (const [l, t, width, height] of [figure(i)].flat(0).map((f) => (Array.isArray(f[0]) ? f : [f])).flat()) {
      layers.push({ input: { create: { width, height, channels: 4, background: color } }, left: i * S + l, top: t });
    }
  }
  return sharp({ create: { width: 8 * S, height: S, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(layers).png().toBuffer();
}
const RED = { r: 255, g: 0, b: 0, alpha: 1 };
const GREEN = { r: 0, g: 255, b: 0, alpha: 1 };
const BLUE = { r: 0, g: 0, b: 255, alpha: 1 };
const views = async (figure) => ({ S: await strip(RED, figure), SW: await strip(GREEN, figure), NW: await strip(BLUE, figure) });

async function pixel(png, [x, y, w, h], at = [0.5, 0.5]) {
  const { data } = await sharp(png).extract({ left: Math.floor(x + w * at[0]), top: Math.floor(y + h * at[1]), width: 1, height: 1 })
    .ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data];
}

test('every action gets a row per direction, and side rows come from the west views', async () => {
  const { png, manifest } = await packSheet({ move: await views(), damage: await views(), death: await views() }, { bodyPx: 40 });
  assert.deepEqual(manifest.actions, ['idle', 'walk', 'damage', 'death']);
  assert.deepEqual(manifest.rows.map((r) => `${r.action}/${r.direction}/${r.frames}`), [
    'idle/s/1', 'idle/e/1', 'idle/n/1', 'walk/s/8', 'walk/e/8', 'walk/n/8',
    'damage/s/3', 'damage/e/3', 'damage/n/3', 'death/s/8', 'death/e/8', 'death/n/8',
  ]);
  assert.deepEqual(manifest.rows.filter((r) => r.play === 'once').map((r) => r.action), ['death', 'death', 'death']);
  const body = async (key) => (await pixel(png, manifest.frames[key])).slice(0, 3);
  assert.deepEqual(await body('walk/s/3'), [255, 0, 0]);
  assert.deepEqual(await body('walk/e/3'), [0, 255, 0]);
  assert.deepEqual(await body('walk/n/3'), [0, 0, 255]);
  const { width, height } = await sharp(png).metadata();
  for (const [x, y, w, h] of Object.values(manifest.frames)) assert.ok(x + w <= width && y + h <= height);
});

test('the body has the asked height in every cell, whatever sticks out of it', async () => {
  // 40 px tall figure; in the attack an arm-long block reaches up and to the side.
  const attack = await views((i) => (i === 4 ? [[25, 10, 10, 40], [40, 2, 15, 6]] : [25, 10, 10, 40]));
  const { png, manifest } = await packSheet({ 'close-attack': attack, damage: await views() }, { bodyPx: 80 });
  assert.equal(manifest.body.bottom - manifest.body.top, 80);
  assert.ok(manifest.body.top >= 16, 'room above the head for the raised weapon');
  assert.ok(manifest.cell[1] >= manifest.body.bottom);
  const [x, y, w] = manifest.frames['idle/s/0'];
  const column = async (row) => (await pixel(png, [x, y + row, w, 1]))[3];
  assert.ok(await column(manifest.body.top + 3) > 200, 'the head is at the top of the body');
  assert.ok(await column(manifest.body.bottom - 3) > 200, 'the feet are at its bottom');
  assert.equal(await column(manifest.body.top - 4), 0);
});

test('a staff held up at the side does not make the figure shorter', async () => {
  const withStaff = await views(() => [[25, 20, 10, 30], [45, 2, 3, 48]]);
  const { manifest } = await packSheet({ damage: withStaff }, { bodyPx: 60 });
  assert.equal(manifest.body.bottom - manifest.body.top, 60);
  assert.ok(manifest.body.top > 30, 'the staff is above the body, not part of it');
});

test('an archer attacks with the distant attack', async () => {
  const { manifest } = await packSheet({ 'distant-attack': await views() }, { bodyPx: 40 });
  assert.deepEqual(manifest.actions, ['idle', 'attack']);
});

test('a missing direction, an empty frame and a file that is no strip are refused with a reason', async () => {
  const all = await views();
  await assert.rejects(packSheet({ move: { S: all.S, SW: all.SW } }, { bodyPx: 40 }), (e) => e instanceof SheetError && /NW/.test(e.message));
  await assert.rejects(packSheet({ move: { ...all, S: Buffer.from('x') } }, { bodyPx: 40 }), SheetError);
  const square = await sharp({ create: { width: S, height: S, channels: 4, background: RED } }).png().toBuffer();
  await assert.rejects(packSheet({ move: { ...all, S: square } }, { bodyPx: 40 }), /8 square frames/);
  await assert.rejects(packSheet({}, { bodyPx: 40 }), /no animations/);
});
