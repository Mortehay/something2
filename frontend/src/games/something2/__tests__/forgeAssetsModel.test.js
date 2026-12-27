import { describe, it, expect } from 'vitest';
import {
  CONCEPT_FIELDS, canCancel, draftError, draftFrom, groupConcepts, isOpen, jobLabel, pollEvery, progressText, soundDraft, statusText,
} from '../forgeAssetsModel.js';

describe('forgeAssetsModel', () => {
  it('polls fast only while a job is open', () => {
    expect(pollEvery([{ state: 'done' }, { state: 'running' }])).toBe(5000);
    expect(pollEvery([{ state: 'done' }, { state: 'failed' }])).toBe(30000);
    expect(pollEvery(undefined)).toBe(30000);
  });
  it('a job still being sent is open but can not be cancelled yet', () => {
    expect(isOpen({ state: 'sending' })).toBe(true);
    expect(canCancel({ state: 'sending' })).toBe(false);
    expect(canCancel({ state: 'queued' })).toBe(true);
    expect(canCancel({ state: 'done' })).toBe(false);
  });
  it('shows progress only for an open job with several parts', () => {
    expect(progressText({ state: 'running', progress: { done: 1, total: 4 } })).toBe('1 of 4');
    expect(progressText({ state: 'running', progress: { done: 0, total: 1 } })).toBe('');
    expect(progressText({ state: 'done', progress: { done: 4, total: 4 } })).toBe('');
    expect(progressText({ state: 'queued', progress: null })).toBe('');
  });
  it('a sound draft has all three texts, empty when the concept has none', () => {
    expect(soundDraft(undefined)).toEqual({ voices: '', effects: '', music: '' });
    expect(soundDraft({ voices: 'low' })).toEqual({ voices: 'low', effects: '', music: '' });
  });
  it('labels every state', () => {
    for (const s of ['sending', 'queued', 'running', 'processing', 'done', 'failed', 'cancelled']) expect(jobLabel(s)).not.toBe('Unknown');
  });
  it('splits own concepts from presets, by title', () => {
    const g = groupConcepts([{ id: 'b', title: 'B', preset: true }, { id: 'z', title: 'Z', preset: false }, { id: 'a', title: 'A', preset: true }]);
    expect(g.own.map((c) => c.id)).toEqual(['z']);
    expect(g.presets.map((c) => c.id)).toEqual(['a', 'b']);
  });
  it('a copy keeps every text and gets a new title that fits', () => {
    const src = { title: 'T'.repeat(80), image: 'i', figures: 'f', world: 'w', maps: 'm', models: 'o' };
    const d = draftFrom(src, { copy: true });
    expect(CONCEPT_FIELDS.map((f) => d[f.key])).toEqual(['i', 'f', 'w', 'm', 'o']);
    expect(d.title).toHaveLength(80);
    expect(draftFrom({ title: 'Retro' }, { copy: true }).title).toBe('Retro (copy)');
    expect(draftFrom({ title: 'Retro' }).title).toBe('Retro');
  });
  it('checks a draft before sending', () => {
    expect(draftError(draftFrom(null))).toMatch(/title/);
    expect(draftError({ ...draftFrom(null), title: 'ok' })).toBe(null);
    expect(draftError({ ...draftFrom(null), title: 'ok', maps: 'x'.repeat(1001) })).toMatch(/Map pictures/);
  });
  it('says what is wrong when not connected', () => {
    expect(statusText({ connected: false, message: 'Forge Assets did not answer.' })).toBe('Forge Assets did not answer.');
    expect(statusText({ connected: true, gpu: { vramFreeGiB: 9.1, vramTotalGiB: 11.6 }, busy: false, waiting: 0 })).toBe('9.1 of 11.6 GB graphics memory free. Nothing running.');
    expect(statusText({ connected: true, gpu: null, busy: true, waiting: 2 })).toBe('Working now, 2 waiting.');
  });
});
