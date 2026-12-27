const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { Pool } = require('pg');
const { withSeedSyncLock, cleanupSx, makeTempSyncDir } = require('./helpers/seedSyncTest.js');

const DB_URL = process.env.TEST_DATABASE_URL
  || process.env.DATABASE_URL
  || 'postgres://user:password@localhost:15432/game_db';

const { getGroup, tableSpecs } = require('../src/services/seedSync/registry.js');
const { exportGroup, fileFor } = require('../src/services/seedSync/exportGroup.js');
const { diffGroup } = require('../src/services/seedSync/diffGroup.js');
const { previewSeed, applySeed } = require('../src/services/seedSync/applySeed.js');
const { stableStringify } = require('../src/services/seedSync/canonical.js');
const { encodeRGBA } = require('../src/services/pngTrim.js');
const { spriteFieldsError } = require('../src/services/vfxSprite.js');

// SOMET-640 plan 3 Task 4: the real Art and Audio groups on the scratch DB,
// with a fake object store and temp sync / assets roots. Fixture rows are
// sx_aa*; the real groups' baselines are snapshotted and restored exactly and
// their runs deleted by watermark (seed_sync_groups_roundtrip_db pattern).
const BINARY = ['art', 'audio'];
const BUCKET = 'sxb';

const baselinesOf = async (pool) => (await pool.query(
  `SELECT group_id, sync_uuid::text AS sync_uuid, hash FROM seed_row_hashes
    WHERE group_id = ANY($1::text[]) ORDER BY group_id, sync_uuid`, [BINARY])).rows;

async function restoreBaselines(pool, snapshot) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM seed_row_hashes WHERE group_id = ANY($1::text[])', [BINARY]);
    if (snapshot.length) {
      await client.query(
        `INSERT INTO seed_row_hashes (group_id, sync_uuid, hash)
         SELECT * FROM unnest($1::text[], $2::uuid[], $3::text[])`,
        [snapshot.map((r) => r.group_id), snapshot.map((r) => r.sync_uuid), snapshot.map((r) => r.hash)]);
    }
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

const cleanupCache = (pool) => pool.query("DELETE FROM seed_asset_hashes WHERE object_key LIKE 'sx%'");

function dbTest(name, body) {
  test(name, async (t) => {
    if (!process.env.TEST_DATABASE_URL) {
      const msg = 'TEST_DATABASE_URL not set -- skipping to avoid mutating a real database (seed_sync art/audio)';
      if (process.env.CI) assert.fail(msg);
      t.skip(msg);
      return;
    }
    const dir = makeTempSyncDir();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-art-audio-'));
    const prev = { dir: process.env.SEED_SYNC_DIR, root: process.env.SEED_ASSETS_ROOT };
    process.env.SEED_SYNC_DIR = dir;
    process.env.SEED_ASSETS_ROOT = root;
    const pool = new Pool({ connectionString: DB_URL, max: 4, connectionTimeoutMillis: 3000 });
    t.after(async () => {
      for (const [k, v] of [['SEED_SYNC_DIR', prev.dir], ['SEED_ASSETS_ROOT', prev.root]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(root, { recursive: true, force: true });
      await pool.end().catch(() => {});
    });
    await withSeedSyncLock(pool, async () => {
      await cleanupSx(pool);
      await cleanupCache(pool);
      const snapshot = await baselinesOf(pool);
      const watermark = (await pool.query('SELECT coalesce(max(id), 0)::int AS m FROM seed_export_runs')).rows[0].m;
      let failure = null;
      try { await body(t, pool, { root, store: fakeStore() }); } catch (e) { failure = e; } finally {
        await cleanupSx(pool).catch(() => {});
        await cleanupCache(pool).catch(() => {});
        await pool.query('DELETE FROM seed_export_runs WHERE id > $1 AND group_id = ANY($2::text[])', [watermark, BINARY])
          .catch(() => {});
        await restoreBaselines(pool, snapshot);
      }
      if (failure) throw failure;
      assert.deepStrictEqual(await baselinesOf(pool), snapshot, 'real baselines restored exactly');
    });
  });
}

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
function png(w, h, rgba) {
  const px = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) px.set(rgba, i * 4);
  return encodeRGBA(w, h, px);
}
const pngSize = (buf) => ({ w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });

const TILE = png(8, 8, [10, 200, 10, 255]);
const ATLAS = png(16, 8, [200, 10, 10, 255]);
const MANIFEST = Buffer.from('{"frames":{"idle":2}}\n');
const ICON = png(512, 512, [10, 10, 200, 255]);
const SKILL = png(300, 200, [120, 120, 0, 255]);
const LOOK = png(6, 6, [0, 120, 120, 255]);
const LOOK_ATLAS = png(12, 6, [0, 60, 120, 255]);
const LOOK_MANIFEST = Buffer.from('{"frames":{"idle":3}}\n');
// Effect strips (Task 7): one row of equal frames, never resampled on export.
const FX = png(32, 8, [250, 120, 0, 255]);
const AURA = png(64, 8, [90, 0, 200, 128]);
const HIT = Buffer.from('OggS sx hit');
const THEME = Buffer.from('OggS sx theme');
const SPRITE = { atlas_key: 'sx/atlas.png', manifest_key: 'sx/man.json', static_frame: 0, frames: { idle: 2 } };
const SOURCE = {
  'sx/tile.png': TILE, 'sx/atlas.png': ATLAS, 'sx/man.json': MANIFEST, 'sx/icon.png': ICON, 'sx/skill.png': SKILL,
  'sx/fx.png': FX, 'sx/aura.png': AURA,
  'sx/look.png': LOOK, 'sx/look_atlas.png': LOOK_ATLAS, 'sx/look_man.json': LOOK_MANIFEST, 'sx/hit.ogg': HIT, 'sx/theme.webm': THEME,
};

// Fake object store (art_seed_policy.test.js pattern).
function fakeStore(initial = SOURCE) {
  const objects = new Map(Object.entries(initial));
  const store = {
    objects,
    gets: 0,
    puts: [],
    BUCKET: () => BUCKET,
    async ensureBucket() {},
    async getObjectStream(key) {
      store.gets += 1;
      if (!objects.has(key)) {
        const e = new Error(`The specified key does not exist: ${key}`);
        e.code = 'NoSuchKey';
        throw e;
      }
      return Readable.from([objects.get(key)]);
    },
    async putObject(key, buffer, contentType) {
      store.puts.push({ key, buffer, contentType });
      objects.set(key, buffer);
      return key;
    },
    async objectExists(key) { return objects.has(key); },
  };
  return store;
}

const one = async (pool, sql, params) => (await pool.query(sql, params)).rows[0];
const readDoc = (groupId) => JSON.parse(fs.readFileSync(fileFor(groupId), 'utf8'));
function writeDoc(groupId, doc) {
  for (const [tbl, rows] of Object.entries(doc.tables)) doc.header.row_counts[tbl] = rows.length;
  fs.writeFileSync(fileFor(groupId), `${stableStringify(doc)}\n`);
}

// Owner rows (data groups) of the art slices, with their art columns at the
// defaults a data-group seed leaves them: what a fresh PC has.
async function makeOwners(pool, uuids = {}) {
  const ins = async (sql, key, params) => (await one(pool, sql, [uuids[key] || null, ...params])).sync_uuid;
  return {
    tile: await ins(`INSERT INTO tile_types (name, color, sync_uuid) VALUES ('sx_aa_tile', '#111111', coalesce($1, gen_random_uuid()))
      RETURNING sync_uuid`, 'tile', []),
    ent: await ins(`INSERT INTO entity_types (name, color, sync_uuid) VALUES ('sx_aa_ent', '#222222', coalesce($1, gen_random_uuid()))
      RETURNING sync_uuid`, 'ent', []),
    item: await ins(`INSERT INTO item_types (name, category, damage, cooldown, sync_uuid)
      VALUES ('sx_aa_item', 'currency', 0, 0, coalesce($1, gen_random_uuid())) RETURNING sync_uuid`, 'item', []),
    fx: await ins(`INSERT INTO vfx_effects (name, shape, sync_uuid) VALUES ('sx_aa_fx', 'bolt', coalesce($1, gen_random_uuid()))
      RETURNING sync_uuid`, 'fx', []),
    aura: await ins(`INSERT INTO aura_effects (name, radius, sync_uuid) VALUES ('sx_aa_aura', 100, coalesce($1, gen_random_uuid()))
      RETURNING sync_uuid`, 'aura', []),
  };
}

// The whole fixture: slice art on the owners, every art table, two bound
// clips (binding + prompt) and one unbound clip.
async function seedFixture(pool) {
  const owners = await makeOwners(pool);
  await pool.query("UPDATE tile_types SET image = 'sx/tile.png', render_mode = 'image' WHERE name = 'sx_aa_tile'");
  await pool.query(`UPDATE entity_types SET sprite = $1, render_mode = 'animated', display_width = 48, display_height = 64,
    prompt = 'sx a walking test' WHERE name = 'sx_aa_ent'`, [JSON.stringify(SPRITE)]);
  await pool.query("UPDATE item_types SET icon = 'sx/icon.png' WHERE name = 'sx_aa_item'");
  await pool.query(`UPDATE vfx_effects SET sprite_image = 'sx/fx.png', sprite_frames = 4, sprite_additive = true,
    sprite_loop = true, sprite_fps = 12, sprite_stretch = true WHERE name = 'sx_aa_fx'`);
  await pool.query(`UPDATE aura_effects SET sprite_image = 'sx/aura.png', sprite_frames = 8, sprite_fps = 10
    WHERE name = 'sx_aa_aura'`);
  await pool.query("INSERT INTO catalog_art (subject_kind, subject_key, image) VALUES ('skill', 'sx_aa_skill', 'sx/skill.png')");
  // Two versions: only the active one travels; both share one sync_uuid.
  await pool.query(`INSERT INTO art_prompt_descriptions (subject_kind, subject_key, text, model)
    VALUES ('item', 'sx_aa_item', 'sx first take', 'm1')`);
  await pool.query("UPDATE art_prompt_descriptions SET active = false WHERE subject_key = 'sx_aa_item'");
  await pool.query(`INSERT INTO art_prompt_descriptions (subject_kind, subject_key, text, model)
    VALUES ('item', 'sx_aa_item', 'sx second take', 'm2')`);
  await pool.query(`INSERT INTO art_prompt_descriptions (subject_kind, subject_key, text, model, origin) VALUES
    ('vfx', 'sx_aa_fx', 'sx swirling ember dart', 'm1', 'sprite'),
    ('aura', 'sx_aa_aura', 'sx slow gold halo', NULL, 'sprite'),
    ('entity', 'sx_aa_ent', 'sx shaggy wolf', 'm2', 'sprite')`);
  await pool.query(`INSERT INTO art_prompt_notes (subject_kind, subject_key, kind, note, region)
    VALUES ('item', 'sx_aa_item', 'avoid', 'sx no red', '{"x":1,"y":2}'::jsonb)`);
  await pool.query(`INSERT INTO character_appearances (entity_type_id, variant, label, image, sprite, render_mode)
    SELECT id, 1, 'sx look', 'sx/look.png', $1::jsonb, 'static' FROM entity_types WHERE name = 'sx_aa_ent'`,
  [JSON.stringify({ atlas_key: 'sx/look_atlas.png', manifest_key: 'sx/look_man.json', static_frame: 0, frames: { idle: 3 } })]);
  const clip = async (kind, label, key, bytes) => (await one(pool,
    `INSERT INTO audio_clips (kind, label, storage_key, bytes, duration_ms, source, sha1)
     VALUES ($1, $2, $3, $4, 1200, 'generated', $5) RETURNING id`,
    [kind, label, key, bytes ? bytes.length : 1, bytes ? sha1(bytes) : sha1(Buffer.from(label))])).id;
  const hit = await clip('sfx', 'sx_aa_hit', 'sx/hit.ogg', HIT);
  const theme = await clip('music', 'sx_aa_theme', 'sx/theme.webm', THEME);
  await clip('sfx', 'sx_aa_loose', 'sx/loose.ogg', null); // unbound: never exported (not even in the store)
  await pool.query(`INSERT INTO audio_bindings (subject_kind, subject_key, slot, clip_id, volume) VALUES
    ('entity', 'sx_aa_ent', 'hit', $1, 0.5), ('world', 'sx_aa_world', 'music', $2, 1)`, [hit, theme]);
  await pool.query(`INSERT INTO audio_prompts (subject_kind, subject_key, slot, text, style)
    VALUES ('entity', 'sx_aa_ent', 'hit', 'sx a thud', 'dry')`);
  return owners;
}

// Repo files every asset value of `doc` references.
function filesOf(groupId, doc) {
  const out = new Set();
  for (const spec of tableSpecs(getGroup(groupId))) {
    for (const row of doc.tables[spec.table]) {
      for (const col of Object.keys(spec.assets || {})) {
        const v = row[col];
        if (!v || typeof v !== 'object') continue;
        if (v.file) out.add(v.file);
        for (const k of ['atlas', 'manifest']) if (v[k] && v[k].file) out.add(v[k].file);
      }
    }
  }
  return [...out].sort();
}

// Take git for every listed row (each must allow it).
async function seedAllGit(pool, groupId, store) {
  const p = await previewSeed(pool, groupId);
  const decisions = {};
  for (const r of p.rows) {
    // Every git file is on disk and matches: nothing blocked, git offered.
    assert.strictEqual(r.blockedReason, null, `${groupId} ${r.table} ${r.key} ${r.kind}`);
    assert.ok(r.allowedDecisions.includes('git'), `${groupId} ${r.table} ${r.key} ${r.kind}`);
    decisions[r.syncUuid] = 'git';
  }
  return { preview: p, result: await applySeed(pool, groupId, decisions, { signature: p.signature, store }) };
}

// A fresh PC: none of the fixture's art/audio rows, its owner rows re-created
// (same sync_uuids, new local ids, default art columns), no baselines or
// cache entries for them, an empty store. The git files and repo files stay.
async function wipeLocally(pool, owners) {
  const mine = (await pool.query(`
    SELECT sync_uuid FROM catalog_art WHERE subject_key LIKE 'sx\\_aa%'
    UNION ALL SELECT sync_uuid FROM art_prompt_descriptions WHERE subject_key LIKE 'sx\\_aa%'
    UNION ALL SELECT sync_uuid FROM art_prompt_notes WHERE subject_key LIKE 'sx\\_aa%'
    UNION ALL SELECT a.sync_uuid FROM character_appearances a JOIN entity_types e ON e.id = a.entity_type_id
      WHERE e.name LIKE 'sx\\_aa%'
    UNION ALL SELECT sync_uuid FROM audio_clips WHERE label LIKE 'sx\\_aa%'
    UNION ALL SELECT sync_uuid FROM audio_bindings WHERE subject_key LIKE 'sx\\_aa%'
    UNION ALL SELECT sync_uuid FROM audio_prompts WHERE subject_key LIKE 'sx\\_aa%'`)).rows.map((r) => r.sync_uuid);
  await cleanupSx(pool); // every sx_ row, owners included
  await cleanupCache(pool);
  await pool.query('DELETE FROM seed_row_hashes WHERE sync_uuid = ANY($1::uuid[])', [[...mine, ...Object.values(owners)]]);
  await makeOwners(pool, owners);
}

dbTest('art and audio round trip byte-identical', async (t, pool, { root, store }) => {
  const owners = await seedFixture(pool);
  const first = {};
  const files = new Map();
  for (const g of BINARY) {
    await exportGroup(pool, g, { store });
    first[g] = readDoc(g);
    for (const f of filesOf(g, first[g])) files.set(f, fs.readFileSync(path.join(root, f)));
  }
  const art = first.art.tables;
  const audio = first.audio.tables;

  // What travelled, where.
  const tile = art.tile_types.find((r) => r.name === 'sx_aa_tile');
  assert.deepStrictEqual(Object.keys(tile).sort(), ['image', 'name', 'render_mode', 'sprite', 'sync_uuid']);
  assert.strictEqual(tile.image.file, 'textures/tiles/sx_aa_tile.png');
  const ent = art.entity_types.find((r) => r.name === 'sx_aa_ent');
  assert.strictEqual(ent.sprite.atlas.file, 'textures/sprites/entity_types/sx_aa_ent.atlas.png');
  assert.strictEqual(ent.sprite.manifest.file, 'textures/sprites/entity_types/sx_aa_ent.manifest.json');
  assert.deepStrictEqual([ent.display_width, ent.display_height, ent.render_mode], [48, 64, 'animated']);
  const icon = art.item_types.find((r) => r.name === 'sx_aa_item').icon.file;
  assert.strictEqual(icon, 'textures/items/sx_aa_item.png');
  assert.deepStrictEqual(pngSize(files.get(icon)), { w: 256, h: 256 }, 'item icon capped at 256 px');
  const skill = art.catalog_art.find((r) => r.subject_key === 'sx_aa_skill').image.file;
  // I-3: catalog art is named by subject_key alone (each kind has its own
  // dir), like the legacy exporter -- never 'skill_<key>'.
  assert.strictEqual(skill, 'textures/skills/sx_aa_skill.png');
  assert.ok(Math.max(pngSize(files.get(skill)).w, pngSize(files.get(skill)).h) <= 256, 'skill art capped');
  // Effect strips: every sprite column in the art slice, the PNG as a repo file, bytes untouched.
  const fx = art.vfx_effects.find((r) => r.name === 'sx_aa_fx');
  assert.deepStrictEqual(Object.keys(fx).sort(), ['name', 'sprite_additive', 'sprite_fps', 'sprite_frames', 'sprite_image',
    'sprite_loop', 'sprite_size', 'sprite_stretch', 'sync_uuid']);
  assert.strictEqual(fx.sprite_image.file, 'textures/vfx/sx_aa_fx.png');
  assert.ok(files.get(fx.sprite_image.file).equals(FX), 'vfx strip never resampled');
  const aura = art.aura_effects.find((r) => r.name === 'sx_aa_aura');
  assert.deepStrictEqual(Object.keys(aura).sort(), ['name', 'sprite_additive', 'sprite_fps', 'sprite_frames', 'sprite_image',
    'sync_uuid']);
  assert.strictEqual(aura.sprite_image.file, 'textures/auras/sx_aa_aura.png');
  assert.ok(files.get(aura.sprite_image.file).equals(AURA), 'aura strip never resampled');
  const look = art.character_appearances.find((r) => r.label === 'sx look');
  assert.strictEqual(look.entity_type_id, owners.ent, 'appearance ref travels as the entity uuid');
  // SOMET-647: '<class name>_<variant>.png' like the legacy Archer_1.png,
  // never '<entity sync_uuid>_1.png'. The in_sync diff below covers the diff
  // side reading the same file.
  assert.strictEqual(look.image.file, 'textures/character-appearances/sx_aa_ent_1.png');
  assert.strictEqual(look.sprite.atlas.file, 'textures/sprites/character_appearances/sx_aa_ent_1.atlas.png');
  assert.strictEqual(look.sprite.manifest.file, 'textures/sprites/character_appearances/sx_aa_ent_1.manifest.json');
  const desc = art.art_prompt_descriptions.filter((r) => r.subject_key === 'sx_aa_item');
  assert.deepStrictEqual(desc.map((r) => r.text), ['sx second take'], 'only the active version travels');
  assert.strictEqual(art.art_prompt_notes.filter((r) => r.subject_key === 'sx_aa_item').length, 1);
  const clips = audio.audio_clips.filter((r) => r.label.startsWith('sx_aa'));
  assert.deepStrictEqual(clips.map((r) => r.label).sort(), ['sx_aa_hit', 'sx_aa_theme'], 'the unbound clip stays here');
  const hit = clips.find((r) => r.label === 'sx_aa_hit');
  assert.deepStrictEqual(hit.storage_key, { file: `audio/sfx/sx_aa_hit-${hit.sync_uuid.slice(0, 8)}.ogg`, sha1: sha1(HIT) });
  assert.match(clips.find((r) => r.label === 'sx_aa_theme').storage_key.file, /\.webm$/, 'a WebM clip keeps its type');
  assert.ok(!('id' in hit));
  const binding = audio.audio_bindings.find((r) => r.subject_key === 'sx_aa_ent');
  assert.strictEqual(binding.clip_id, hit.sync_uuid, 'binding ref travels as the clip uuid');
  assert.deepStrictEqual(files.get(hit.storage_key.file), HIT);
  assert.ok(files.size >= 8, [...files.keys()].join(' '));
  for (const g of BINARY) assert.strictEqual((await diffGroup(pool, g)).status, 'in_sync', g);

  await wipeLocally(pool, owners);
  const fresh = fakeStore({});
  for (const g of BINARY) {
    const { preview, result } = await seedAllGit(pool, g, fresh);
    assert.ok(preview.rows.length > 0, `${g}: the fresh PC sees the fixture rows`);
    assert.ok(result.summary.created + result.summary.updated > 0, g);
  }
  assert.ok(fresh.puts.length >= 8, 'every file uploaded to the fresh store');
  assert.strictEqual((await one(pool, "SELECT count(*)::int AS n FROM audio_clips WHERE label = 'sx_aa_loose'")).n, 0);
  for (const g of BINARY) {
    const d = await diffGroup(pool, g);
    assert.strictEqual(d.status, 'in_sync', `${g}: ${JSON.stringify(d.rows)}`);
  }

  // Export again from the seeded PC with an empty repo tree: every file is
  // fetched back from the fresh store.
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(root);
  for (const g of BINARY) {
    const res = await exportGroup(pool, g, { store: fresh });
    assert.ok(res.downloaded > 0, g);
    const again = readDoc(g);
    assert.strictEqual(stableStringify(again.tables), stableStringify(first[g].tables), `${g}: tables byte-identical`);
    for (const f of filesOf(g, again)) {
      assert.ok(files.get(f).equals(fs.readFileSync(path.join(root, f))), `${f} byte-identical`);
    }
  }
});

dbTest('legacy-seeded PC: same pictures under legacy keys read red, one bulk git syncs them', async (t, pool, { root, store }) => {
  await seedFixture(pool);
  await exportGroup(pool, 'art', { store });
  const doc = readDoc('art');
  // The legacy seeder put the same bytes (the committed files) under its own
  // keys; this PC has no cache entries and no baselines.
  const legacy = fakeStore({});
  const put = (key, file) => legacy.objects.set(key, fs.readFileSync(path.join(root, file)));
  const t0 = doc.tables.tile_types.find((r) => r.name === 'sx_aa_tile');
  const i0 = doc.tables.item_types.find((r) => r.name === 'sx_aa_item');
  const s0 = doc.tables.catalog_art.find((r) => r.subject_key === 'sx_aa_skill');
  put(`${BUCKET}/x/seeded/static.png`, t0.image.file);
  put(`${BUCKET}/x/seeded/icon.png`, i0.icon.file);
  put(`${BUCKET}/x/seeded/skill.png`, s0.image.file);
  await pool.query(`UPDATE tile_types SET image = '${BUCKET}/x/seeded/static.png' WHERE name = 'sx_aa_tile'`);
  await pool.query(`UPDATE item_types SET icon = '${BUCKET}/x/seeded/icon.png' WHERE name = 'sx_aa_item'`);
  await pool.query(`UPDATE catalog_art SET image = '${BUCKET}/x/seeded/skill.png' WHERE subject_key = 'sx_aa_skill'`);
  await cleanupCache(pool);
  await pool.query("DELETE FROM seed_row_hashes WHERE group_id = 'art'");

  // A red row's git file is checked like any other: with the skill file
  // missing, its row does not offer git (bulk take-git would fail on it).
  const skillFile = path.join(root, s0.image.file);
  const skillBytes = fs.readFileSync(skillFile);
  fs.unlinkSync(skillFile);
  const gone = (await previewSeed(pool, 'art')).rows.find((r) => r.syncUuid === s0.sync_uuid);
  assert.deepStrictEqual([gone.defaultDecision, gone.blockedReason, gone.allowedDecisions],
    [null, 'asset_file_missing', ['local']]);
  fs.writeFileSync(skillFile, skillBytes);

  const p = await previewSeed(pool, 'art');
  const red = p.rows.filter((r) => [t0.sync_uuid, i0.sync_uuid, s0.sync_uuid].includes(r.syncUuid));
  assert.strictEqual(red.length, 3, JSON.stringify(p.rows.map((r) => [r.table, r.key, r.kind])));
  for (const r of red) {
    assert.ok(['edited_here', 'changed'].includes(r.kind), `${r.table} ${r.kind}`);
    assert.strictEqual(r.defaultDecision, null, `${r.table}: red`);
    assert.strictEqual(r.blockedReason, null, `${r.table}: its file is there and matches`);
    assert.ok(r.allowedDecisions.includes('git'), r.table);
  }
  await seedAllGit(pool, 'art', legacy);
  const d = await diffGroup(pool, 'art');
  assert.strictEqual(d.status, 'in_sync', JSON.stringify(d.rows));
  const now = await one(pool, "SELECT image FROM tile_types WHERE name = 'sx_aa_tile'");
  assert.strictEqual(now.image, `${BUCKET}/seedsync/${t0.image.sha256}/textures_tiles_sx_aa_tile.png`);
});

// rowFilter on a DELETE: the clip's bindings go first (children first), so a
// filtered DELETE of the clip would no longer find it.
dbTest('git deletes a clip with its bindings: both go', async (t, pool, { store }) => {
  await seedFixture(pool);
  await exportGroup(pool, 'audio', { store });
  const doc = readDoc('audio');
  const hit = doc.tables.audio_clips.find((r) => r.label === 'sx_aa_hit');
  doc.tables.audio_clips = doc.tables.audio_clips.filter((r) => r.sync_uuid !== hit.sync_uuid);
  doc.tables.audio_bindings = doc.tables.audio_bindings.filter((r) => r.clip_id !== hit.sync_uuid);
  writeDoc('audio', doc);
  const p = await previewSeed(pool, 'audio');
  assert.deepStrictEqual(p.rows.map((r) => [r.table, r.kind, r.defaultDecision, r.blockedReason]).sort(), [
    ['audio_bindings', 'deleted_in_git', 'delete', null],
    ['audio_clips', 'deleted_in_git', 'delete', null],
  ]);
  const res = await applySeed(pool, 'audio', {}, { signature: p.signature, store });
  assert.strictEqual(res.summary.deleted, 2);
  assert.strictEqual((await one(pool, 'SELECT count(*)::int AS n FROM audio_clips WHERE sync_uuid = $1', [hit.sync_uuid])).n, 0);
  assert.strictEqual((await diffGroup(pool, 'audio')).status, 'in_sync');
});

// A note deactivated here keeps its sync_uuid (full UNIQUE): take-git must
// bring that row back, not update it in place while it stays inactive.
dbTest('a note deactivated here comes back active on take-git', async (t, pool, { store }) => {
  await seedFixture(pool);
  await exportGroup(pool, 'art', { store });
  const note = await one(pool, "SELECT sync_uuid FROM art_prompt_notes WHERE subject_key = 'sx_aa_item'");
  await pool.query("UPDATE art_prompt_notes SET active = false WHERE subject_key = 'sx_aa_item'");
  const p = await previewSeed(pool, 'art');
  assert.deepStrictEqual(p.rows.map((r) => [r.table, r.kind]), [['art_prompt_notes', 'deleted_here']]);
  await applySeed(pool, 'art', { [note.sync_uuid]: 'git' }, { signature: p.signature, store });
  assert.deepStrictEqual((await pool.query("SELECT active FROM art_prompt_notes WHERE subject_key = 'sx_aa_item'")).rows,
    [{ active: true }]);
  assert.strictEqual((await diffGroup(pool, 'art')).status, 'in_sync');
});

dbTest('audio export refuses a bound clip without sha1, before writing any file', async (t, pool, { root, store }) => {
  await seedFixture(pool);
  await pool.query("UPDATE audio_clips SET sha1 = NULL WHERE label = 'sx_aa_theme'");
  const theme = await one(pool, "SELECT sync_uuid FROM audio_clips WHERE label = 'sx_aa_theme'");
  await assert.rejects(exportGroup(pool, 'audio', { store }), (e) => {
    assert.strictEqual(e.code, 'audio_sha1_missing');
    assert.deepStrictEqual(e.details.rows, [{ table: 'audio_clips', key: theme.sync_uuid, label: 'sx_aa_theme' }]);
    return true;
  });
  assert.deepStrictEqual(fs.readdirSync(root), [], 'no asset file written');
  assert.ok(!fs.existsSync(fileFor('audio')), 'no sync file written');
  assert.strictEqual(store.gets, 0, 'nothing downloaded');
});

// character_appearances is referenced by player data (characters) and by the
// machine-local sprite queue (sprite_sets, EXCLUDED but NO ACTION): either
// blocks a delete from git.
dbTest('an appearance a character or a sprite set uses is never deleted', async (t, pool, { store }) => {
  await seedFixture(pool);
  await exportGroup(pool, 'art', { store });
  const ent = await one(pool, "SELECT id FROM entity_types WHERE name = 'sx_aa_ent'");
  const look = await one(pool, 'SELECT sync_uuid FROM character_appearances WHERE entity_type_id = $1', [ent.id]);
  const user = await one(pool, "INSERT INTO users (username, password_hash) VALUES ('sx_aa_user', 'x') RETURNING id");
  await pool.query(`INSERT INTO characters (user_id, entity_type_id, slot, name, appearance_variant)
    VALUES ($1, $2, 1, 'sx_aa_char', 1)`, [user.id, ent.id]);
  await pool.query(`INSERT INTO sprite_sets (creature, backend, entity_type_id, appearance_variant, status)
    VALUES ('sx_aa_set', 'stub', $1, 1, 'done')`, [ent.id]);
  const doc = readDoc('art');
  doc.tables.character_appearances = doc.tables.character_appearances.filter((r) => r.sync_uuid !== look.sync_uuid);
  writeDoc('art', doc);

  const row = async () => (await previewSeed(pool, 'art')).rows.find((r) => r.syncUuid === look.sync_uuid);
  let r = await row();
  assert.deepStrictEqual([r.kind, r.blockedReason, r.defaultDecision, r.allowedDecisions],
    ['deleted_in_git', '1 rows in characters reference this; 1 rows in sprite_sets reference this', 'local', ['local']]);
  await pool.query("DELETE FROM users WHERE username = 'sx_aa_user'");
  r = await row();
  assert.strictEqual(r.blockedReason, '1 rows in sprite_sets reference this');
  const p = await previewSeed(pool, 'art');
  await assert.rejects(applySeed(pool, 'art', { [look.sync_uuid]: 'delete' }, { signature: p.signature, store }),
    (e) => e.code === 'blocked');
  assert.strictEqual((await pool.query('SELECT 1 FROM character_appearances WHERE sync_uuid = $1', [look.sync_uuid])).rowCount, 1);
});

// A git file exported before a column existed (art.json before
// entity_types.idle_fx): the absent column is not NULL. Diff reads it as the
// column's default; apply leaves it alone on update and lets the default fill
// it on insert.
const withoutColumn = (doc, table, col) => {
  for (const r of doc.tables[table]) delete r[col];
  return doc;
};

dbTest('git rows lacking a defaulted column diff identical to local rows at the default', async (t, pool, { store }) => {
  const owners = await seedFixture(pool);
  await exportGroup(pool, 'art', { store });
  writeDoc('art', withoutColumn(readDoc('art'), 'entity_types', 'idle_fx'));
  const d = await diffGroup(pool, 'art');
  assert.deepStrictEqual(d.rows.filter((r) => r.table === 'entity_types').map((r) => [r.key, r.kind]), []);
  assert.strictEqual(d.status, 'in_sync');
  // No baseline (a PC that never seeded art): still identical, not edited_here.
  await pool.query("DELETE FROM seed_row_hashes WHERE group_id = 'art' AND sync_uuid = $1", [owners.ent]);
  const d2 = await diffGroup(pool, 'art');
  assert.deepStrictEqual(d2.rows.filter((r) => r.table === 'entity_types').map((r) => [r.key, r.kind]), []);
});

dbTest('take-git on a row lacking a defaulted column keeps the local value (update) or the default (insert)', async (t, pool, { store }) => {
  await seedFixture(pool);
  for (const g of BINARY) await exportGroup(pool, g, { store });
  // Update (art slice): the local 'shine' stays.
  const doc = withoutColumn(readDoc('art'), 'entity_types', 'idle_fx');
  doc.tables.entity_types.find((r) => r.name === 'sx_aa_ent').prompt = 'sx git prompt';
  writeDoc('art', doc);
  await pool.query("UPDATE entity_types SET idle_fx = 'shine' WHERE name = 'sx_aa_ent'");
  const p = await previewSeed(pool, 'art');
  assert.deepStrictEqual(p.rows.map((r) => [r.table, r.key, r.kind]), [['entity_types', 'sx_aa_ent', 'edited_here']]);
  await applySeed(pool, 'art', { [p.rows[0].syncUuid]: 'git' }, { signature: p.signature, store });
  assert.deepStrictEqual(await one(pool, "SELECT idle_fx, prompt FROM entity_types WHERE name = 'sx_aa_ent'"),
    { idle_fx: 'shine', prompt: 'sx git prompt' });
  // Insert (audio binding missing here): the column default fills it.
  const audio = withoutColumn(readDoc('audio'), 'audio_bindings', 'weight');
  writeDoc('audio', audio);
  const b = audio.tables.audio_bindings.find((r) => r.subject_key === 'sx_aa_ent');
  await pool.query('DELETE FROM audio_bindings WHERE sync_uuid = $1', [b.sync_uuid]);
  await pool.query("DELETE FROM seed_row_hashes WHERE group_id = 'audio' AND sync_uuid = $1", [b.sync_uuid]);
  const pa = await previewSeed(pool, 'audio');
  // The clip reads deleted_here too: unbound clips are not exported.
  assert.strictEqual(pa.rows.find((r) => r.syncUuid === b.sync_uuid).kind, 'new');
  const all = Object.fromEntries(pa.rows.map((r) => [r.syncUuid, 'git']));
  await applySeed(pool, 'audio', all, { signature: pa.signature, store });
  assert.deepStrictEqual(await one(pool, 'SELECT weight, volume FROM audio_bindings WHERE sync_uuid = $1', [b.sync_uuid]),
    { weight: 1, volume: 0.5 });
});

// Task 7 (effect sprites): an approved sheet reaches a fresh PC through the art group -- the
// columns travel, the PNG lands in that PC's store byte-identical under a seeded key, and the VFX
// tab still accepts the row (spriteFieldsError allows the seeded key shape).
dbTest('an approved effect sprite survives export → seed onto a fresh PC', async (t, pool, { store }) => {
  await seedFixture(pool);
  const COLS = {
    vfx_effects: 'sprite_image, sprite_frames, sprite_size, sprite_additive, sprite_loop, sprite_fps, sprite_stretch',
    aura_effects: 'sprite_image, sprite_frames, sprite_additive, sprite_fps',
  };
  const NAMES = { vfx_effects: 'sx_aa_fx', aura_effects: 'sx_aa_aura' };
  const BYTES = { vfx_effects: FX, aura_effects: AURA };
  const read = (table) => one(pool, `SELECT ${COLS[table]} FROM ${table} WHERE name = $1`, [NAMES[table]]);
  const before = { vfx_effects: await read('vfx_effects'), aura_effects: await read('aura_effects') };
  assert.strictEqual(before.vfx_effects.sprite_fps, 12);

  await exportGroup(pool, 'art', { store });

  // The fresh PC: the owner rows exist (their data groups seeded) at the sprite defaults, no
  // cache entries, nothing in its store.
  await pool.query(`UPDATE vfx_effects SET sprite_image = NULL, sprite_frames = 1, sprite_size = 0, sprite_additive = false,
    sprite_loop = false, sprite_fps = NULL, sprite_stretch = false WHERE name = 'sx_aa_fx'`);
  await pool.query(`UPDATE aura_effects SET sprite_image = NULL, sprite_frames = 1, sprite_additive = false, sprite_fps = NULL
    WHERE name = 'sx_aa_aura'`);
  await cleanupCache(pool);
  const fresh = fakeStore({});

  const p = await previewSeed(pool, 'art');
  const mine = p.rows.filter((r) => ['vfx_effects', 'aura_effects'].includes(r.table));
  assert.deepStrictEqual(mine.map((r) => [r.table, r.key]).sort(), [['aura_effects', 'sx_aa_aura'], ['vfx_effects', 'sx_aa_fx']]);
  const decisions = {};
  for (const r of mine) {
    assert.strictEqual(r.blockedReason, null, `${r.table} ${r.kind}`);
    assert.ok(r.allowedDecisions.includes('git'), r.table);
    decisions[r.syncUuid] = 'git';
  }
  await applySeed(pool, 'art', decisions, { signature: p.signature, store: fresh });

  const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
  for (const table of ['vfx_effects', 'aura_effects']) {
    const now = await read(table);
    const { sprite_image: key, ...rest } = now;
    const { sprite_image: _old, ...restBefore } = before[table];
    assert.deepStrictEqual(rest, restBefore, `${table}: sprite columns as approved`);
    assert.match(key, new RegExp(`^${BUCKET}/seedsync/[0-9a-f]{64}/[A-Za-z0-9_.-]+\\.png$`), table);
    assert.ok(fresh.objects.has(key), `${table}: the PNG is in the fresh store`);
    assert.strictEqual(sha256(fresh.objects.get(key)), sha256(BYTES[table]), `${table}: identical bytes`);
  }
  const vfx = await one(pool, 'SELECT * FROM vfx_effects WHERE name = $1', ['sx_aa_fx']);
  assert.strictEqual(spriteFieldsError(vfx), null, 'the VFX tab can still save the seeded row');
  // The two seeded rows now match git. (The fixture's other art rows still point at keys whose
  // cache entries this simulation dropped, so they read not_exported; they are not under test.)
  const d = await diffGroup(pool, 'art');
  assert.deepStrictEqual(d.rows.filter((r) => ['vfx_effects', 'aura_effects'].includes(r.table)), []);
});

// Effect-tab coverage Task 7: a non-batch-1 arc effect and an aura carrying tab-uploaded sprites
// (vfx/<uuid>.png keys) export, wipe and come back with their columns and exact PNG bytes.
dbTest('uploaded aura sprite and a shape-arc effect sprite round-trip with identical bytes', async (t, pool) => {
  const fxKey = `vfx/${crypto.randomUUID()}.png`;
  const auraKey = `vfx/${crypto.randomUUID()}.png`;
  const ARC = png(48, 8, [20, 220, 240, 255]);
  const HALO = png(40, 8, [250, 210, 40, 160]);
  const src = fakeStore({ [fxKey]: ARC, [auraKey]: HALO });
  await pool.query(`INSERT INTO vfx_effects (name, shape, sprite_image, sprite_frames, sprite_additive, sprite_loop, sprite_fps)
    VALUES ('sx_aa_arc', 'arc', $1, 6, true, false, 14)`, [fxKey]);
  await pool.query(`INSERT INTO aura_effects (name, radius, sprite_image, sprite_frames, sprite_additive, sprite_fps)
    VALUES ('sx_aa_halo', 90, $1, 5, true, 8)`, [auraKey]);
  const read = async () => ({
    vfx: await one(pool, `SELECT sprite_image, sprite_frames, sprite_size, sprite_additive, sprite_loop, sprite_fps
      FROM vfx_effects WHERE name = 'sx_aa_arc'`),
    aura: await one(pool, `SELECT sprite_image, sprite_frames, sprite_additive, sprite_fps
      FROM aura_effects WHERE name = 'sx_aa_halo'`),
  });
  const before = await read();
  await exportGroup(pool, 'art', { store: src });
  await pool.query(`UPDATE vfx_effects SET sprite_image = NULL, sprite_frames = 1, sprite_additive = false,
    sprite_loop = false, sprite_fps = NULL WHERE name = 'sx_aa_arc'`);
  await pool.query(`UPDATE aura_effects SET sprite_image = NULL, sprite_frames = 1, sprite_additive = false,
    sprite_fps = NULL WHERE name = 'sx_aa_halo'`);
  await cleanupCache(pool);
  const fresh = fakeStore({});
  const p = await previewSeed(pool, 'art');
  const mine = p.rows.filter((r) => ['sx_aa_arc', 'sx_aa_halo'].includes(r.key));
  assert.deepStrictEqual(mine.map((r) => r.key).sort(), ['sx_aa_arc', 'sx_aa_halo']);
  const decisions = {};
  for (const r of mine) decisions[r.syncUuid] = 'git';
  await applySeed(pool, 'art', decisions, { signature: p.signature, store: fresh });
  const after = await read();
  for (const [k, bytes] of [['vfx', ARC], ['aura', HALO]]) {
    const { sprite_image: key, ...rest } = after[k];
    const { sprite_image: _o, ...restBefore } = before[k];
    assert.deepStrictEqual(rest, restBefore, `${k}: columns come back`);
    assert.ok(fresh.objects.has(key), `${k}: PNG in the fresh store`);
    assert.ok(fresh.objects.get(key).equals(bytes), `${k}: identical bytes`);
  }
  const vfx = await one(pool, "SELECT * FROM vfx_effects WHERE name = 'sx_aa_arc'");
  assert.strictEqual(spriteFieldsError(vfx), null);
});

// Buff auras Task 7: a buff visual with a tab-uploaded sprite (vfx/<uuid>.png key), a non-default
// placement and priority, exports, is wiped back to defaults and comes back with its columns and
// exact PNG bytes. The data group (placement, priority, ...) and the art slice travel separately.
dbTest('an uploaded buff visual sprite round-trips through the art group with identical bytes', async (t, pool) => {
  const key = `vfx/${crypto.randomUUID()}.png`;
  const BUFF = png(48, 8, [60, 200, 90, 180]);
  const src = fakeStore({ [key]: BUFF });
  await pool.query(`INSERT INTO buff_visuals (skill_id, placement, radius, scale, priority, color,
      sprite_image, sprite_frames, sprite_additive, sprite_fps)
    VALUES ('sx_aa_buff', 'ground', 40, 1.7, 7, '#3cc85a', $1, 6, false, 9)`, [key]);
  const read = () => one(pool, `SELECT sprite_image, sprite_frames, sprite_additive, sprite_fps
    FROM buff_visuals WHERE skill_id = 'sx_aa_buff'`);
  const before = await read();
  assert.deepStrictEqual([before.sprite_frames, before.sprite_additive, before.sprite_fps], [6, false, 9]);

  await exportGroup(pool, 'buff_visuals');
  await exportGroup(pool, 'art', { store: src });
  const dataRow = readDoc('buff_visuals').tables.buff_visuals.find((r) => r.skill_id === 'sx_aa_buff');
  assert.deepStrictEqual(
    [dataRow.placement, dataRow.radius, dataRow.scale, dataRow.priority, dataRow.color],
    ['ground', 40, 1.7, 7, '#3cc85a']);
  assert.ok(!('sprite_image' in dataRow), 'sprite columns belong to the art group');
  const exported = readDoc('art').tables.buff_visuals.find((r) => r.skill_id === 'sx_aa_buff');
  assert.strictEqual(exported.sprite_image.file, 'textures/buffs/sx_aa_buff.png');

  await pool.query(`UPDATE buff_visuals SET sprite_image = NULL, sprite_frames = 1, sprite_additive = true,
    sprite_fps = NULL WHERE skill_id = 'sx_aa_buff'`);
  await cleanupCache(pool);
  const fresh = fakeStore({});
  const p = await previewSeed(pool, 'art');
  const mine = p.rows.filter((r) => r.table === 'buff_visuals' && r.key === 'sx_aa_buff');
  assert.strictEqual(mine.length, 1);
  assert.strictEqual(mine[0].blockedReason, null);
  await applySeed(pool, 'art', { [mine[0].syncUuid]: 'git' }, { signature: p.signature, store: fresh });

  const { sprite_image: after, ...rest } = await read();
  const { sprite_image: _o, ...restBefore } = before;
  assert.deepStrictEqual(rest, restBefore, 'sprite columns come back');
  assert.ok(fresh.objects.has(after), 'PNG in the fresh store');
  assert.ok(fresh.objects.get(after).equals(BUFF), 'identical bytes');
  const row = await one(pool, "SELECT placement, radius, scale, priority, color FROM buff_visuals WHERE skill_id = 'sx_aa_buff'");
  assert.deepStrictEqual(row, { placement: 'ground', radius: 40, scale: 1.7, priority: 7, color: '#3cc85a' });

  // The data group: change every data column after export, then take git's values back.
  await pool.query(`UPDATE buff_visuals SET placement = 'body', radius = 64, scale = 1.3, priority = NULL, color = '#000000'
    WHERE skill_id = 'sx_aa_buff'`);
  const pd = await previewSeed(pool, 'buff_visuals');
  const mineD = pd.rows.filter((r) => r.key === 'sx_aa_buff');
  assert.strictEqual(mineD.length, 1);
  assert.ok(mineD[0].allowedDecisions.includes('git'));
  await applySeed(pool, 'buff_visuals', { [mineD[0].syncUuid]: 'git' }, { signature: pd.signature, store: fresh });
  assert.deepStrictEqual(await one(pool, "SELECT placement, radius, scale, priority, color FROM buff_visuals WHERE skill_id = 'sx_aa_buff'"),
    { placement: 'ground', radius: 40, scale: 1.7, priority: 7, color: '#3cc85a' }, 'data columns come back from git');
});

dbTest('effect and Sprite-tab descriptions survive export → seed with their kind and origin', async (t, pool, { store }) => {
  await seedFixture(pool);
  const KEYS = ['sx_aa_fx', 'sx_aa_aura', 'sx_aa_ent'];
  const read = async () => (await pool.query(
    `SELECT subject_kind, subject_key, text, origin, active FROM art_prompt_descriptions
      WHERE subject_key = ANY($1::text[]) ORDER BY subject_kind, subject_key`, [KEYS])).rows;
  const before = await read();
  assert.deepStrictEqual(before.map((r) => [r.subject_kind, r.origin, r.active]),
    [['aura', 'sprite', true], ['entity', 'sprite', true], ['vfx', 'sprite', true]]);

  await exportGroup(pool, 'art', { store });
  const exported = readDoc('art').tables.art_prompt_descriptions.filter((r) => KEYS.includes(r.subject_key));
  assert.strictEqual(exported.length, 3);
  for (const r of exported) assert.ok('origin' in r, `${r.subject_key}: origin is an exported column`);

  await pool.query('DELETE FROM art_prompt_descriptions WHERE subject_key = ANY($1::text[])', [KEYS]);
  assert.deepStrictEqual(await read(), []);
  const p = await previewSeed(pool, 'art');
  const decisions = {};
  for (const r of p.rows.filter((x) => x.table === 'art_prompt_descriptions' && KEYS.some((k) => x.key.includes(k)))) {
    assert.ok(r.allowedDecisions.includes('git'), r.key);
    decisions[r.syncUuid] = 'git';
  }
  assert.strictEqual(Object.keys(decisions).length, 3, 'the three descriptions are offered');
  await applySeed(pool, 'art', decisions, { signature: p.signature, store });
  assert.deepStrictEqual(await read(), before);
});

// The Sprite-tab opt-in travels on its own (sprite_prompt_optins): the
// description group carries only the ACTIVE version, which for an opted-in
// subject may be from the art console, or absent after a Revert.
dbTest('a Sprite-tab opt-in survives export → seed even when the active description is not from the Sprite tab', async (t, pool, { store }) => {
  const spritePrompts = require('../src/services/spritePrompts.js');
  const desc = require('../src/services/artPromptDescriptions.js');
  // (a) opted in, then rewritten in the art console. (b) opted in, then reverted.
  for (const key of ['sx_aa_optin_a', 'sx_aa_optin_b']) {
    await desc.replace(pool, 'entity', key, { text: `sx sprite ${key}`, origin: 'sprite' });
  }
  await desc.replace(pool, 'entity', 'sx_aa_optin_a', { text: 'sx console wolf', model: 'm' });
  await desc.clear(pool, 'entity', 'sx_aa_optin_b');
  const KEYS = ['sx_aa_optin_a', 'sx_aa_optin_b'];
  const templates = new Map(KEYS.map((k) => [k, `tpl ${k}`]));
  const lane = async () => [...(await spritePrompts.spritePromptsFor(pool, 'entity', templates)).values()]
    .map((r) => [r.prompt, r.source]);
  const before = await lane();
  assert.deepStrictEqual(before, [['sx console wolf', 'description'], ['tpl sx_aa_optin_b', 'template']]);

  await exportGroup(pool, 'art', { store });
  const doc = readDoc('art');
  assert.deepStrictEqual(
    doc.tables.sprite_prompt_optins.filter((r) => KEYS.includes(r.subject_key)).map((r) => r.subject_key).sort(), KEYS);
  assert.deepStrictEqual(
    doc.tables.art_prompt_descriptions.filter((r) => KEYS.includes(r.subject_key)).map((r) => [r.subject_key, r.origin]),
    [['sx_aa_optin_a', null]], 'only the active art-console version travels');

  // A fresh DB: neither the opt-ins nor any description history.
  await pool.query('DELETE FROM sprite_prompt_optins WHERE subject_key = ANY($1::text[])', [KEYS]);
  await pool.query('DELETE FROM art_prompt_descriptions WHERE subject_key = ANY($1::text[])', [KEYS]);
  assert.deepStrictEqual(await lane(), [['tpl sx_aa_optin_a', 'template'], ['tpl sx_aa_optin_b', 'template']]);

  const p = await previewSeed(pool, 'art');
  const decisions = {};
  for (const r of p.rows.filter((x) => ['sprite_prompt_optins', 'art_prompt_descriptions'].includes(x.table)
    && KEYS.some((k) => x.key.includes(k)))) {
    assert.ok(r.allowedDecisions.includes('git'), r.key);
    decisions[r.syncUuid] = 'git';
  }
  assert.strictEqual(Object.keys(decisions).length, 3, 'two opt-ins and one description are offered');
  await applySeed(pool, 'art', decisions, { signature: p.signature, store });
  assert.deepStrictEqual(await lane(), before, 'imports as opted in: follows the art-console text');
  // (b) is still opted in: a later art-console description is followed.
  await desc.replace(pool, 'entity', 'sx_aa_optin_b', { text: 'sx console later', model: 'm' });
  assert.deepStrictEqual((await lane())[1], ['sx console later', 'description']);
});

// Creature body (2026-11-19 design): it describes the concept art, so it
// travels in the art group; a file exported before that keeps the local body.
dbTest('the art group exports a creature body and its source', async (t, pool, { store }) => {
  await seedFixture(pool);
  await pool.query("UPDATE entity_types SET is_creature = true, body_plan = 'blob', body_plan_source = 'admin' WHERE name = 'sx_aa_ent'");
  await exportGroup(pool, 'art', { store });
  const ent = readDoc('art').tables.entity_types.find((r) => r.name === 'sx_aa_ent');
  assert.strictEqual(ent.body_plan, 'blob');
  assert.strictEqual(ent.body_plan_source, 'admin');
});

dbTest('take-git on an art file without body_plan keeps the local body', async (t, pool, { store }) => {
  await seedFixture(pool);
  for (const g of BINARY) await exportGroup(pool, g, { store });
  const doc = withoutColumn(withoutColumn(readDoc('art'), 'entity_types', 'body_plan'), 'entity_types', 'body_plan_source');
  doc.tables.entity_types.find((r) => r.name === 'sx_aa_ent').prompt = 'sx git prompt';
  writeDoc('art', doc);
  await pool.query("UPDATE entity_types SET is_creature = true, body_plan = 'blob', body_plan_source = 'admin' WHERE name = 'sx_aa_ent'");
  const p = await previewSeed(pool, 'art');
  const row = p.rows.find((r) => r.table === 'entity_types' && r.key === 'sx_aa_ent');
  await applySeed(pool, 'art', { [row.syncUuid]: 'git' }, { signature: p.signature, store });
  assert.deepStrictEqual(await one(pool, "SELECT body_plan, body_plan_source, prompt FROM entity_types WHERE name = 'sx_aa_ent'"),
    { body_plan: 'blob', body_plan_source: 'admin', prompt: 'sx git prompt' });
});
