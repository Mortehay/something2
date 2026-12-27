// Makes the sounds of one slot with forge-assets, stores them and binds them to the slot.
const defaultLib = require('./audioLibrary');
const defaultPrompts = require('./audioPrompts');
const subjects = require('./audioSubjects');
const { createForgeAudio } = require('./forgeAudio');
const { getSettings } = require('./gameSettings');
const { sfxArgs, trackArgs } = require('./forgeSoundPrompt');

// How many variants an sfx slot gets when the job does not say.
const DEFAULT_SFX_VARIANTS = 3;

// What to ask for, or { error } when this slot cannot be made.
async function requestFor(db, {
  subjectKind, subjectKey, slot, clipKind, style, prompt, variants, seed,
}, prompts) {
  const own = { style: style || null, text: prompt || '' };
  // A stored '' was cleared on purpose, which means "no prompt".
  const stored = own.style || own.text ? null : await prompts.getActive(db, subjectKind, subjectKey, slot);
  const { style: useStyle, text } = stored && stored.text ? stored : own;
  const settings = await getSettings(db, ['forge_concept', 'forge_sound_styles']);
  const concept = settings.forge_sound_styles[settings.forge_concept];
  if (clipKind === 'sfx') {
    const cue = await subjects.cueFor(db, subjectKind, subjectKey, slot);
    if (!cue) return { error: 'upload only: this slot has no action to make a sound for' };
    const source = text || subjects.entityPhrase(db, subjectKind, subjectKey, slot);
    const args = sfxArgs({
      cue: subjects.soundActionFor(subjectKind, slot, cue), source, count: variants || DEFAULT_SFX_VARIANTS, seed, concept,
    });
    return { args, styleOrCue: cue };
  }
  if (!useStyle && !text) return { error: 'no prompt' };
  return { args: trackArgs({ clipKind, style: useStyle, text, seed, concept }), styleOrCue: useStyle };
}

// -> { ok, clips, bindings, clip, partial?, error? } or forgeAudio's failure shape.
async function generateForSlot(db, spec, {
  forge = createForgeAudio({ pool: db }), lib = defaultLib, prompts = defaultPrompts, stopped,
} = {}) {
  const { subjectKind, subjectKey, slot, clipKind, ref } = spec;
  const target = { subjectKind, subjectKey, slot };
  const request = await requestFor(db, spec, prompts);
  if (request.error) return { ok: false, error: request.error, retryable: false };

  const made = await forge.make({
    ref: String(ref), label: `${subjectKey}-${slot}`, clipKind, args: request.args, stopped,
  });
  if (!made.ok) return made;

  // A restart between storing and stored() brings the same files back.
  const bound = await lib.boundClipSha1s(db, target);
  const clips = [];
  const bindings = [];
  let already = 0;
  let storeError = null;
  for (const c of made.clips) {
    if (bound.has(lib.sha1Of(c.buffer))) { already += 1; continue; }
    try {
      // eslint-disable-next-line no-await-in-loop
      const { clip, binding } = await lib.storeAndBindClip(db, {
        buffer: c.buffer,
        kind: clipKind,
        label: `${subjectKey} ${slot}${request.styleOrCue ? ` (${request.styleOrCue})` : ''}`,
        source: 'generated',
        prompt: made.prompt,
        styleOrCue: request.styleOrCue,
        seed: c.seed,
        durationMs: c.durationMs,
      }, target);
      clips.push(clip);
      bindings.push(binding);
    } catch (err) {
      storeError = storeError || err;
    }
  }
  // 400: the slot or its subject will not take the clip, now or later.
  if (!clips.length && !already) return { ok: false, error: storeError.message, retryable: storeError.status !== 400 };
  await made.stored({ clip_ids: clips.map((c) => c.id) });
  return {
    ok: true, clips, bindings, clip: clips[0] || null, ...(storeError && { partial: true, error: storeError.message }),
  };
}

module.exports = { generateForSlot, DEFAULT_SFX_VARIANTS };
