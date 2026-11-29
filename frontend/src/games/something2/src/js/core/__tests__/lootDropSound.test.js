import { describe, it, expect } from "vitest";
import { DropSounds, DROP_SOUNDS, DROP_SOUND_GAP_MS, dropCueName } from "../lootDropSound.js";
import { CUES } from "../../audio/castCues.js";
import { defaultFilterConfig, activePreset } from "../lootFilter.js";
import { addRule, setAction, setStyle } from "../lootFilterEditor.js";
import { newLootUi, applyHit } from "../lootFilterUi.js";
import { layoutLootFilterPanel } from "../../systems/lootFilterPanel.js";

function filterState(action = "show", sound = "bell") {
  let config = addRule(defaultFilterConfig());
  const id = activePreset(config).rules[0].id;
  config = setAction(setStyle(config, id, { sound }), id, action);
  return { config, version: 1 };
}
const item = (id) => ({ id, typeId: 1, rarity: "blue" });
const typeOf = () => ({ category: "weapon" });

describe("loot drop sound", () => {
  it("plays once for a new item and not on the next snapshot", () => {
    const drops = new DropSounds();
    expect(drops.take([item(1)], filterState(), typeOf, 0)).toBe("bell");
    expect(drops.take([item(1)], filterState(), typeOf, 10000)).toBe(null);
  });

  it("is silent for hidden items and rules without a sound", () => {
    expect(new DropSounds().take([item(1)], filterState("hide"), typeOf, 0)).toBe(null);
    expect(new DropSounds().take([item(1)], filterState("show", null), typeOf, 0)).toBe(null);
  });

  it("makes one sound out of a pile", () => {
    const drops = new DropSounds();
    expect(drops.take([item(1), item(2)], filterState(), typeOf, 0)).toBe("bell");
    expect(drops.take([item(3)], filterState(), typeOf, DROP_SOUND_GAP_MS - 1)).toBe(null);
    expect(drops.take([item(4)], filterState(), typeOf, DROP_SOUND_GAP_MS)).toBe("bell");
  });

  it("has a recipe for every sound", () => {
    for (const sound of DROP_SOUNDS) expect(CUES[dropCueName(sound)]).toBeTruthy();
  });

  it("is chosen and previewed in the editor", () => {
    const played = [];
    const host = {
      lootUi: newLootUi(),
      lootFilterState: filterState("show", null),
      saveLootFilter(config) { this.lootFilterState = { config, version: 2 }; },
      previewDropSound: (s) => played.push(s),
    };
    host.lootUi.ruleId = activePreset(host.lootFilterState.config).rules[0].id;
    const areas = () => layoutLootFilterPanel({ config: host.lootFilterState.config, ui: host.lootUi }).hitAreas;
    expect(areas().filter((h) => h.kind === "lfsound").map((h) => h.sound)).toEqual([null, ...DROP_SOUNDS]);
    expect(areas().some((h) => h.kind === "lfsound-preview")).toBe(false);
    applyHit(host, areas().find((h) => h.kind === "lfsound" && h.sound === "drum"));
    expect(activePreset(host.lootFilterState.config).rules[0].style.sound).toBe("drum");
    applyHit(host, areas().find((h) => h.kind === "lfsound-preview"));
    expect(played).toEqual(["drum", "drum"]);
  });
});
