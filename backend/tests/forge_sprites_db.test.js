// The sprite workflow and its admin routes, against the private test DB and a fake service.
require('./helpers/auth.js');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');
const sharp = require('sharp');
const { Pool } = require('pg');
const { signToken } = require('../src/auth/tokens.js');
const { requireAdmin } = require('../src/auth/middleware.js');
const { ForgeError } = require('../src/services/forgeClient.js');
const { createForgeSprites, sourceOf, bodyPx, actionDetail } = require('../src/services/forgeSprites.js');
const forgeSpriteRoutes = require('../src/api/forgeSpriteRoutes.js');
const { privateTestDb } = require('./helpers/privateTestDb.js');

const { url: DB_URL, skip: SKIP } = privateTestDb();
let pool;
let admin;
let player;
let strip;

// The service: jobs by clientRef, and per set the versions of each view and animation.
function fakeForge() {
  const f = {
    configured: true, sent: [], jobs: new Map(), sets: new Map(), down: false, loseAnswer: false,
    count: (tool) => f.sent.filter((s) => s.tool === tool).length,
    async call(tool, args) {
      if (f.down) throw new ForgeError('unreachable', 'service is away');
      f.sent.push({ tool, args });
      if (tool === 'sprite_create') { f.sets.set(args.name, { views: {}, cells: {} }); return {}; }
      if (tool === 'sprite_get') return f.sets.get(args.name);
      if (tool === 'job_get') return [...f.jobs.values()].find((j) => j.id === args.jobId);
      if (tool === 'job_cancel') { [...f.jobs.values()].find((j) => j.id === args.jobId).state = 'cancelled'; return {}; }
      if (tool === 'sprite_review') {
        const set = f.sets.get(args.name);
        const list = (args.action ? set.cells[args.action] : set.views)?.[args.direction] || [];
        const version = list.find((v) => v.version === args.version);
        if (!version) throw new ForgeError('tool_error', 'No such version.');
        version.status = args.status;
        return {};
      }
      if (!f.jobs.has(args.clientRef)) f.jobs.set(args.clientRef, { id: crypto.randomUUID(), state: 'queued', tool, args });
      if (f.loseAnswer) throw new ForgeError('unreachable', 'no answer');
      return { jobId: f.jobs.get(args.clientRef).id };
    },
    async download(link) { f.sent.push({ tool: 'download', args: link }); return { buffer: strip, contentType: 'image/webp' }; },
    // Finishes every open job; each direction gets one new version.
    finish() {
      for (const j of f.jobs.values()) {
        if (j.state !== 'queued') continue;
        j.state = 'done';
        const set = f.sets.get(j.args.name);
        const into = j.args.action ? (set.cells[j.args.action] ||= {}) : set.views;
        for (const d of j.args.directions) {
          const list = (into[d] ||= []);
          const version = `v${String(list.length + 1).padStart(3, '0')}`;
          const base = `/files/${j.args.name}/${j.args.action || 'view'}/${d}/${version}`;
          list.push({ version, status: 'waiting', image: `${base}/image.png`, strip: `${base}/strip.png`, preview: `${base}/preview.webp` });
        }
      }
    },
  };
  return f;
}
const saved = new Map();
const store = { BUCKET: () => 'objects', putObject: async (key, buffer) => { saved.set(key, buffer); } };

async function makeUser(role) {
  const username = `fsprite-${role}-${crypto.randomUUID()}`;
  const { rows: [u] } = await pool.query("INSERT INTO users (username, password_hash, role) VALUES ($1, 'x', $2) RETURNING id, token_version", [username, role]);
  return { id: u.id, auth: `Bearer ${signToken({ userId: u.id, username, role, tokenVersion: u.token_version })}` };
}
const made = [];
async function creature({ image = 'objects/s2-test-wolf-5/forge_9/static.png', plan = null } = {}) {
  const { rows: [e] } = await pool.query(
    `INSERT INTO entity_types (name, prompt, is_creature, image, body_plan, display_height, color)
     VALUES ($1, 'a grey wolf', true, $2, $3, 48, '#888888') RETURNING id, name`, [`Sprite Wolf ${crypto.randomUUID().slice(0, 8)}`, image, plan],
  );
  made.push(e.id);
  return e;
}

test.before(async () => {
  if (!DB_URL) return;
  pool = new Pool({ connectionString: DB_URL, max: 4 });
  admin = await makeUser('admin');
  player = await makeUser('player');
  const block = { create: { width: 20, height: 40, channels: 4, background: { r: 200, g: 0, b: 0, alpha: 1 } } };
  strip = await sharp({ create: { width: 480, height: 60, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite(Array.from({ length: 8 }, (_, i) => ({ input: block, left: i * 60 + 20, top: 10 }))).png().toBuffer();
});
test.after(async () => {
  if (!pool) return;
  await pool.query('DELETE FROM entity_types WHERE id = ANY($1::int[])', [made]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [[admin.id, player.id]]);
  await pool.end();
});
const needDb = (name, fn) => test(name, async (t) => {
  if (SKIP) return t.skip(SKIP);
  await pool.query('DELETE FROM forge_sprites');
  saved.clear();
  return fn(t);
});
function setup(opts) {
  const forge = fakeForge();
  const make = () => createForgeSprites({ pool, client: forge, store, ...opts });
  return { forge, sprites: make(), make };
}
const status = async (id) => (await pool.query('SELECT status FROM forge_sprites WHERE id = $1', [id])).rows[0].status;
const VIEWS = ['S', 'SW', 'NW'];
const approve = async (sprites, id, action = null, version = 'v001') => {
  for (const direction of VIEWS) await sprites.review(id, { action, direction, version, status: 'approved' });
};
async function toReviewViews(ctx, actions = ['move', 'damage'], opts = {}) {
  const e = await creature(opts);
  const { queued: [id] } = await ctx.sprites.enqueue([{ entity_id: e.id }], { actions });
  await ctx.sprites.tick();
  await ctx.sprites.tick();
  ctx.forge.finish();
  await ctx.sprites.tick();
  return { id, e };
}

test('the library picture is read from the image key', () => {
  assert.equal(sourceOf('objects/s2-wolf-12/forge_7/static.png'), 's2-wolf-12@v001');
  assert.equal(sourceOf('objects/creatures/s2-wolf-12-v003.png'), 's2-wolf-12@v003');
  assert.equal(sourceOf('objects/wolf/123/static.png'), null);
  assert.equal(sourceOf(null), null);
});

test('bosses get a taller body, capped; heroes a fixed one', () => {
  assert.equal(bodyPx({ appearance_variant: null, display_height: 48, boss_tier: null }), 48);
  assert.equal(bodyPx({ appearance_variant: null, display_height: 64, boss_tier: 'world' }), 192);
  assert.equal(bodyPx({ appearance_variant: null, display_height: 400, boss_tier: 'world' }), 224);
  assert.equal(bodyPx({ appearance_variant: 2 }), 64);
});

test('the back view is told to stay turned away, and animals walk on four legs', () => {
  assert.match(actionDetail('move', 'NW', 'quadruped'), /^seen from behind.*four legs/);
  assert.doesNotMatch(actionDetail('move', 'S', 'humanoid'), /behind|four legs/);
  for (const plan of ['quadruped', 'humanoid']) for (const a of ['move', 'close-attack', 'spell', 'death']) assert.ok(actionDetail(a, 'NW', plan).length < 400);
});

needDb('from the queue into the game, with a person approving twice', async () => {
  const ctx = setup();
  const { sprites, forge } = ctx;
  const { id, e } = await toReviewViews(ctx);
  assert.equal(await status(id), 'review_views');
  assert.equal(forge.count('sprite_review'), 0);
  assert.deepEqual(forge.sent.find((s) => s.tool === 'sprite_create').args.source, 's2-test-wolf-5@v001');

  await sprites.review(id, { direction: 'S', version: 'v001', status: 'approved' });
  await sprites.review(id, { direction: 'SW', version: 'v001', status: 'approved' });
  await sprites.tick();
  assert.equal(await status(id), 'review_views');
  assert.equal(forge.count('sprite_animate'), 0);
  await sprites.review(id, { direction: 'NW', version: 'v001', status: 'approved' });
  assert.equal(await status(id), 'animating');

  await sprites.tick();
  assert.deepEqual(forge.sent.filter((s) => s.tool === 'sprite_animate').map((s) => `${s.args.action}:${s.args.directions}`), ['move:S,SW', 'move:NW', 'damage:S,SW', 'damage:NW']);
  forge.finish();
  await sprites.tick();
  assert.equal(await status(id), 'review_animations');
  assert.equal(forge.count('sprite_review'), 3);

  await approve(sprites, id, 'move');
  await assert.rejects(sprites.use(id), { status: 409, message: /damage S, damage SW, damage NW/ });
  assert.equal(saved.size, 0);
  await approve(sprites, id, 'damage');
  const sprite = await sprites.use(id);
  assert.equal(await status(id), 'done');
  const { rows: [now] } = await pool.query('SELECT sprite, image FROM entity_types WHERE id = $1', [e.id]);
  assert.deepEqual(now.sprite, sprite);
  assert.equal(now.image, 'objects/s2-test-wolf-5/forge_9/static.png');
  const manifest = JSON.parse(saved.get(sprite.manifest_key));
  assert.ok(manifest.frames[sprite.static_frame]);
  assert.ok(saved.get(sprite.atlas_key).length > 0);
});

needDb('a restart after a lost answer repeats the same request and makes one job', async () => {
  const { forge, sprites, make } = setup();
  const e = await creature();
  const { queued: [id] } = await sprites.enqueue([{ entity_id: e.id }]);
  await sprites.tick();
  forge.loseAnswer = true;
  await assert.rejects(sprites.tick(), { code: 'unreachable' });
  assert.equal(await status(id), 'views');
  forge.loseAnswer = false;
  await make().tick();
  assert.equal(forge.count('sprite_views'), 2);
  assert.equal(forge.jobs.size, 1);
});

needDb('what cannot be queued is reported: no forge picture, already open, unknown', async () => {
  const { sprites } = setup();
  const old = await creature({ image: 'objects/old/1/static.png' });
  const e = await creature();
  const first = await sprites.enqueue([{ entity_id: e.id }, { entity_id: old.id }, { entity_id: 2147483647 }]);
  assert.equal(first.queued.length, 1);
  assert.deepEqual(first.skipped.map((s) => s.reason), ['its picture was not made with Forge Assets', 'not a creature or hero']);
  assert.deepEqual((await sprites.enqueue([{ entity_id: e.id }])).skipped, [{ name: e.name, reason: 'already being made' }]);
  await assert.rejects(sprites.enqueue([{ entity_id: e.id }], { actions: ['close-attack', 'distant-attack'] }), { status: 400 });
  await assert.rejects(sprites.enqueue([{ entity_id: e.id }], { actions: [] }), { status: 400 });
});

needDb('only so many sprites are open at the service at a time', async () => {
  const { forge, sprites } = setup({ maxOpen: 2 });
  const targets = [];
  for (let i = 0; i < 3; i += 1) targets.push({ entity_id: (await creature()).id });
  await sprites.enqueue(targets);
  await sprites.tick();
  await sprites.tick();
  assert.equal(forge.count('sprite_create'), 2);
});

needDb('redo makes one more version with the typed words and comes back for review', async () => {
  const ctx = setup();
  const { sprites, forge } = ctx;
  const { id } = await toReviewViews(ctx, ['move']);
  await sprites.redo(id, { direction: 'NW', detail: 'the tail points down' });
  await assert.rejects(sprites.redo(id, { direction: 'NW' }), { status: 409 });
  await approve(sprites, id); // approved while the new version is still being made
  assert.equal(await status(id), 'views');
  await sprites.tick();
  const last = forge.sent.filter((s) => s.tool === 'sprite_views').at(-1).args;
  assert.deepEqual([last.directions, last.detail], [['NW'], 'the tail points down']);
  forge.finish();
  await sprites.tick();
  assert.equal(await status(id), 'animating');
  forge.finish();
  await sprites.tick();
  forge.finish();
  await sprites.tick();
  await sprites.redo(id, { action: 'move', direction: 'S', detail: 'slower' });
  assert.equal(await status(id), 'animating');
});

needDb('cancel stops the open jobs, and a check in flight cannot bring the sprite back', async () => {
  const { sprites, forge } = setup();
  const e = await creature();
  const { queued: [id] } = await sprites.enqueue([{ entity_id: e.id }]);
  await sprites.tick();
  await sprites.tick();
  const plain = forge.call;
  forge.call = async (tool, args) => {
    const answer = await plain(tool, args);
    if (tool === 'job_get') { forge.call = plain; forge.finish(); await sprites.cancel(id); return { state: 'done' }; }
    return answer;
  };
  await sprites.tick();
  assert.equal(await status(id), 'cancelled');
  assert.equal(forge.count('job_cancel'), 1);
  assert.equal((await sprites.enqueue([{ entity_id: e.id }])).queued.length, 1);
});

needDb('failed views end the sprite with the reason', async () => {
  const { sprites, forge } = setup();
  const e = await creature();
  const { queued: [id] } = await sprites.enqueue([{ entity_id: e.id }]);
  await sprites.tick();
  await sprites.tick();
  for (const j of forge.jobs.values()) Object.assign(j, { state: 'failed', error: 'out of memory' });
  await sprites.tick();
  const { rows: [r] } = await pool.query('SELECT status, error FROM forge_sprites WHERE id = $1', [id]);
  assert.equal(r.status, 'failed');
  assert.match(r.error, /out of memory/);
});

needDb('routes: admins only, checked input, exactly the clicked version is reviewed', async () => {
  const ctx = setup();
  const app = express().use(express.json()).use('/s', forgeSpriteRoutes(ctx.sprites, requireAdmin(pool)));
  const as = (who, method, path) => request(app)[method](path).set('Authorization', who.auth);
  for (const [method, path] of [['get', '/s'], ['post', '/s'], ['get', '/s/1'], ['get', '/s/1/picture'], ['post', '/s/1/review'], ['post', '/s/1/redo'], ['post', '/s/1/use'], ['post', '/s/1/cancel']]) {
    assert.equal((await as(player, method, path)).status, 403, path);
    assert.equal((await request(app)[method](path)).status, 401, path);
  }
  const { id, e } = await toReviewViews(ctx, ['move']);
  const list = (await as(admin, 'get', '/s')).body;
  const row = list.subjects.find((s) => s.entity_id === e.id);
  assert.deepEqual([row.set.id, row.set.status, row.has_source, row.has_sheet], [id, 'review_views', true, false]);
  assert.ok(list.subjects.some((s) => s.variant === 1));

  for (const body of [{}, { targets: [] }, { targets: [{ entity_id: '1' }] }, { targets: [{ entity_id: e.id, variant: 9 }] }, { targets: [{ entity_id: e.id }], actions: ['fly'] }]) {
    assert.equal((await as(admin, 'post', '/s').send(body)).status, 400, JSON.stringify(body));
  }
  for (const body of [{}, { direction: 'S', version: 'v001', status: 'maybe' }, { direction: 'E', version: 'v001', status: 'approved' }, { direction: 'S', version: '1', status: 'approved' }, { action: 'death', direction: 'S', version: 'v001', status: 'approved' }]) {
    assert.equal((await as(admin, 'post', `/s/${id}/review`).send(body)).status, 400, JSON.stringify(body));
  }
  const reviews = () => ctx.forge.sent.filter((s) => s.tool === 'sprite_review').map((s) => s.args);
  assert.equal(reviews().length, 0);
  const seen = (await as(admin, 'post', `/s/${id}/review`).send({ direction: 'SW', version: 'v001', status: 'rejected' })).body;
  assert.deepEqual(reviews().map(({ direction, version, status: s }) => [direction, version, s]), [['SW', 'v001', 'rejected']]);
  assert.equal(seen.views.SW[0].status, 'rejected');
  assert.ok(!JSON.stringify(seen).includes('/files/'));

  const pic = await as(admin, 'get', `/s/${id}/picture?direction=S&version=v001`);
  assert.deepEqual([pic.status, pic.headers['content-type']], [200, 'image/webp']);
  assert.equal((await as(admin, 'get', `/s/${id}/picture?direction=S&version=v009`)).status, 404);
  assert.equal((await as(admin, 'get', '/s/99999999999')).status, 404);
  assert.equal((await as(admin, 'post', `/s/${id}/use`)).status, 409);
  ctx.forge.down = true;
  assert.equal((await as(admin, 'get', `/s/${id}`)).status, 502);
});

needDb('body shapes: a person decides, and the text model never replaces their choice', async () => {
  const [a, b, c] = [await creature(), await creature(), await creature()];
  const asked = [];
  const { sprites } = setup({ classify: async (_db, rows) => { asked.push(...rows.map((r) => r.id)); return new Map([[b.id, 'blob']]); } });
  const app = express().use(express.json()).use('/s', forgeSpriteRoutes(sprites, requireAdmin(pool)));
  const post = (who, path, body) => request(app).post(path).set('Authorization', who.auth).send(body);
  assert.equal((await post(player, '/s/body', { entity_ids: [a.id], body_plan: 'blob' })).status, 403);
  assert.equal((await post(player, '/s/body/detect', { entity_ids: [a.id] })).status, 403);
  assert.equal((await post(admin, '/s/body', { entity_ids: [a.id], body_plan: 'horse' })).status, 400);
  assert.deepEqual((await post(admin, '/s/body', { entity_ids: [a.id], body_plan: 'quadruped' })).body, { updated: 1 });
  const found = (await post(admin, '/s/body/detect', { entity_ids: [a.id, b.id, c.id] })).body;
  assert.deepEqual(asked.sort(), [b.id, c.id].sort());
  assert.deepEqual(found, { detected: { [b.id]: 'blob' }, undecided: [c.id] });
  const { rows } = await pool.query('SELECT body_plan FROM entity_types WHERE id = ANY($1::int[]) ORDER BY id', [[a.id, b.id, c.id]]);
  assert.deepEqual(rows.map((r) => r.body_plan), ['quadruped', 'blob', null]);
});
