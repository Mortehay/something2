
exports.shorthands = undefined;

// One animated sprite being made with forge-assets for a creature or a hero look. The service
// keeps every version and every approval; this row says which step the sprite is at and which
// jobs were sent. `jobs` is written before a job is sent, with the ref it is sent under, so a
// restart sends the same request again and gets the same job. Runtime state, not exported.
exports.up = (pgm) => {
  pgm.createTable('forge_sprites', {
    id: { type: 'serial', primaryKey: true },
    entity_type_id: { type: 'integer', notNull: true, references: 'entity_types', onDelete: 'CASCADE' },
    appearance_variant: { type: 'smallint', check: 'appearance_variant BETWEEN 1 AND 5' },
    set_name: { type: 'text', unique: true },
    source: { type: 'text', notNull: true },
    description: { type: 'text', notNull: true },
    actions: { type: 'text[]', notNull: true },
    status: {
      type: 'text',
      notNull: true,
      default: 'waiting',
      check: "status IN ('waiting', 'views', 'review_views', 'animating', 'review_animations', 'done', 'failed', 'cancelled')",
    },
    jobs: { type: 'jsonb', notNull: true, default: pgm.func("'[]'::jsonb") },
    error: { type: 'text' },
    created_by: { type: 'integer', references: 'users', onDelete: 'SET NULL' },
    created_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
    updated_at: { type: 'timestamptz', notNull: true, default: pgm.func('now()') },
  });
  pgm.sql(`CREATE UNIQUE INDEX forge_sprites_one_open_per_subject
             ON forge_sprites (entity_type_id, COALESCE(appearance_variant, 0))
             WHERE status NOT IN ('done', 'failed', 'cancelled')`);
};

exports.down = (pgm) => {
  pgm.dropTable('forge_sprites');
};
