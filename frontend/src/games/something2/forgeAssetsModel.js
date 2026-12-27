// Pure helpers for the Forge Assets tab.
export const CONCEPT_FIELDS = [
  { key: 'image', label: 'Picture style', help: 'Added to every picture: medium, line work, shading, colours, light.' },
  { key: 'figures', label: 'Characters and creatures', help: 'Camera angle, framing and background for figures.' },
  { key: 'world', label: 'Game world', help: 'What is being made and its setting. Read by the model that writes prompts.' },
  { key: 'maps', label: 'Map pictures', help: 'Used for maps instead of the picture style.' },
  { key: 'models', label: '3D models', help: 'Used for 3D models instead of the picture style.' },
];

// What a concept sounds like. Kept by the game: Forge Assets' concepts describe pictures only.
export const SOUND_FIELDS = [
  { key: 'voices', label: 'Creature voices', help: 'Cries, growls, roars and deaths.' },
  { key: 'effects', label: 'Other sounds', help: 'Hits, swings, spells and ambience.' },
  { key: 'music', label: 'Music', help: 'Added to the music style of each world.' },
];
export const MAX_SOUND_STYLE = 200;
export const soundDraft = (sound) => Object.fromEntries(SOUND_FIELDS.map(({ key }) => [key, sound?.[key] || '']));

const OPEN = ['sending', 'queued', 'running', 'processing'];
const LABELS = {
  sending: 'Sending', queued: 'Waiting', running: 'Being made', processing: 'Finishing',
  done: 'Done', failed: 'Failed', cancelled: 'Cancelled',
};
const TONES = { done: 'ok', failed: 'bad', cancelled: undefined };

export const isOpen = (job) => OPEN.includes(job?.state);
export const canCancel = (job) => isOpen(job) && job.state !== 'sending';
export const jobLabel = (state) => LABELS[state] || 'Unknown';
export const jobTone = (state) => (state in TONES ? TONES[state] : 'info');
export const pollEvery = (jobs) => ((jobs || []).some(isOpen) ? 5000 : 30000);

export function progressText(job) {
  const { done, total } = job?.progress || {};
  return isOpen(job) && total > 1 ? `${done || 0} of ${total}` : '';
}

// Own concepts first: they are the ones made for this game.
export function groupConcepts(concepts) {
  const byTitle = (a, b) => a.title.localeCompare(b.title);
  const list = concepts || [];
  return { own: list.filter((c) => !c.preset).sort(byTitle), presets: list.filter((c) => c.preset).sort(byTitle) };
}

export function draftFrom(concept, { copy = false } = {}) {
  const draft = { title: concept ? (copy ? `${concept.title} (copy)`.slice(0, 80) : concept.title) : '' };
  for (const { key } of CONCEPT_FIELDS) draft[key] = concept?.[key] || '';
  return draft;
}

export function draftError(draft) {
  const title = draft.title.trim();
  if (!title) return 'Give the concept a title.';
  if (title.length > 80) return 'The title can have at most 80 characters.';
  const long = CONCEPT_FIELDS.find(({ key }) => draft[key].length > 1000);
  return long ? `"${long.label}" can have at most 1000 characters.` : null;
}

export function statusText(status) {
  if (!status) return '';
  if (!status.connected) return status.message || 'Not connected.';
  const gpu = status.gpu ? `${status.gpu.vramFreeGiB} of ${status.gpu.vramTotalGiB} GB graphics memory free. ` : '';
  const queue = status.busy ? `Working now, ${status.waiting} waiting.` : 'Nothing running.';
  return `${gpu}${queue}`;
}
