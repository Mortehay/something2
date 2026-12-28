// Packs forge-assets animation strips into one sheet in the game's format.
//
// A strip is one row of 8 square frames, all drawn from the same approved view. The game
// scales a figure by its body, so the body is drawn `bodyPx` tall in every cell and the
// manifest says where it is (`body`); weapons and wings may stick out of it.
const sharp = require('sharp');

const STRIP_FRAMES = 8;
const PER_ROW = 8;
// Our side rows face screen-left, so they come from the service's west views.
const DIRECTIONS = Object.freeze([['s', 'S'], ['e', 'SW'], ['n', 'NW']]);
// idle is the stance every animation starts from; three frames are enough for a flinch.
const FLINCH = [1, 3, 5];
const ALL = Array.from({ length: STRIP_FRAMES }, (_, i) => i);
const ROWS = Object.freeze({
  walk: { from: ['move'], frames: ALL },
  attack: { from: ['close-attack', 'distant-attack'], frames: ALL },
  cast: { from: ['spell'], frames: ALL },
  damage: { from: ['damage'], frames: FLINCH },
  death: { from: ['death'], frames: ALL, once: true },
});
const SOLID = 128;
const MARGIN = 2;

class SheetError extends Error {}

async function readStrip(buffer, label) {
  let image;
  try {
    image = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  } catch (_) {
    throw new SheetError(`${label} could not be read.`);
  }
  const { data, info } = image;
  if (info.width !== info.height * STRIP_FRAMES) throw new SheetError(`${label} is not a row of ${STRIP_FRAMES} square frames.`);
  return { data, size: info.height, width: info.width };
}

// The pixels of frame `i` that are more than `alpha` opaque: [left, top, right, bottom), or
// null. `from`/`to` limit the search to some columns of the frame.
function bounds(strip, i, alpha, from = 0, to = strip.size) {
  let box = null;
  for (let y = 0; y < strip.size; y += 1) {
    for (let x = from; x < to; x += 1) {
      if (strip.data[(y * strip.width + i * strip.size + x) * 4 + 3] <= alpha) continue;
      if (!box) box = [x, y, x + 1, y + 1];
      else { box[0] = Math.min(box[0], x); box[2] = Math.max(box[2], x + 1); box[3] = y + 1; }
    }
  }
  return box;
}

// Where the figure's head and feet are. The head is looked for in the middle columns only, so
// a staff held up at the side does not count as height.
function standing(strip, label) {
  const all = bounds(strip, 0, 0);
  const middle = bounds(strip, 0, SOLID, Math.floor(strip.size * 0.44), Math.ceil(strip.size * 0.56));
  if (!all || !middle) throw new SheetError(`${label} has no figure in the middle of its first frame.`);
  return { head: middle[1], feet: all[3] };
}

function frameImage(strip, i, area, cell) {
  const [left, top, width, height] = area;
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = top + y;
    if (sy < 0 || sy >= strip.size) continue;
    const x0 = Math.max(0, -left);
    const x1 = Math.min(width, strip.size - left);
    if (x1 <= x0) continue;
    const start = (sy * strip.width + i * strip.size + left + x0) * 4;
    strip.data.copy(out, (y * width + x0) * 4, start, start + (x1 - x0) * 4);
  }
  return sharp(out, { raw: { width, height, channels: 4 } }).resize(cell[0], cell[1], { fit: 'fill' }).png().toBuffer();
}

// strips: { action: { S, SW, NW } } with the service's action names, each a PNG buffer.
// Every action must have all three directions. -> { png, manifest }
async function packSheet(strips, { bodyPx }) {
  const rows = [];
  for (const [action, spec] of Object.entries(ROWS)) {
    const from = spec.from.find((a) => strips[a]);
    if (!from) continue;
    for (const [direction, view] of DIRECTIONS) {
      if (!strips[from][view]) throw new SheetError(`${from} has no ${view} animation.`);
      // eslint-disable-next-line no-await-in-loop
      const strip = await readStrip(strips[from][view], `The ${from} ${view} animation`);
      rows.push({ action, direction, strip, frames: spec.frames, once: spec.once === true });
    }
  }
  if (!rows.length) throw new SheetError('There are no animations to pack.');
  const stance = rows.filter((r) => r.action === (rows.some((x) => x.action === 'damage') ? 'damage' : rows[0].action));
  rows.unshift(...stance.map((r) => ({ ...r, action: 'idle', frames: [0], once: false })));
  const size = rows[0].strip.size;
  if (rows.some((r) => r.strip.size !== size)) throw new SheetError('The animations have different frame sizes.');

  const stood = stance.map((r) => standing(r.strip, `The ${r.direction} view`));
  const head = Math.min(...stood.map((s) => s.head));
  const feet = Math.round(stood.reduce((sum, s) => sum + s.feet, 0) / stood.length);
  const scale = bodyPx / (feet - head);

  let [reach, above, below] = [0, 0, 0];
  for (const r of rows) {
    for (const i of r.frames) {
      const b = bounds(r.strip, i, 0);
      if (!b) throw new SheetError(`Frame ${i + 1} of ${r.action} ${r.direction} is empty.`);
      reach = Math.max(reach, size / 2 - b[0], b[2] - size / 2);
      above = Math.max(above, head - b[1]);
      below = Math.max(below, b[3] - feet);
    }
  }
  const pad = Math.ceil(MARGIN / scale);
  const half = Math.ceil(Math.min(reach, size / 2)) + pad;
  const top = head - above - pad;
  const area = [Math.floor(size / 2) - half, top, 2 * half, feet + below + pad - top];
  const cell = [Math.round(area[2] * scale), Math.round(area[3] * scale)];
  const bodyTop = Math.round((head - top) * scale);

  const manifest = {
    version: 1, sheet: 'sheet.png', engine: 'forge-assets', cell, body: { top: bodyTop, bottom: bodyTop + bodyPx },
    actions: [...new Set(rows.map((r) => r.action))], frames_per_action: PER_ROW, rows: [], frames: {},
  };
  const layers = [];
  for (const [row, r] of rows.entries()) {
    manifest.rows.push({ row, action: r.action, direction: r.direction, frames: r.frames.length, ...(r.once && { play: 'once' }) });
    for (const [n, i] of r.frames.entries()) {
      const at = [n * cell[0], row * cell[1]];
      manifest.frames[`${r.action}/${r.direction}/${n}`] = [...at, ...cell];
      // eslint-disable-next-line no-await-in-loop
      layers.push({ input: await frameImage(r.strip, i, area, cell), left: at[0], top: at[1] });
    }
  }
  const png = await sharp({
    create: { width: PER_ROW * cell[0], height: rows.length * cell[1], channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite(layers).png({ palette: false }).toBuffer();
  return { png, manifest };
}

module.exports = { packSheet, SheetError, DIRECTIONS, STRIP_FRAMES };
