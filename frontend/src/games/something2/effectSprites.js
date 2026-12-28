// Pure helpers for the effect pictures on the Sprites tab.
import { spriteFrameAtTime } from './src/js/core/vfx.js';
import { needsUnspin, unspinAngle } from './src/js/core/unspin.js';

export const ONE_SHOT_GAP_MS = 400;
const DEFAULT_DURATION_MS = 800;

export const effectKey = (s) => `${s.subject_kind}|${s.name}`;

export function previewAngles(kind) {
  return kind === 'projectile' || kind === 'beam' ? [0, 60, 150, 270] : [0];
}

// The rotation (radians) a preview cell draws frame `frame` of `frames` at: its static preview
// angle (degrees, previewAngles) plus, for an aura/buff/status subject (box kind `aura`, whose
// strips spin), the un-spin that keeps the subject upright as in the game.
export function previewRotation(subjectKind, deg, frame, frames) {
  const base = ((Number(deg) || 0) * Math.PI) / 180;
  return needsUnspin(subjectKind) ? base + unspinAngle(frame, frames) : base;
}

export function effectStatusLabel(subject) {
  const job = subject.job;
  const fallback = subject.sprite ? 'approved' : 'none';
  if (!job) return fallback;
  if (job.status === 'approved') return 'approved';
  if (job.status === 'queued') return 'queued';
  if (job.status === 'running') return 'drawing';
  if (job.status === 'failed') return `failed: ${job.error || 'unknown error'}`;
  if (job.status === 'done') {
    return subject.sprite && subject.sprite.image === job.image_key ? 'approved' : 'ready to approve';
  }
  return fallback;
}

// What approveColumns will write when the kind's defaults apply: bursts play once with no
// fps, everything else loops; auras have no loop column and always loop.
const KIND_PLAY = { aura: { loop: true, fps: 10 }, burst: { loop: false, fps: null }, projectile: { loop: true, fps: 12 }, beam: { loop: true, fps: 12 } };

// One source of truth for how a strip previews: a candidate and its approved sprite play alike.
// A done candidate plays by job.play (the backend's approveColumns over the job's box atlas, i.e.
// exactly what approving it writes); without it, by the kind defaults.
export function previewSprite(subject) {
  const { job, sprite } = subject;
  const d = KIND_PLAY[subject.kind] || KIND_PLAY.projectile;
  const play = (own) => ({
    loop: subject.kind === 'aura' ? true : (own && own.loop != null ? own.loop : d.loop),
    fps: own && own.fps != null ? own.fps : d.fps,
  });
  if (job && job.status === 'done' && job.image_key) {
    const own = job.play || null;
    return { image_key: job.image_key, frames: own?.frames ?? job.frames ?? sprite?.frames ?? 1, ...play(own) };
  }
  if (sprite && sprite.image) return { image_key: sprite.image, frames: sprite.frames, ...play(sprite) };
  return null;
}

export function previewDurationMs(sprite) {
  const frames = Math.max(1, Number(sprite && sprite.frames) || 1);
  const fps = Number(sprite && sprite.fps);
  return fps > 0 ? (frames * 1000) / fps : DEFAULT_DURATION_MS;
}

// Frame index to draw at `nowMs`. Loops wrap; a one-shot holds its last frame, then restarts
// after the duration plus a short gap.
export function previewFrameAt(sprite, nowMs, t0Ms) {
  const def = { sprite_frames: sprite.frames, sprite_loop: sprite.loop === true, sprite_fps: sprite.fps };
  const duration = previewDurationMs(sprite);
  const raw = nowMs - t0Ms;
  const elapsed = raw > 0 && sprite.loop !== true ? raw % (duration + ONE_SHOT_GAP_MS) : raw;
  return spriteFrameAtTime(def, elapsed, duration);
}

export function effectRowStatusLabel(subject) {
  return subject.job?.status === 'queued' && subject.job.needs_prompt ? 'waiting for a prompt' : effectStatusLabel(subject);
}

export const effectsWorking = (subjects) => (subjects || []).some((s) => ['queued', 'running'].includes(s.job?.status));

export const EFFECT_FILTERS = [
  { id: 'all', label: 'All' }, { id: 'ready', label: 'Ready to approve' }, { id: 'none', label: 'No picture' }, { id: 'failed', label: 'Failed' },
];
const EFFECT_TESTS = {
  all: () => true,
  ready: (s) => effectStatusLabel(s) === 'ready to approve',
  none: (s) => !s.sprite,
  failed: (s) => s.job?.status === 'failed',
};
export function filterEffects(subjects, { search = '', state = 'all' } = {}) {
  const words = search.trim().toLowerCase();
  return (subjects || []).filter((s) => EFFECT_TESTS[state](s) && (!words || s.name.replace(/_/g, ' ').toLowerCase().includes(words) || s.name.includes(words)));
}
