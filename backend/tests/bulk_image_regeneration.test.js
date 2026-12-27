// Covers the bulk "Regenerate all tiles / all entities" run: what it plans,
// what it refuses, how it stops, and the two properties this feature must
// never lose -- that it cannot touch sprites, and that a picture that failed
// is never linked to the catalog.
const test = require('node:test');
const assert = require('node:assert');

const bulk = require('../src/services/bulkImageRegeneration');

// A pool that answers the two catalog SELECTs from fixtures and records every
// write, so a test can assert on the SQL a run actually issued.
function stubPool({ tiles = [], entities = [] } = {}) {
  const writes = [];
  return {
    writes,
    async query(sql, params) {
      if (/FROM tile_types/.test(sql)) return { rows: tiles };
      if (/FROM entity_types/.test(sql)) return { rows: entities };
      if (/^UPDATE/.test(sql.trim())) {
        writes.push({ sql, params });
        return { rows: [{ name: 'x' }] };
      }
      return { rows: [] };
    },
  };
}

const tileRow = (over = {}) => ({
  id: 1, name: 'grass', prompt: 'green grass', art_biome: null, ...over,
});
const entityRow = (over = {}) => ({
  id: 10, name: 'Tree', prompt: 'a tree', render_mode: 'static', ...over,
});

test.beforeEach(() => bulk.__reset());

const TILE = { table: 'tile_types', kind: 'tile', id: 1, name: 'grass', basePrompt: 'green grass', biome: null };
const TREE = { table: 'entity_types', kind: 'object', id: 10, name: 'Tree', basePrompt: 'a tree', biome: null, row: {} };

function fakeImages(answer = async () => ({ image_key: 'sprites/x.png' })) {
  const seen = [];
  return { seen, make: async (spec) => { seen.push(spec); return answer(spec); } };
}

// --- Planning ------------------------------------------------------------

test('colour-box entity types are left out unless explicitly included', async () => {
  // render_mode 'rect' is a deliberate choice for 114 types in this catalog.
  // Sweeping them into an "regenerate all" run would silently change how they
  // draw, which is a different decision from re-drawing existing art.
  const pool = stubPool({
    entities: [entityRow(), entityRow({ id: 11, name: 'Rock', render_mode: 'rect' })],
  });
  const off = await bulk.loadSubjects(pool, { kind: 'entities' });
  assert.deepStrictEqual(off.map(s => s.name), ['Tree']);

  const on = await bulk.loadSubjects(pool, { kind: 'entities', includeRect: true });
  assert.deepStrictEqual(on.map(s => s.name), ['Tree', 'Rock']);
});

test('a type with no prompt falls back to its name rather than an empty prompt', async () => {
  const pool = stubPool({ tiles: [tileRow({ prompt: null })] });
  const [subject] = await bulk.loadSubjects(pool, { kind: 'tiles' });
  assert.strictEqual(subject.basePrompt, 'grass');
});

// --- Sprite safety -------------------------------------------------------

test('the catalog writes touch image and render_mode only, never sprite', () => {
  // The interactive approve routes DO clear `sprite`. A bulk button doing the
  // same would delete animation work across the whole catalog in one click,
  // so this asserts on the actual SQL the run issues.
  for (const sql of Object.values(bulk.CATALOG_UPDATE)) {
    assert.ok(!/sprite/i.test(sql), `bulk SQL must not mention sprite: ${sql}`);
    assert.match(sql, /SET image = \$1/);
  }
});

test('a tile is asked for opaque and an entity as a cutout, each with its own seed', async () => {
  const forgeImages = fakeImages();
  await bulk.regenerateSubject(stubPool(), TILE, { seed: 3, forgeImages });
  await bulk.regenerateSubject(stubPool(), TREE, { seed: 3, forgeImages });
  const [tile, tree] = forgeImages.seen;
  assert.deepStrictEqual([tile.args.kind, tile.args.transparent], ['background', false]);
  assert.deepStrictEqual([tree.args.kind, tree.args.transparent], ['prop', true]);
  // 3 is the BASE seed; what goes out is derived from it per subject.
  assert.strictEqual(tile.args.seed, bulk.seedFor(TILE, 3));
  assert.notStrictEqual(tile.ref, tree.ref);
});

test('a finished subject is written to the catalog with its new image key', async () => {
  const pool = stubPool();
  const res = await bulk.regenerateSubject(pool, TREE, { forgeImages: fakeImages() });
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(pool.writes.map((w) => w.params), [['sprites/x.png', 10]]);
});

test('a picture that failed writes nothing to the catalog', async () => {
  const pool = stubPool();
  const forgeImages = fakeImages(async () => { throw new Error('the background was not removed'); });
  const res = await bulk.regenerateSubject(pool, TREE, { forgeImages });
  assert.deepStrictEqual(res, { ok: false, error: 'the background was not removed' });
  assert.strictEqual(pool.writes.length, 0);
});

// --- Per-subject seeds ---------------------------------------------------

test('every subject gets its own seed, stably', () => {
  // The defect this exists for: 50 tiles generated at seed 0 came back with a
  // mean pairwise structural correlation of +0.83 -- near-identical layouts,
  // differing mainly in colour -- because identical seeds mean identical
  // starting noise. The same tiles at per-subject seeds measured -0.01.
  const a = { table: 'tile_types', name: 'grass' };
  const b = { table: 'tile_types', name: 'rocks' };
  assert.notStrictEqual(bulk.seedFor(a), bulk.seedFor(b), 'two subjects must not share a seed');
  // Same subject, same answer: a re-run reproduces the art rather than
  // rerolling it, which is what makes --resume meaningful.
  assert.strictEqual(bulk.seedFor(a), bulk.seedFor(a));
  // Same NAME in a different catalog is a different subject.
  assert.notStrictEqual(bulk.seedFor(a), bulk.seedFor({ table: 'entity_types', name: 'grass' }));
  // The base shifts the whole catalog to fresh variations.
  assert.notStrictEqual(bulk.seedFor(a), bulk.seedFor(a, 1000));
  for (const s of [bulk.seedFor(a), bulk.seedFor(b), bulk.seedFor(a, 7)]) {
    assert.ok(Number.isInteger(s) && s >= 0, `seed must be a non-negative integer, got ${s}`);
  }
});

test('the seed actually sent is the per-subject one, unless sameSeed asks otherwise', async () => {
  const forgeImages = fakeImages();
  const rocks = { ...TILE, id: 2, name: 'rocks' };
  await bulk.regenerateSubject(stubPool(), TILE, { seed: 0, forgeImages });
  await bulk.regenerateSubject(stubPool(), rocks, { seed: 0, forgeImages });
  await bulk.regenerateSubject(stubPool(), TILE, { seed: 5, sameSeed: true, forgeImages });
  const seeds = forgeImages.seen.map((s) => s.args.seed);
  assert.notStrictEqual(seeds[0], seeds[1], 'a batch must not send one seed for every subject');
  assert.strictEqual(seeds[0], bulk.seedFor(TILE));
  assert.strictEqual(seeds[2], 5);
});

// --- Cutout guard --------------------------------------------------------

// Minimal PNG headers: signature, IHDR length/type, 8 bytes of w/h, bit depth,
// then the colour-type byte the guard reads.
function pngHead(colourType) {
  const b = Buffer.alloc(32);
  b[0] = 0x89; b[1] = 0x50; b[2] = 0x4e; b[3] = 0x47;
  b[24] = 8;              // bit depth
  b[25] = colourType;
  return b;
}

test('pngHasAlpha reads the colour type, and admits when it cannot tell', () => {
  assert.strictEqual(bulk.pngHasAlpha(pngHead(6)), true, 'RGBA');
  assert.strictEqual(bulk.pngHasAlpha(pngHead(4)), true, 'grey+alpha');
  assert.strictEqual(bulk.pngHasAlpha(pngHead(2)), false, 'RGB');
  assert.strictEqual(bulk.pngHasAlpha(pngHead(0)), false, 'greyscale');
  // Not a PNG, or too short to hold an IHDR: null, meaning "no opinion". The
  // guard refuses only on a positive false, so an unreadable header never
  // blocks a run.
  assert.strictEqual(bulk.pngHasAlpha(Buffer.from('not a png at all')), null);
  assert.strictEqual(bulk.pngHasAlpha(null), null);
});

// --- The run ------------------------------------------------------------

// Lets a test hold a run open at a known point and step it forward.
function gatedSubjectRunner() {
  const gates = [];
  const started = [];
  return {
    started,
    release(index, value = { ok: true, imageKey: 'k' }) { gates[index].resolve(value); },
    runner(pool, subject) {
      started.push(subject.name);
      return new Promise((resolve) => { gates.push({ resolve }); });
    },
  };
}

async function tick() { await new Promise(r => setImmediate(r)); }

test('a second run is refused while one is in flight, and allowed after it ends', async () => {
  // One remote box, one GPU. A second concurrent run would interleave two
  // progress counters without finishing anything sooner.
  const gate = gatedSubjectRunner();
  const pool = stubPool({ tiles: [tileRow(), tileRow({ id: 2, name: 'sand' })] });
  const deps = {
    regenerateSubject: gate.runner,
  };
  await bulk.startRun(pool, { kind: 'tiles' }, deps);
  await tick();

  await assert.rejects(
    () => bulk.startRun(pool, { kind: 'tiles' }, deps),
    (err) => err.code === 'ALREADY_RUNNING',
  );

  gate.release(0);
  await tick();
  gate.release(1);
  await tick();
  assert.strictEqual(bulk.getRun().status, 'done');
  assert.strictEqual(bulk.getRun().done, 2);

  // The run is over, so the button works again.
  await bulk.startRun(pool, { kind: 'tiles' }, deps);
  assert.strictEqual(bulk.getRun().status, 'running');
});

test('cancelling stops before the next subject and leaves the finished ones alone', async () => {
  const gate = gatedSubjectRunner();
  const pool = stubPool({
    tiles: [tileRow(), tileRow({ id: 2, name: 'sand' }), tileRow({ id: 3, name: 'stone' })],
  });
  await bulk.startRun(pool, { kind: 'tiles' }, {
    regenerateSubject: gate.runner,
  });
  await tick();
  gate.release(0);
  await tick();

  assert.strictEqual(bulk.cancelRun(), true);
  assert.strictEqual(bulk.getRun().cancelling, true);
  // The subject already in flight is allowed to finish -- aborting mid-call
  // would leave the remote drawing an image nobody stores.
  gate.release(1);
  await tick();

  const run = bulk.getRun();
  assert.strictEqual(run.status, 'cancelled');
  assert.strictEqual(run.done, 2);
  assert.deepStrictEqual(gate.started, ['grass', 'sand']); // 'stone' never started
  assert.strictEqual(bulk.cancelRun(), false, 'cancelling a finished run is a no-op');
});

test('a dead provider stops the run instead of failing all 358 identically', async () => {
  const pool = stubPool({
    tiles: Array.from({ length: 10 }, (_, i) => tileRow({ id: i + 1, name: `t${i}` })),
  });
  await bulk.startRun(pool, { kind: 'tiles', giveUpAfter: 3 }, {
    regenerateSubject: async () => ({ ok: false, error: 'could not reach the box' }),
  });
  // Let the driver work through its failures.
  for (let i = 0; i < 20; i += 1) await tick();

  const run = bulk.getRun();
  assert.strictEqual(run.status, 'error');
  assert.strictEqual(run.failed, 3, 'stopped at the third consecutive failure, not the tenth');
  assert.match(run.error, /3 consecutive failures/);
  assert.strictEqual(run.errors.length, 3);
});

test('a run with nothing to do finishes immediately rather than hanging', async () => {
  const pool = stubPool();
  const run = await bulk.startRun(pool, { kind: 'tiles' }, {});
  assert.strictEqual(run.status, 'done');
  assert.strictEqual(run.total, 0);
});

test('an unknown kind is refused before any work starts', async () => {
  await assert.rejects(
    () => bulk.startRun(stubPool(), { kind: 'sprites' }, {}),
    (err) => err.code === 'BAD_REQUEST' && /kind must be one of/.test(err.message),
  );
  // And notably did not leave a run behind.
  assert.strictEqual(bulk.getRun(), null);
});

test('the run view never carries the pool or the raw plan to the client', async () => {
  const pool = stubPool({ tiles: [tileRow()] });
  const run = await bulk.startRun(pool, { kind: 'tiles' }, {
    regenerateSubject: async () => ({ ok: true, imageKey: 'k' }),
  });
  assert.strictEqual(run.pool, undefined);
  assert.ok(!Object.prototype.hasOwnProperty.call(run, 'cancelRequested'));
  // `plan` is the whole subject list with its catalog rows. It was being sent
  // on every 2s poll -- 26KB for 50 tiles, ~190KB for 358 -- and the UI reads
  // none of it. Caught live, not by this suite, which is why it is here now.
  assert.ok(!Object.prototype.hasOwnProperty.call(run, 'plan'));
  assert.ok(!Object.prototype.hasOwnProperty.call(run, 'consecutiveFailures'));
  // Everything the button actually renders must survive the whitelist.
  for (const key of ['id', 'kind', 'status', 'total', 'done', 'failed',
    'errors', 'current', 'error', 'started_at', 'finished_at', 'cancelling']) {
    assert.ok(Object.prototype.hasOwnProperty.call(run, key), `missing ${key}`);
  }
});
