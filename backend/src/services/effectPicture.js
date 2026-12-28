// One effect as a still picture: what to ask forge-assets for, and how the answer becomes the
// one-frame strip the game draws. The game's own code moves, turns, grows and fades it.
//
// The picture is asked for on black, and its brightness becomes its opacity. Cutting the
// background away instead would leave a hard edge around the glow.
const sharp = require('sharp');

const DRAWN_PX = 1024;
const BEAM_PX = [2048, 512];
// Darker than this is background, however uneven the black came out.
const BLACK = 16;

const SHAPES = Object.freeze({
  projectile: 'one single flying magic bolt, seen from the side, bright head at the right, tail tapering off to the left',
  beam: 'one single straight horizontal beam of energy crossing the whole picture from the left edge to the right edge',
  burst: 'one single burst of energy spreading from the centre in every direction',
  aura: 'one single round ring of energy, open in the middle',
});
const ON_BLACK = 'the effect alone, centred, glowing, on a completely black empty background';
const AVOID = 'people, creatures, hands, weapons, scenery, ground, frame, letters, words';

function effectArgs({ kind, prompt, seed }) {
  const [width, height] = kind === 'beam' ? BEAM_PX : [DRAWN_PX, DRAWN_PX];
  // A bigint column comes back from the database as a string.
  return {
    kind: 'icon', prompt: `${prompt}, ${SHAPES[kind]}, ${ON_BLACK}`, avoid: AVOID,
    width, height, transparent: false, count: 1, seed: Number(seed),
  };
}

async function toEffectStrip(picture, { kind, size, blend }) {
  const { data, info } = await sharp(picture).removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const out = Buffer.alloc(info.width * info.height * 4);
  for (let from = 0, to = 0; from < data.length; from += info.channels, to += 4) {
    const light = Math.max(data[from], data[from + 1], data[from + 2]);
    if (light <= BLACK) continue;
    for (let c = 0; c < 3; c += 1) out[to + c] = Math.round((data[from + c] * 255) / light);
    out[to + 3] = Math.round(((light - BLACK) * 255) / (255 - BLACK));
  }
  const cut = await sharp(out, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  let art;
  try {
    // A beam keeps its full length; everything else fills its cell.
    art = await sharp(cut).trim({ background: { r: 0, g: 0, b: 0, alpha: 0 }, threshold: 8 }).png().toBuffer();
  } catch (_) {
    throw new Error('The picture is empty: nothing in it is brighter than the background.');
  }
  if ((await sharp(art).stats()).channels[3].max === 0) throw new Error('The picture is empty: nothing in it is brighter than the background.');
  const cell = { w: kind === 'beam' ? size * 4 : size, h: size };
  const tail = kind === 'projectile' || kind === 'beam';
  const png = await sharp(art).resize(cell.w, cell.h, {
    fit: kind === 'beam' ? 'fill' : 'contain', position: tail ? 'left' : 'centre', background: { r: 0, g: 0, b: 0, alpha: 0 },
  }).png().toBuffer();
  const atlas = { frames: 1, cell, blend, loop: kind !== 'burst', pivot: tail ? { x: 0, y: 0.5 } : { x: 0.5, y: 0.5 } };
  return { png, atlas };
}

module.exports = { effectArgs, toEffectStrip };
