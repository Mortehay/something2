import { describe, it, expect } from 'vitest';
import { audioSetupState } from '../useAudioAdmin.js';

// The library, upload, volume, Retry/Clear/Stop and the misses list all work without
// Forge Assets. Only making sounds needs it, so only those controls are ever disabled.
describe('audioSetupState', () => {
  it('disables generation once the server says Forge Assets is not set up', () => {
    expect(audioSetupState({ setup: { ready: false }, error: null })).toEqual({ canGenerate: false, banner: 'none' });
  });

  it('leaves generation on when it is ready, and while still loading', () => {
    expect(audioSetupState({ setup: { ready: true }, error: null })).toEqual({ canGenerate: true, banner: null });
    expect(audioSetupState({ setup: undefined, error: null })).toEqual({ canGenerate: true, banner: null });
  });

  it('a failed question shows its own banner and disables nothing', () => {
    for (const setup of [undefined, { ready: false }]) {
      expect(audioSetupState({ setup, error: new Error('boom') })).toEqual({ canGenerate: true, banner: 'error' });
    }
  });
});
