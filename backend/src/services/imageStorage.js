// How a picture is kept in the object store: its key, and its empty border removed.
const { trimToContent } = require('./pngTrim.js');

// Tiles are never cropped. A picture that cannot be cropped is stored as it came.
function trimForStorage(buffer, kind) {
  if (kind === 'tile') return { buffer, ratio: 1, skipped: 'tile' };
  let out = null;
  try {
    out = trimToContent(buffer);
  } catch {
    out = null;
  }
  if (!out) return { buffer, ratio: 1, skipped: 'unreadable' };
  return { buffer: out.buffer, ratio: out.ratio, skipped: null };
}

function storageKey({ bucket, kind, subject, jobId, file = 'static.png' }) {
  const safe = String(subject).replace(/[^A-Za-z0-9_-]/g, '_');
  if (kind === 'tile') return `${bucket}/tiles/${safe}/${jobId}/${file}`;
  if (kind === 'object') return `${bucket}/objects/${safe}/${jobId}/${file}`;
  return `${bucket}/${safe}/${jobId}/${file}`;
}

module.exports = { trimForStorage, storageKey };
