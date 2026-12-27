exports.shorthands = undefined;

// Every job sent to the forge-assets service. A row is written before the job is sent, so a
// restart can pick open jobs up again. `sending` = no job id recorded yet; the other states
// are the service's own. Runtime state, not exported and no backfill.
exports.up = (pgm) => {
  pgm.createTable('forge_jobs', {
    id: { type: 'serial', primaryKey: true },
    tool: { type: 'text', notNull: true },
    purpose: { type: 'text', notNull: true },
    ref: { type: 'text', notNull: true, default: '' },
    asset_name: { type: 'text', notNull: true, unique: true },
    concept: { type: 'text', notNull: true },
    request: { type: 'jsonb', notNull: true },
    forge_job_id: { type: 'uuid', unique: true },
    state: {
      type: 'text',
      notNull: true,
      default: 'sending',
      check: "state IN ('sending', 'queued', 'running', 'processing', 'done', 'failed', 'cancelled')",
    },
    progress: { type: 'jsonb' },
    versions: { type: 'jsonb', notNull: true, default: pgm.func("'[]'::jsonb") },
    error: { type: 'text' },
    created_by: { type: 'integer', references: 'users', onDelete: 'SET NULL' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    finished_at: { type: 'timestamptz' },
  });
  // One open job per thing being made: a double click cannot start two.
  pgm.createIndex('forge_jobs', ['purpose', 'ref'], {
    name: 'forge_jobs_one_open_per_ref',
    unique: true,
    where: "state NOT IN ('done', 'failed', 'cancelled')",
  });
};

exports.down = (pgm) => {
  pgm.dropTable('forge_jobs');
};
