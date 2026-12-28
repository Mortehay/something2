// SOMET-544. What kind of failure is this, and what should a human do about it?
//
// WHY THIS EXISTS. The art console could say a subject failed, but not whether
// that meant "the GPU box is unwell, this will succeed later" or "this subject
// cannot be drawn as configured". Those need opposite responses, and getting
// them backwards is expensive in both directions: requeueing a content failure
// burns generations to reproduce the same image, while NOT requeueing a
// provider failure strands a perfectly good subject forever.
//
// WHY BACKEND. The same question is asked by the admin page (grouping and
// buttons), by the requeue endpoint (refusing a pointless retry) and by the
// drain's circuit breaker (telling a dead provider from a bad subject). This
// repo already carries resolveMove duplicated byte-for-byte across the
// front/back split, and that is a standing hazard -- so the rule lives here
// and the ANSWER travels over the API. The page renders what it is told.
//
// THE SEED IS WHY `retryable` MATTERS. artJobQueue.seedFor derives a job's
// seed from (subject_kind, subject_key), deliberately, so that a regeneration
// reproduces the same image rather than rolling dice. That guarantee is
// exactly what makes a plain retry useless for a content failure: same
// subject, same seed, same pixels, same refusal. The escape hatch is the salt
// argument seedFor already takes -- hence 'reseed' as a distinct action.

const KINDS = {
  UNREACHABLE: 'unreachable',
  AUTH: 'auth',
  CONTENT_UNKEYED: 'content_unkeyed',
  CONTENT_CHECK: 'content_check',
  UNKNOWN: 'unknown',
};

// The first match wins.
const RULES = [
  {
    kind: KINDS.AUTH,
    match: (e) => /Forge Assets (refused our token|is not set up)/.test(e),
    label: 'Forge Assets refused the game',
    detail: 'Check FORGE_ASSETS_URL and FORGE_ASSETS_TOKEN; the Forge Assets tab shows whether it is connected.',
    action: 'fix_config',
    retryable: true,
  },
  {
    kind: KINDS.UNREACHABLE,
    match: (e) => /Forge Assets (did not answer|has a problem|is still busy)/.test(e),
    label: 'Forge Assets is not answering',
    detail: 'The asset computer is off, restarting or busy. Safe to requeue once the Forge Assets tab says Connected.',
    action: 'requeue',
    retryable: true,
  },
  {
    kind: KINDS.CONTENT_CHECK,
    match: (e) => /Forge Assets (found a problem in the picture|did not remove the background|sent a)/.test(e),
    label: 'Picture did not pass the check',
    detail: 'The picture was made but is not usable, for example the subject is cut off at the edge. '
      + 'A plain retry gives the SAME picture, because the seed is derived from the subject.',
    action: 'reseed',
    retryable: false,
  },
  {
    kind: KINDS.CONTENT_UNKEYED,
    match: (e) => /only \d+(?:\.\d+)?% transparent/i.test(e),
    label: 'Background was not removed',
    detail: 'The subject could not be separated from its background -- the result '
      + 'would be a square rather than an icon. Usually the subject fills the frame.',
    action: 'reseed',
    retryable: false,
  },
];

const UNKNOWN = {
  kind: KINDS.UNKNOWN,
  label: 'Unrecognised failure',
  detail: 'This error has not been seen before. Read it and decide; requeueing is '
    + 'offered because a transient error that is refused a retry strands the subject.',
  action: 'requeue',
  // Conservative in the direction that cannot destroy work: an extra failed
  // generation costs one attempt, whereas refusing to retry a transient error
  // loses the subject until someone notices.
  retryable: true,
};

function classify(lastError) {
  const e = String(lastError == null ? '' : lastError);
  if (!e) return { ...UNKNOWN, label: 'No error recorded' };
  const rule = RULES.find((r) => r.match(e));
  if (!rule) return UNKNOWN;
  const { match, ...rest } = rule;
  return rest;
}

// Failed rows -> one bucket per kind, each carrying its subjects.
//
// Ordered by how much a human can do about it: the things needing a decision
// come before the long list that will fix itself on the next requeue. A
// hundred provider faults scrolling above the one subject that needs thought
// is how the actionable item gets missed.
const ORDER = [KINDS.AUTH, KINDS.CONTENT_UNKEYED, KINDS.CONTENT_CHECK, KINDS.UNKNOWN, KINDS.UNREACHABLE];

function groupFailures(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const byKind = new Map();
  for (const row of rows) {
    const c = classify(row.last_error);
    if (!byKind.has(c.kind)) byKind.set(c.kind, { ...c, count: 0, subjects: [] });
    const g = byKind.get(c.kind);
    g.count += 1;
    // Capped: a batch can fail hundreds of subjects, and the page needs enough
    // to recognise them, not all of them. count stays exact.
    if (g.subjects.length < 25) {
      g.subjects.push({ kind: row.subject_kind, key: row.subject_key });
    }
    // The last error seen for this kind, verbatim -- the operator needs the
    // provider's own words, not only our label.
    g.example = row.last_error;
  }
  return [...byKind.values()].sort(
    (a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind),
  );
}

module.exports = { classify, groupFailures, KINDS };
