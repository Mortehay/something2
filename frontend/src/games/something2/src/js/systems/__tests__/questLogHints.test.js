import { describe, it, expect } from "vitest";
import { layoutQuestLog, questGiverHint, repeatableXp } from "../questLogPanel.js";

const quest = (over) => ({
  id: 1, key: "q", title: "Q", status: "available", required_level: 1, exp_reward: 20, ...over,
});

describe("repeatable quest XP", () => {
  it("is at least the server's share of the level cost", () => {
    expect(repeatableXp({ repeat_kind: "daily" }, 20, 1000)).toBe(150);
    expect(repeatableXp({ repeat_kind: "weekly" }, 20, 1000)).toBe(500);
    expect(repeatableXp({ repeat_kind: "daily" }, 400, 1000)).toBe(400);
  });

  it("leaves one-time quests, empty rewards and an unknown cost alone", () => {
    expect(repeatableXp({ repeat_kind: "none" }, 20, 1000)).toBe(20);
    expect(repeatableXp({ repeat_kind: "daily" }, 0, 1000)).toBe(0);
    expect(repeatableXp({ repeat_kind: "daily" }, 20, null)).toBe(20);
  });

  it("is what the quest log lays out", () => {
    const layout = layoutQuestLog({ quests: [quest({ repeat_kind: "daily" })], xpToNext: 1000 });
    expect(layout.rewardExp).toBe(150);
  });
});

describe("where the quest giver is", () => {
  const pos = { x: 0, y: 0 };
  const givers = [
    { x: 6400, y: 6400, villageKey: "blackfen" },
    { x: -1280, y: -1280, villageKey: "sunscar" },
  ];

  it("names the quest's own village and the direction to it", () => {
    const hint = questGiverHint({ village_key: "blackfen" }, givers, pos);
    expect(hint).toContain("Blackfen");
    expect(hint).toContain("south");
  });

  it("falls back to the nearest giver", () => {
    expect(questGiverHint({}, givers, pos)).toContain("Sunscar");
  });

  it("names the village to travel to when this map has no giver", () => {
    expect(questGiverHint({ village_key: "vale-crossing" }, [], pos)).toContain("Vale Crossing");
  });

  it("rides on the locked accept button only", () => {
    const state = { quests: [quest({ village_key: "blackfen" })], questGivers: givers, playerPos: pos };
    const accept = (l) => l.actionButtons.find((b) => b.kind === "quest_accept");
    expect(accept(layoutQuestLog({ ...state, nearQuestGiver: false })).sub).toContain("Blackfen");
    expect(accept(layoutQuestLog({ ...state, nearQuestGiver: true })).sub).toBe(null);
  });
});
