// The loot filter's drop sound: when a ground item is first seen and its winning rule has a
// sound, play it once. Remembering ids outlives the ground-item store (which drops an item that
// leaves the neighbourhood and is rebuilt on every world), so walking back does not replay it.

import { verdictFor } from "./lootFilter.js";

// The values the server accepts in rule.style.sound, besides null.
export const DROP_SOUNDS = ["chime", "bell", "drum"];
export const DROP_SOUND_GAP_MS = 400; // a pile of drops is one sound, not a blast
const REMEMBERED = 5000;

export const dropCueName = (sound) => `drop-${sound}`;

export class DropSounds {
  constructor() {
    this.heard = new Set();
    this.lastAt = -Infinity;
  }

  // `items`: the ground items now known. Returns the sound to play now, or null. A hidden item
  // has no style (see verdictFor), so it never sounds.
  take(items, filterState, typeOf, nowMs) {
    let sound = null;
    for (const item of items) {
      if (this.heard.has(item.id)) continue;
      this.heard.add(item.id);
      if (this.heard.size > REMEMBERED) this.heard.delete(this.heard.values().next().value);
      if (sound) continue;
      const style = verdictFor(item, filterState, typeOf).style;
      if (style && DROP_SOUNDS.includes(style.sound)) sound = style.sound;
    }
    if (!sound || nowMs - this.lastAt < DROP_SOUND_GAP_MS) return null;
    this.lastAt = nowMs;
    return sound;
  }
}
