// The model behind the Generated Worlds tab. Pure, so it is testable without a DOM.

// Numbers as numbers; anything that does not parse is sent as typed, so the
// server's 400 names the field instead of a silent default replacing it.
const asNumber = (v) => {
  if (typeof v === 'number') return v;
  const s = String(v ?? '').trim();
  if (s === '') return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : v;
};
export function localRequestBody(form) {
  return {
    name: String(form.name ?? '').trim(),
    worlds: asNumber(form.worlds),
    target_per_screen: asNumber(form.target_per_screen),
    size: asNumber(form.size),
    chunk_size: asNumber(form.chunk_size),
    biome_cell: asNumber(form.biome_cell),
  };
}

// The generator's report, with problems and caveats kept apart: problems gate
// `ok`, caveats never do.
export function reportVerdict(report) {
  if (!report) return { ok: false, problems: [], caveats: [], totals: null };
  return {
    ok: report.ok === true,
    problems: Array.isArray(report.problems) ? report.problems : [],
    caveats: Array.isArray(report.caveats) ? report.caveats : [],
    totals: report.totals || null,
  };
}

// What a save error means for the UI: a 409 (`exists`) asks the admin to
// confirm the overwrite; anything else -- including the 409s `synced` and
// `authored`, which no overwrite can get past -- is a failure to show.
export function saveOutcome(err) {
  if (!err) return null;
  return err.code === 'exists' ? 'confirm_overwrite' : 'failed';
}
