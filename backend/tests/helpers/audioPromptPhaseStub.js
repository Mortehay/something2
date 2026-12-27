// A test about the SOUND side of the audio drain spreads this into its dispatcher deps, so
// every prompt job "writes" at once without a model. The prompt phase itself is tested in
// audio_two_phase_drain_db.test.js.
const promptPhaseStub = Object.freeze({
  switchModel: async () => ({ ok: true, json: {} }),
  loadTextProvider: async () => ({ id: null, modality: 'text', model: 'stub' }),
  writePrompt: async () => ({ ok: true }),
});

module.exports = { promptPhaseStub };
