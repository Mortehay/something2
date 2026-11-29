exports.shorthands = undefined;

// "A player dropped this ground item" lived only in server memory, so after a restart picking such
// an item up counted as finding it for a collect quest. Existing rows default to false: who dropped
// them is no longer known, and ground items expire on their own.
exports.up = (pgm) => {
  pgm.addColumn('world_items', {
    player_dropped: { type: 'boolean', notNull: true, default: false },
  });
};

exports.down = (pgm) => {
  pgm.dropColumn('world_items', 'player_dropped');
};
