import { describe, it, expect, vi } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SpritePromptCell, submitPromptDraft, PROMPT_MAX_LENGTH } from '../SpritePromptCell.jsx';
import { EffectStripPreview, effectBackground } from '../EffectStripPreview.jsx';

const picture = { url: 'blob:x', failed: false };
vi.mock('../useForgeSprites.js', () => ({ useSpritePicture: () => picture }));
const { SpriteRows } = await import('../SpritesAdmin.jsx');
const { VersionCard } = await import('../SpriteReview.jsx');
const { EffectRows } = await import('../EffectPictures.jsx');

const tag = (html, re) => html.match(re)?.[0] || '';
const button = (html, label) => tag(html, new RegExp(`<button[^>]*>${label}</button>`));

describe('creature and hero rows', () => {
  const wolf = { entity_id: 'w', variant: null, name: 'Grey Wolf', image: 'art/w.png', body_plan: 'quadruped', has_sheet: true, has_source: true, set: null };
  const render = (row, selected = []) => renderToStaticMarkup(h(SpriteRows, { rows: [row], selected: new Set(selected), onToggle() {}, onOpen() {} }));
  it('shows the picture, the body and what the game uses now', () => {
    const html = render(wolf);
    expect(html).toContain('art/w.png');
    expect(html).toContain('quadruped');
    expect(html).toContain('Animated');
    expect(html).toContain('Not started');
    expect(button(html, 'Look')).toBe('');
    expect(tag(html, /<input[^>]*aria-label="Select Grey Wolf"[^>]*>/)).not.toContain('checked');
    expect(tag(render(wolf, ['w:0']), /<input[^>]*>/)).toContain('checked');
  });
  it('shows the progress, the error and a way in once a sprite exists', () => {
    const html = render({ ...wolf, has_sheet: false, set: { id: 5, status: 'views', jobs_done: 1, jobs_total: 3, error: 'no answer' } });
    expect(html).toContain('Drawing the views');
    expect(html).toContain('1 of 3');
    expect(html).toContain('no answer');
    expect(html).toContain('Still picture');
    expect(button(html, 'Look')).not.toBe('');
  });
  it('a hero always has a humanoid body; a creature without one says so', () => {
    expect(render({ ...wolf, variant: 1, body_plan: null })).toContain('humanoid');
    expect(render({ ...wolf, body_plan: null })).toContain('Not set');
  });
  it('says when there is no picture to start from', () => {
    expect(render({ ...wolf, has_source: false })).toContain('Needs a picture made with Forge Assets');
    expect(render(wolf)).not.toContain('Needs a picture');
  });
});

describe('one version in the check window', () => {
  const render = (cell, busy = false) => renderToStaticMarkup(h(VersionCard, {
    spriteId: 5, name: 'Grey Wolf', part: { id: 'move', label: 'move' }, view: { id: 'S', label: 'Front' }, cell: { version: 'v2', status: 'pending', ...cell }, busy, onReview() {},
  }));
  it('can be approved or rejected once its picture is on the screen', () => {
    const html = render();
    expect(html).toContain('alt="Grey Wolf, move, Front, v2"');
    expect(button(html, 'Approve')).not.toContain('disabled');
    expect(button(html, 'Reject')).not.toContain('disabled');
  });
  it('cannot be decided unseen', () => {
    picture.url = null;
    const html = render();
    picture.failed = true;
    const failed = render();
    Object.assign(picture, { url: 'blob:x', failed: false });
    expect(html).toContain('Loading the picture');
    expect(failed).toContain('could not be loaded');
    for (const page of [html, failed]) for (const label of ['Approve', 'Reject']) expect(button(page, label)).toContain('disabled');
  });
  it('an approved version can only be rejected, and nothing is clickable while saving', () => {
    const html = render({ status: 'approved' });
    expect(button(html, 'Approve')).toContain('disabled');
    expect(button(html, 'Reject')).not.toContain('disabled');
    expect(button(render({}, true), 'Reject')).toContain('disabled');
  });
  it('warns about an animation made from a view that was replaced', () => {
    expect(render({ view_changed: true })).toContain('Made from an older view');
    expect(render()).not.toContain('Made from an older view');
  });
});

const effect = (over = {}) => ({
  subject_kind: 'vfx', name: 'bolt_fire', group: 'Bolts', kind: 'projectile', blend: 'additive',
  prompt: 'a roaring fire bolt', prompt_source: 'template', prompt_origin: null, missing: false, sprite: null, job: null, ...over,
});

describe('effect rows', () => {
  const render = (over) => renderToStaticMarkup(h(EffectRows, { rows: [effect(over)], selected: new Set(), onToggle() {}, onOpen() {}, promptProps: () => ({}) }));
  it('shows the name, the group, the state and the prompt', () => {
    const html = render();
    for (const text of ['bolt fire', 'Bolts', '>none<', 'a roaring fire bolt', 'Regenerate prompt']) expect(html).toContain(text);
  });
  it('shows the new picture of a finished drawing on the right background', () => {
    const job = { id: 1, status: 'done', image_key: 'cand.png', frames: 1 };
    expect(render({ job })).toContain('cand.png');
    expect(render({ job })).toContain('ready to approve');
    expect(render({ job })).toContain(effectBackground('additive'));
    expect(render({ job, blend: 'alpha' })).toContain(effectBackground('alpha'));
  });
  it('says why a drawing failed', () => {
    expect(render({ job: { id: 1, status: 'failed', error: 'timed out' } })).toContain('failed: timed out');
  });
  it('an effect that is not in this database cannot be selected or changed', () => {
    const html = render({ missing: true });
    expect(tag(html, /<input[^>]*>/)).toContain('disabled');
    expect(button(html, 'Regenerate prompt')).toContain('disabled');
    expect(button(html, 'Edit')).toContain('disabled');
    expect(html).toContain('renamed or deleted');
  });
  it('Approve in the preview works only for a finished drawing', () => {
    const preview = (over) => renderToStaticMarkup(h(EffectStripPreview, { subject: effect(over), onClose() {}, onRedraw() {}, onApprove() {} }));
    expect(button(preview({ job: { id: 1, status: 'done', image_key: 'k.png' } }), 'Approve')).not.toContain('disabled');
    expect(button(preview({ job: { id: 1, status: 'approved' } }), 'Approve')).toContain('disabled');
    expect(button(preview({ missing: true }), 'Redraw')).toContain('disabled');
  });
});

describe('prompt cell', () => {
  const cell = (over, props = {}) => renderToStaticMarkup(h(SpritePromptCell, { subject: effect(over), ...props }));
  it('says who wrote the prompt, and offers Revert only for a rewritten one', () => {
    expect(cell()).toContain('>template<');
    expect(button(cell(), 'Revert')).toBe('');
    const here = cell({ prompt_source: 'description', prompt_origin: 'sprite' });
    expect(here).toContain('>Sprites tab<');
    expect(button(here, 'Revert')).not.toBe('');
    expect(cell({ prompt_source: 'description', prompt_origin: null })).toContain('>art console<');
  });
  it('shows it is working and disables its buttons', () => {
    const html = cell({ prompt_source: 'description' }, { pending: true });
    for (const label of ['Regenerating…', 'Edit', 'Revert']) expect(button(html, label)).toContain('disabled');
  });
  const fakes = () => {
    const log = { draft: 'unchanged', error: 'unset', saving: [] };
    return { log, setters: { setDraft: (v) => { log.draft = v; }, setError: (v) => { log.error = v; }, setSaving: (v) => { log.saving.push(v); } } };
  };
  it('a save closes the editor only after the server accepts it', async () => {
    const { log, setters } = fakes();
    let resolve;
    const pending = submitPromptDraft(() => new Promise((r) => { resolve = r; }), 'new text', setters);
    expect(log.draft).toBe('unchanged');
    resolve();
    expect(await pending).toBe(true);
    expect(log).toEqual({ draft: null, error: null, saving: [true, false] });
  });
  it('a refused save keeps the typed text and shows the error', async () => {
    const { log, setters } = fakes();
    expect(await submitPromptDraft(() => Promise.reject(new Error('busy')), 'typed', setters)).toBe(false);
    expect(log).toEqual({ draft: 'unchanged', error: 'busy', saving: [true, false] });
    const html = cell({}, { initialDraft: 'typed', initialError: 'busy' });
    expect(html).toContain('>typed</textarea>');
    expect(html).toContain(`maxLength="${PROMPT_MAX_LENGTH}"`);
    expect(html).toMatch(/role="alert"[^>]*>busy/);
  });
});
