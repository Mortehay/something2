exports.shorthands = undefined;

// Sounds come from forge-assets, which has one realistic engine and no provider
// rows, so a job no longer names an engine, a provider or a style's fill-ins.
exports.up = (pgm) => {
  pgm.dropConstraint('audio_jobs', 'audio_jobs_drain_group_check');
  pgm.sql("UPDATE audio_jobs SET drain_group = 'sfx' WHERE clip_kind = 'sfx'");
  pgm.addConstraint('audio_jobs', 'audio_jobs_drain_group_check', "CHECK (drain_group IN ('music', 'ambience', 'sfx'))");
  pgm.dropColumns('audio_jobs', ['engine', 'provider_id', 'slots']);
};

exports.down = (pgm) => {
  pgm.addColumns('audio_jobs', {
    engine: { type: 'text', check: "engine IN ('realistic', 'retro')" },
    provider_id: { type: 'integer', references: 'ai_providers', onDelete: 'SET NULL' },
    slots: { type: 'jsonb' },
  });
  pgm.dropConstraint('audio_jobs', 'audio_jobs_drain_group_check');
  pgm.sql("UPDATE audio_jobs SET drain_group = 'sfx_realistic', engine = 'realistic' WHERE clip_kind = 'sfx'");
  pgm.addConstraint('audio_jobs', 'audio_jobs_drain_group_check',
    "CHECK (drain_group IN ('music', 'ambience', 'sfx_realistic', 'sfx_retro'))");
};
