// What the client does when the server refuses a cast (`skillRefused`).
//
// The client is optimistic: it starts the cooldown, takes the cost and (for a Druid)
// changes shape before the server has answered. A refusal means none of that happened,
// so it is put back here, and the player is told why.

const FIELDS = ["localMana", "localStamina", "activeForm"];

// The optimistic state, read off Game.
function read(game, skillId) {
  const state = { readyAt: game.skillCooldowns.get(skillId) };
  for (const field of FIELDS) state[field] = game[field];
  return state;
}

// Call before the cast changes anything...
export function beginCast(game, skillId) {
  return { skillId, before: read(game, skillId) };
}

// ...and once it has been sent.
export function noteCastSent(game, pending) {
  pending.after = read(game, pending.skillId);
  if (!game._pendingCasts) game._pendingCasts = new Map();
  game._pendingCasts.set(pending.skillId, pending);
}

// Undo the optimistic part of the last cast of `skillId`. A value is put back only while
// it still holds what the cast left there: anything a later server frame or cast has
// written since is newer than the snapshot and wins.
export function rollbackCast(game, skillId) {
  const pending = game._pendingCasts && game._pendingCasts.get(skillId);
  if (!pending) return false;
  game._pendingCasts.delete(skillId);
  const { before, after } = pending;
  if (game.skillCooldowns.get(skillId) === after.readyAt) {
    if (before.readyAt === undefined) game.skillCooldowns.delete(skillId);
    else game.skillCooldowns.set(skillId, before.readyAt);
  }
  for (const field of FIELDS) {
    if (before[field] !== after[field] && game[field] === after[field]) game[field] = before[field];
  }
  return true;
}

// Reasons where the server's own `error` text says more than the reason does.
const DETAILED = new Set(["amber", "form", "form_spell", "requirements_unmet", "weapon_mismatch", "not_learned"]);

const BY_REASON = {
  amber: "Sealed in amber",
  dead: "You cannot cast while dead",
  interrupted: "Cast interrupted: you are stunned or shocked",
  stunned: "Cast interrupted: you are stunned or shocked",
  silenced: "You are silenced and cannot cast",
  not_learned: "You have not learned that skill",
  weapon_mismatch: "Your weapon does not fit this skill",
  requirements_unmet: "You do not meet the requirements for this skill",
  form: "This skill needs another form",
  form_spell: "This skill needs another form",
  mana: "Not enough mana",
  stamina: "Not enough stamina",
  hp: "Not enough life",
  cooldown: "The skill is still on cooldown",
};

// The English key of the line to show; the caller passes it through t().
export function refusalText(msg) {
  const reason = msg && msg.reason;
  const error = msg && msg.error;
  const known = Object.prototype.hasOwnProperty.call(BY_REASON, reason);
  if (error && (DETAILED.has(reason) || !known)) return error;
  return known ? BY_REASON[reason] : "The skill could not be cast";
}
