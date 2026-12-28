import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

// SOMET-535 rework 3. The CONSOLE itself, not just the component, must print a
// refused Start. Rendered with the data hooks stubbed, so a console that drops
// <ArtStartError> goes RED here.
const state = { startError: null, run: null };

const mutation = (extra = {}) => ({
  mutate: () => {}, reset: () => {}, isPending: false, error: null, ...extra,
});

vi.mock('../useArtConsole.js', () => ({
  useArtSubjects: () => ({ kinds: [], subjects: [], isLoadingSubjects: false, subjectsError: null }),
  useArtQueue: () => ({
    stats: { queued: 1, running: 0, failed: 0 },
    run: state.run,
    inFlight: [],
    queued: { rows: [], total: 1, backoff: 0 },
    failures: [],
  }),
  useEnqueueArt: () => mutation(),
  useStartArtBatch: () => mutation({ error: state.startError }),
  useStopArtBatch: () => mutation(),
  useRequeueStale: () => mutation(),
  useRequeueFailures: () => mutation(),
  useClearArtQueue: () => mutation(),
  useArtHistory: () => ({ history: [], isLoadingHistory: false }),
  useArtNotes: () => ({ notes: [] }),
  useAddArtNote: () => mutation(),
  useRemoveArtNote: () => mutation(),
  useArtDescription: () => ({}),
  useWriteDescription: () => mutation(),
  useClearDescription: () => mutation(),
}));
vi.mock('../useForgeAssets.js', () => ({
  useForgeConcepts: () => ({ isError: false, data: { chosen: 'gothic', concepts: [{ id: 'gothic', title: 'Gothic' }] } }),
}));

const { default: ArtConsoleAdmin } = await import('../ArtConsoleAdmin.jsx');

function render() {
  return renderToStaticMarkup(
    h(MemoryRouter, { initialEntries: ['/game/art?art=all'] }, h(ArtConsoleAdmin)),
  );
}

const NO_TOKEN = 'Forge Assets is not set up on the server';
const EMPTY = 'nothing is queued -- queue subjects first';

describe('Art console shows a refused Start', () => {
  beforeEach(() => { state.startError = null; state.run = null; });

  it('renders the console at all (anti-vacuity)', () => {
    expect(render()).toContain('Start batch');
  });

  it('says which style the pictures are drawn in', () => {
    expect(render()).toContain('in the style “Gothic”');
  });

  for (const msg of [NO_TOKEN, EMPTY]) {
    it(`prints "${msg.slice(0, 30)}…" in an alert`, () => {
      state.startError = new Error(msg);
      const html = render();
      expect(html).toContain(msg);
      const alertAt = html.indexOf('role="alert"');
      expect(alertAt).toBeGreaterThan(-1);
      expect(html.indexOf(msg)).toBeGreaterThan(alertAt);
    });
  }

  it('prints nothing when Start was not refused', () => {
    expect(render()).not.toContain('Not started:');
  });
});
