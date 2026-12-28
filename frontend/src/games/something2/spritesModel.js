// Pure helpers for the Sprites tab (creatures and heroes).
export const VIEWS = [{ id: 'S', label: 'Front' }, { id: 'SW', label: 'Side' }, { id: 'NW', label: 'Back' }];
export const PAGE_SIZE = 50;
export const MAX_WORDS = 400;

const STATES = {
  waiting: ['Waiting', 'info'],
  views: ['Drawing the views', 'info'],
  review_views: ['Check the views', 'warn'],
  animating: ['Animating', 'info'],
  review_animations: ['Check the animations', 'warn'],
  done: ['In the game', 'ok'],
  failed: ['Failed', 'bad'],
  cancelled: ['Cancelled', undefined],
};
const MOVING = ['waiting', 'views', 'animating'];
const REDOABLE = ['review_views', 'review_animations', 'done'];

export const stateLabel = (status) => (status ? STATES[status]?.[0] || 'Unknown' : 'Not started');
export const stateTone = (status) => STATES[status]?.[1];
export const isMoving = (status) => MOVING.includes(status);
export const isOpen = (status) => isMoving(status) || status === 'review_views' || status === 'review_animations';
export const pollEvery = (subjects) => ((subjects || []).some((s) => isMoving(s.set?.status)) ? 10000 : 60000);

export const rowId = (s) => `${s.entity_id}:${s.variant ?? 0}`;
export const isHero = (s) => s.variant != null;

export const KIND_FILTERS = [
  { id: 'all', label: 'Everyone' }, { id: 'hero', label: 'Heroes' }, { id: 'boss', label: 'Bosses' }, { id: 'creature', label: 'Creatures' },
];
export const STATE_FILTERS = [
  { id: 'all', label: 'Any state' }, { id: 'check', label: 'Waiting for me' }, { id: 'moving', label: 'Being made' },
  { id: 'none', label: 'No animation in the game' }, { id: 'failed', label: 'Failed' },
];

const kindOf = (s) => (isHero(s) ? 'hero' : s.boss_tier ? 'boss' : 'creature');
const STATE_TESTS = {
  all: () => true,
  check: (s) => ['review_views', 'review_animations'].includes(s.set?.status),
  moving: (s) => isMoving(s.set?.status),
  none: (s) => !s.has_sheet,
  failed: (s) => s.set?.status === 'failed',
};

export function filterSprites(subjects, { search = '', kind = 'all', state = 'all' } = {}) {
  const words = search.trim().toLowerCase();
  return (subjects || []).filter((s) => (kind === 'all' || kindOf(s) === kind)
    && STATE_TESTS[state](s) && (!words || s.name.toLowerCase().includes(words)));
}

export function progressText(set) {
  return set && isMoving(set.status) && set.jobs_total > 0 ? `${set.jobs_done} of ${set.jobs_total}` : '';
}

export const targetsOf = (rows) => rows.map((s) => ({ entity_id: s.entity_id, variant: s.variant }));

// Heroes always walk on two legs, so only creatures get a body.
export const creatureIds = (rows) => rows.filter((s) => !isHero(s)).map((s) => s.entity_id);

export function chunk(ids, size) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export function queuedText({ queued, skipped }) {
  const start = `${queued} queued`;
  if (!skipped.length) return start;
  const names = skipped.slice(0, 5).map((s) => `${s.name}: ${s.reason}`).join('; ');
  return `${start}. Skipped ${skipped.length}: ${names}${skipped.length > 5 ? '; …' : ''}`;
}

// The parts a person looks at: the still views, then one per animation.
export function reviewParts(detail) {
  return [{ id: null, label: 'Views', cells: detail.views }, ...detail.actions.map((a) => ({ id: a, label: a, cells: detail.cells[a] || {} }))]
    .map((p) => ({ ...p, approved: VIEWS.filter((v) => (p.cells[v.id] || []).some((c) => c.status === 'approved')).length }));
}

export const canUse = (detail) => ['review_animations', 'done'].includes(detail.status)
  && reviewParts(detail).slice(1).every((p) => p.approved === VIEWS.length);

// A view is the source of every animation, so it can only be redrawn before they are made.
export const canRedo = (detail, action) => REDOABLE.includes(detail.status) && (action !== null || detail.status === 'review_views');
