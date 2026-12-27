#!/usr/bin/env node
// Generate the tile textures that are missing, through forge-assets. Run via `make tiles-generate` (see the Makefile for the options).
//
// WHY THIS EXISTS. Texturing the catalog through the admin UI is 50 modals:
// open a tile, pick a biome, click Generate, wait, click
// Approve, close, repeat. Every one of those clicks is a chance to leave a
// tile on the wrong biome or none at all, and the result is a world
// where some tiles are drawn and some are flat colour with no record of which.
//
// This does the same work the UI does, in the same order, for the whole
// catalog:
//
//   1. BIOME -- if art_biome is empty, adopt a biome that actually lists this
//               tile in terrain_tiles (the UI's "Biome art context"). A tile
//               no biome claims keeps '' rather than borrowing a palette that
//               has nothing to do with it.
//   2. DRAW  -- generate with the chosen concept and store
//               the result, then point the catalog row at it, which is what
//               the Approve button does.
//
// IDEMPOTENT BY DEFAULT: a tile that already has a texture is left alone, so a
// re-run only fills gaps. --force redraws everything.
//
// MUST RUN INSIDE THE BACKEND CONTAINER. It writes to MinIO through the same
// assetStore the API uses, so it needs that container's MINIO_* environment.
// The Makefile target already does this; running it on the host will fail to
// reach the object store even with a working DATABASE_URL.

const path = require('path');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const { createForgeImages } = require('../src/services/forgeImages.js');
const { tileArgs } = require('../src/services/forgePrompt.js');
const { seedFor } = require('../src/services/bulkImageRegeneration.js');

function parseArgs(argv) {
  const args = { force: false, biome: true, only: null, dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--force') args.force = true;
    else if (a === '--no-biome') args.biome = false;
    else if (a === '--dry-run') args.dryRun = true;
    else if (a === '--only') { args.only = argv[i + 1].split(',').map((s) => s.trim()).filter(Boolean); i += 1; }
  }
  return args;
}

// The biome art context a tile should adopt when it has none.
//
// Deterministic on purpose -- lowest biome id wins, not "whichever row the
// planner happened to return first". Re-running this script must not silently
// re-style a tile because an unrelated biome was added.
function pickBiome(tileName, biomes) {
  const claiming = biomes
    .filter((b) => Array.isArray(b.terrain_tiles) && b.terrain_tiles.includes(tileName))
    .sort((a, b) => a.id - b.id);
  return claiming[0] || null;
}

async function generateOne(pool, forgeImages, tile, biome) {
  let key;
  try {
    ({ image_key: key } = await forgeImages.make({
      purpose: 'script', ref: `tile_types:${tile.name}`, label: tile.name, resumeOpenOnly: true,
      args: tileArgs({ base: tile.prompt, biome, seed: seedFor({ table: 'tile_types', name: tile.name }) }),
    }));
  } catch (err) {
    return { ok: false, error: err.message };
  }

  // The same write POST /api/tile-types/:id/image performs on Approve --
  // including clearing `sprite`, so a tile that was animated does not keep a
  // stale atlas beside its new still.
  await pool.query(
    `UPDATE tile_types SET image = $1, sprite = NULL, render_mode = 'image',
      updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
    [key, tile.id],
  );
  return { ok: true, key };
}

async function generateTileTextures(pool, args, forgeImages = createForgeImages({ pool })) {
  const [tilesR, biomesR] = await Promise.all([
    pool.query(`SELECT id, name, prompt, render_mode, art_biome FROM tile_types ORDER BY name`),
    pool.query(`SELECT id, name, terrain_tiles, palette, art_style, exclusions FROM biomes ORDER BY id`),
  ]);
  const biomes = biomesR.rows;
  const tiles = args.only
    ? tilesR.rows.filter((t) => args.only.includes(t.name))
    : tilesR.rows;

  const stats = { biomed: 0, drawn: 0, skipped: 0, failed: 0, noPrompt: 0 };
  console.log(`tiles: ${tiles.length}`
    + `${args.dryRun ? '  [DRY RUN]' : ''}`);

  for (const tile of tiles) {
    // --no-biome draws the bare material with no palette steering. Some
    // subjects are actively hurt by their biome's art_style: "abandoned deep
    // foundry fantasy" pushes a floor-plate prompt toward drawing the
    // foundry's machinery instead of its floor.
    let biome = args.biome ? (biomes.find((b) => b.name === tile.art_biome) || null) : null;
    if (!biome && args.biome) {
      biome = pickBiome(tile.name, biomes);
      if (biome && !args.dryRun) {
        await pool.query('UPDATE tile_types SET art_biome = $1 WHERE id = $2', [biome.name, tile.id]);
        stats.biomed += 1;
      }
    }

    // A tile with no prompt cannot be drawn, and a blank prompt would produce
    // a plausible-looking picture of nothing. Report it instead.
    if (!tile.prompt || !tile.prompt.trim()) {
      console.log(`  ${tile.name}: SKIP (no prompt)`);
      stats.noPrompt += 1;
      continue;
    }
    if (tile.render_mode !== 'color' && !args.force) {
      stats.skipped += 1;
      continue;
    }
    if (args.dryRun) {
      console.log(`  ${tile.name}: would draw${biome ? ` [${biome.name}]` : ''}`);
      stats.drawn += 1;
      continue;
    }

    const started = Date.now();
    const r = await generateOne(pool, forgeImages, tile, biome);
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    if (r.ok) {
      console.log(`  ${tile.name}: ok (${secs}s)${biome ? ` [${biome.name}]` : ''}`);
      stats.drawn += 1;
    } else {
      // Keep going. One unreachable moment on somebody's desktop should not
      // cost the other 49 tiles their run.
      console.log(`  ${tile.name}: FAILED ${r.error}`);
      stats.failed += 1;
    }
  }
  return stats;
}

module.exports = { generateTileTextures, pickBiome, parseArgs };

if (require.main === module) {
  const env = dotenv.config({ path: path.resolve(__dirname, '../../.env') }).parsed || {};
  const url = process.env.DATABASE_URL || env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
  const args = parseArgs(process.argv.slice(2));
  const pool = new Pool({ connectionString: url });
  generateTileTextures(pool, args)
    .then((s) => {
      console.log(`biome set on ${s.biomed}, drawn ${s.drawn}, `
        + `skipped ${s.skipped} already textured, ${s.noPrompt} without a prompt, ${s.failed} failed`);
      if (s.failed) process.exitCode = 1;
    })
    .catch((e) => { console.error(e.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
