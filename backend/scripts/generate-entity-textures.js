#!/usr/bin/env node
// Draw one still picture for each entity type that has none, through forge-assets. Run via
// `make entities-generate`; generate-tile-textures.js is the same for tiles.
//
// An entity that already has a picture is left alone unless --force. MUST RUN INSIDE THE
// BACKEND CONTAINER: it writes to MinIO through the assetStore the API uses.

const path = require('path');
const dotenv = require('dotenv');
const { Pool } = require('pg');
const { createForgeImages } = require('../src/services/forgeImages.js');
const { objectArgs, forgeKind } = require('../src/services/forgePrompt.js');
const { seedFor } = require('../src/services/bulkImageRegeneration.js');
const { parseArgs } = require('./generate-tile-textures.js');

async function generateOne(pool, forgeImages, entity) {
  const seed = seedFor({ table: 'entity_types', name: entity.name });
  let key;
  try {
    ({ image_key: key } = await forgeImages.make({
      purpose: 'script', ref: `entity_types:${entity.name}`, label: entity.name, resumeOpenOnly: true,
      args: objectArgs({ phrase: entity.prompt, kind: forgeKind('entity', entity), seed }),
    }));
  } catch (err) {
    return { ok: false, error: err.message };
  }
  // What Approve does in the admin.
  await pool.query(
    `UPDATE entity_types SET image = $1, sprite = NULL, render_mode = 'static',
      updated_at = CURRENT_TIMESTAMP WHERE id = $2`,
    [key, entity.id],
  );
  return { ok: true, key };
}

async function generateEntityTextures(pool, args, forgeImages = createForgeImages({ pool })) {
  const { rows } = await pool.query(
    `SELECT id, name, prompt, render_mode, is_creature, is_playable, point_kind
       FROM entity_types ORDER BY is_creature, name`,
  );
  const entities = rows.filter((e) => (!args.only || args.only.includes(e.name))
    && !(args.objectsOnly && e.is_creature) && !(args.creaturesOnly && !e.is_creature));

  const stats = { drawn: 0, skipped: 0, failed: 0, noPrompt: 0 };
  console.log(`entities: ${entities.length}${args.dryRun ? '  [DRY RUN]' : ''}`);
  for (const entity of entities) {
    if (!entity.prompt || !entity.prompt.trim()) {
      console.log(`  ${entity.name}: SKIP (no prompt)`);
      stats.noPrompt += 1;
      continue;
    }
    if (entity.render_mode !== 'rect' && !args.force) {
      stats.skipped += 1;
      continue;
    }
    if (args.dryRun) {
      console.log(`  ${entity.name}: would draw`);
      stats.drawn += 1;
      continue;
    }
    const started = Date.now();
    const res = await generateOne(pool, forgeImages, entity); // eslint-disable-line no-await-in-loop
    if (res.ok) {
      console.log(`  ${entity.name}: ok (${((Date.now() - started) / 1000).toFixed(0)}s)`);
      stats.drawn += 1;
    } else {
      console.log(`  ${entity.name}: FAILED ${res.error}`);
      stats.failed += 1;
    }
  }
  return stats;
}

module.exports = { generateEntityTextures };

if (require.main === module) {
  const env = dotenv.config({ path: path.resolve(__dirname, '../../.env') }).parsed || {};
  const url = process.env.DATABASE_URL || env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL is not set'); process.exit(1); }
  const argv = process.argv.slice(2);
  const args = parseArgs(argv);
  args.objectsOnly = argv.includes('--objects-only');
  args.creaturesOnly = argv.includes('--creatures-only');
  const pool = new Pool({ connectionString: url });
  generateEntityTextures(pool, args)
    .then((s) => {
      console.log(`drawn ${s.drawn}, skipped ${s.skipped} already drawn, `
        + `${s.noPrompt} without a prompt, ${s.failed} failed`);
      if (s.failed) process.exitCode = 1;
    })
    .catch((e) => { console.error(e.message); process.exitCode = 1; })
    .finally(() => pool.end());
}
