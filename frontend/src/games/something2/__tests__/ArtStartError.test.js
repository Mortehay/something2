import { describe, it, expect } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ArtStartError from '../ArtStartError.jsx';
import { dispatchError, startErrorMessage } from '../artSelection.js';

// A Start the server refuses must reach the page. Asserted on the RENDERED MARKUP.
const NO_TOKEN = 'Forge Assets is not set up on the server';
const EMPTY = 'nothing is queued -- queue subjects first';

describe('ArtStartError renders a refused start', () => {
  for (const msg of [NO_TOKEN, EMPTY]) {
    it(`shows "${msg.slice(0, 30)}…" as an alert`, () => {
      const html = renderToStaticMarkup(h(ArtStartError, { error: new Error(msg), onDismiss: () => {} }));
      expect(html).toContain('role="alert"');
      expect(html).toContain(msg);
      expect(html).toContain('Dismiss');
    });
  }

  it('renders nothing with no error', () => {
    expect(renderToStaticMarkup(h(ArtStartError, { error: null, onDismiss: () => {} }))).toBe('');
  });
});

describe('startErrorMessage', () => {
  it('passes a plain refusal through verbatim', () => {
    expect(startErrorMessage(new Error(EMPTY))).toBe(EMPTY);
  });
  // SOMET-535 rework 4 (D1). A double-clicked Start sends two POSTs: 202, then
  // 409. The batch IS running, so "Not started" next to "Running..." was false,
  // and it outlived the batch until dismissed. Built through dispatchError --
  // the same function the hook throws -- so a hook that stops tagging the 409
  // turns this red instead of leaving it green on a hand-made Error.
  it('says nothing for a start refused because a batch is already running', () => {
    expect(startErrorMessage(dispatchError(409, {}))).toBe(null);
  });
  it('still reports a 400 refusal built by the same path', () => {
    expect(startErrorMessage(dispatchError(400, { error: EMPTY }))).toBe(EMPTY);
    expect(startErrorMessage(dispatchError(500, {}))).toBe('Failed to start the batch');
  });
  it('is null for no error', () => {
    expect(startErrorMessage(null)).toBe(null);
    expect(startErrorMessage(undefined)).toBe(null);
  });
  it('falls back to a generic line when the message is empty', () => {
    expect(startErrorMessage(new Error(''))).toBe('Failed to start the batch');
  });
});
