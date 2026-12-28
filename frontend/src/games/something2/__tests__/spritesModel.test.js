import { describe, it, expect } from 'vitest';
import {
  canRedo, canUse, chunk, creatureIds, filterSprites, isOpen, pollEvery, progressText, queuedText, reviewParts, rowId, stateLabel, targetsOf,
} from '../spritesModel.js';

const wolf = { entity_id: 'w', variant: null, name: 'Grey Wolf', boss_tier: null, has_sheet: true, set: null };
const king = { entity_id: 'k', variant: null, name: 'Bone Regent', boss_tier: 'boss', has_sheet: false, set: { status: 'review_views' } };
const mage = { entity_id: 'm', variant: 2, name: 'Mage 2', boss_tier: null, has_sheet: true, set: { status: 'animating', jobs_done: 3, jobs_total: 15 } };
const all = [wolf, king, mage];

const picture = (version, status) => ({ version, status });
const every = (status) => ({ S: [picture('v1', status)], SW: [picture('v1', status)], NW: [picture('v1', status)] });
const detail = (over = {}) => ({ status: 'review_animations', actions: ['move', 'death'], views: every('approved'), cells: { move: every('approved'), death: every('approved') }, ...over });

describe('the list', () => {
  it('filters by kind, state and name', () => {
    expect(filterSprites(all, { kind: 'hero' })).toEqual([mage]);
    expect(filterSprites(all, { kind: 'boss' })).toEqual([king]);
    expect(filterSprites(all, { kind: 'creature' })).toEqual([wolf]);
    expect(filterSprites(all, { state: 'check' })).toEqual([king]);
    expect(filterSprites(all, { state: 'moving' })).toEqual([mage]);
    expect(filterSprites(all, { state: 'none' })).toEqual([king]);
    expect(filterSprites(all, { search: ' WOLF ' })).toEqual([wolf]);
    expect(filterSprites(undefined)).toEqual([]);
  });
  it('tells the looks of one hero apart', () => {
    expect(rowId(mage)).not.toBe(rowId({ ...mage, variant: 3 }));
    expect(targetsOf([mage, wolf])).toEqual([{ entity_id: 'm', variant: 2 }, { entity_id: 'w', variant: null }]);
  });
  it('a body can be set for creatures only', () => {
    expect(creatureIds(all)).toEqual(['w', 'k']);
  });
  it('asks the server often only while something is being made', () => {
    expect(pollEvery(all)).toBeLessThan(pollEvery([wolf, king]));
  });
  it('names the state and the progress', () => {
    expect(stateLabel(undefined)).toBe('Not started');
    expect(stateLabel('done')).toBe('In the game');
    expect(stateLabel('something new')).toBe('Unknown');
    expect(progressText(mage.set)).toBe('3 of 15');
    expect(progressText(king.set)).toBe('');
    expect(progressText(null)).toBe('');
  });
  it('a sprite can be cancelled until it is finished', () => {
    expect(['waiting', 'views', 'review_views', 'animating', 'review_animations'].every(isOpen)).toBe(true);
    expect(['done', 'failed', 'cancelled'].some(isOpen)).toBe(false);
  });
});

describe('messages and batches', () => {
  it('says who was skipped and why, five names at most', () => {
    expect(queuedText({ queued: 2, skipped: [] })).toBe('2 queued');
    const skipped = Array.from({ length: 6 }, (_, i) => ({ name: `N${i}`, reason: 'no picture' }));
    const text = queuedText({ queued: 0, skipped });
    expect(text).toContain('Skipped 6: N0: no picture');
    expect(text).not.toContain('N5');
    expect(text).toMatch(/…$/);
  });
  it('splits a long list without losing anyone', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2)).toEqual([]);
  });
});

describe('the check window', () => {
  it('counts a direction as approved once, whatever the number of versions', () => {
    const d = detail({ views: { S: [picture('v1', 'rejected'), picture('v2', 'approved')], SW: [picture('v1', 'approved'), picture('v2', 'approved')] } });
    expect(reviewParts(d).map((p) => [p.label, p.approved])).toEqual([['Views', 2], ['move', 3], ['death', 3]]);
  });
  it('can be used only when every animation is approved in every direction', () => {
    expect(canUse(detail())).toBe(true);
    expect(canUse(detail({ status: 'animating' }))).toBe(false);
    expect(canUse(detail({ cells: { move: every('approved') } }))).toBe(false);
    expect(canUse(detail({ cells: { move: every('approved'), death: { ...every('approved'), NW: [picture('v1', 'pending')] } } }))).toBe(false);
  });
  it('a view can be redrawn only before the animations are made', () => {
    expect(canRedo(detail({ status: 'review_views' }), null)).toBe(true);
    expect(canRedo(detail(), null)).toBe(false);
    expect(canRedo(detail(), 'move')).toBe(true);
    expect(canRedo(detail({ status: 'animating' }), 'move')).toBe(false);
  });
});
