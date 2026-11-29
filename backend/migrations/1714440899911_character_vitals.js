exports.shorthands = undefined;

// The hp / mana / stamina a character left with, kept so that reconnecting is not a heal. It was
// memory only, so a server restart refilled everybody. One row per character, consumed by the next
// join and ignored once older than the authority's window (10 minutes). A null pool means "full".
// Runtime state, no backfill.
exports.up = (pgm) => {
  pgm.createTable('character_vitals', {
    character_id: { type: 'integer', primaryKey: true, references: 'characters', onDelete: 'CASCADE' },
    hp: { type: 'double precision' },
    hp_fraction: { type: 'double precision' },
    mana: { type: 'double precision' },
    stamina: { type: 'double precision' },
    dead: { type: 'boolean', notNull: true, default: false },
    saved_at: { type: 'timestamptz', notNull: true },
  });
};

exports.down = (pgm) => {
  pgm.dropTable('character_vitals');
};
