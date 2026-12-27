exports.shorthands = undefined;

// Pictures come from forge-assets. forge_jobs.result holds what became of a finished job
// (the stored picture, or why it was refused), so a restart never stores one twice.
// Art jobs that can still run (waiting, or failed and retryable by hand) move to forge.
exports.up = (pgm) => {
  pgm.addColumn('forge_jobs', { result: { type: 'jsonb' } });
  pgm.createIndex('forge_jobs', ['purpose', 'ref', 'id']);
  pgm.dropConstraint('art_jobs', 'art_jobs_backend_check');
  pgm.addConstraint('art_jobs', 'art_jobs_backend_check', "CHECK (backend IN ('connector', 'local', 'forge'))");
  pgm.sql("UPDATE art_jobs SET backend = 'forge', provider_id = NULL WHERE state <> 'done'");
};

exports.down = (pgm) => {
  pgm.sql("DELETE FROM art_jobs WHERE backend = 'forge'");
  pgm.dropConstraint('art_jobs', 'art_jobs_backend_check');
  pgm.addConstraint('art_jobs', 'art_jobs_backend_check', "CHECK (backend IN ('connector', 'local'))");
  pgm.dropIndex('forge_jobs', ['purpose', 'ref', 'id']);
  pgm.dropColumn('forge_jobs', 'result');
};
