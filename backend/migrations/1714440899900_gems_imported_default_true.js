/* eslint-disable camelcase */
// A NEW character has no browser-kept gems to claim: the one-time legacy import is for characters
// that existed before the server owned gems. The column default was false and creation never set it,
// so every new character could claim every gem it qualified for, free. Existing rows are unchanged.
exports.shorthands = undefined;

exports.up = (pgm) => {
  pgm.alterColumn('characters', 'gems_imported', { default: true });
};

exports.down = (pgm) => {
  pgm.alterColumn('characters', 'gems_imported', { default: false });
};
