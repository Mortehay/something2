// A hero's death: the body stays where it fell, and the player who died watches it
// before the respawn point is shown. The server has already healed and moved them.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Game, DEATH_VIEW_HOLD_MS } from "../Game.js";
import { EntityAnimState } from "../../systems/entityAnimState.js";
import { CreatureManager } from "../../entities/CreatureManager.js";
import { DEATH_FRAME_MS } from "../../systems/sheetActions.js";

const FRAMES = 4;
const VIEW_MS = FRAMES * DEATH_FRAME_MS + DEATH_VIEW_HOLD_MS;
const realWindow = globalThis.window;

function sheet(actions) {
  const rows = [];
  const frames = {};
  actions.forEach((action, row) => {
    rows.push({ row, action, direction: "s", frames: FRAMES });
    for (let i = 0; i < FRAMES; i += 1) frames[`${action}/s/${i}`] = [i * 10, row * 10, 10, 10];
  });
  return { rows, frames };
}

const HERO = "player:mage:1";
function makeGame(manifest = sheet(["idle", "death"])) {
  const g = new Game();
  const visual = { renderMode: "animated", sprite: { atlas_key: "a", manifest } };
  g.state = "playing";
  g.chunked = true;
  g.localUserId = 1;
  g.player = { x: 300, y: 400, width: 64, height: 64, hp: 5, maxHp: 10, facing: "se", imageKey: HERO, ...visual };
  g._inputBuffer = [];
  g.chunkedMap = null;
  g.entityAnim = new EntityAnimState();
  g.appearanceVisuals = new Map([[HERO, visual]]);
  g.creatures = new CreatureManager({});
  g._bindCreatureAnim(g.creatures);
  return g;
}
const me = { id: 1, x: 2000, y: 2000, hp: 10, maxHp: 10 };
const other = { id: 2, x: 500, y: 600, hp: 3, maxHp: 10, facing: "se", className: "Mage", appearanceVariant: 1 };
const died = (id, x, y) => ({ e: "death", a: `p:${id}`, x, y });
const state = (players, sfx) => ({ tick: 1, players, sfx });
const bodies = (g) => g.corpses.live(performance.now()).map((c) => [c.id, c.x, c.y]);

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.window = { addEventListener: () => {}, removeEventListener: () => {} };
});
afterEach(() => {
  vi.useRealTimers();
  globalThis.window = realWindow;
});

describe("another player dies", () => {
  it("leaves the body where they fell, even when the respawn took them out of the list", () => {
    const g = makeGame();
    g._onWorldState(state([me, other]));
    g._onWorldState(state([me], [died(2, 532, 632)]));
    expect(bodies(g)).toEqual([["p:2", 500, 600]]);
    expect(g._deathView).toBe(null);
  });

  it("leaves nothing without a death row, with the animation off, or for someone never seen", () => {
    const plain = makeGame(sheet(["idle"]));
    plain._onWorldState(state([me, other]));
    plain._onWorldState(state([me], [died(2, 532, 632)]));
    expect(bodies(plain)).toEqual([]);

    const off = makeGame();
    off._animOn = (k) => k !== "death";
    off._onWorldState(state([me, other]));
    off._onWorldState(state([me], [died(2, 532, 632)]));
    expect(bodies(off)).toEqual([]);

    const unseen = makeGame();
    unseen._onWorldState(state([me], [died(9, 532, 632)]));
    expect(bodies(unseen)).toEqual([]);
  });
});

describe("the local player dies", () => {
  it("keeps the view on the body, then goes to the respawn point", () => {
    const g = makeGame();
    g._onWorldState(state([me], [died(1, 332, 432)]));
    expect(bodies(g)).toEqual([["p:1", 300, 400]]);
    expect(g._viewTarget()).toMatchObject({ x: 300, y: 400, width: 64, height: 64 });
    expect(g.player.hp).toBe(10);
    vi.advanceTimersByTime(VIEW_MS - 1);
    expect(g._deathView).not.toBe(null);
    vi.advanceTimersByTime(1);
    expect(g._viewTarget()).toBe(g.player);
  });

  it("floats no heal number over the body", () => {
    const g = makeGame();
    g.uiPrefs = { minHealText: 5 };
    g._onWorldState(state([me]));
    g.player.hp = 0;
    g.spawnFloatingText = vi.fn();
    g._onWorldState(state([me], [died(1, 332, 432)]));
    expect(g.spawnFloatingText).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VIEW_MS);
    g.player.hp = 1;
    g._onWorldState(state([me]));
    expect(g.spawnFloatingText).toHaveBeenCalledTimes(1);
  });

  it("neither attacks nor casts while the view is on the body", () => {
    const g = makeGame();
    g.authorityClient = { sendAttack: vi.fn(), sendCastSkill: vi.fn(), disconnect: vi.fn() };
    g._onWorldState(state([me], [died(1, 332, 432)]));
    g._attackHeld = true;
    g._sendAttackAtCursor();
    g._activateHotbarSkill(1);
    expect(g.authorityClient.sendAttack).not.toHaveBeenCalled();
    expect(g.skillsOpen).not.toBe(true);
    expect(g._attackHeld).toBe(false);
  });

  it("holds the change of world until the body has been seen, whichever frame comes first", () => {
    const g = makeGame();
    g.onTransition = vi.fn();
    const msg = { type: "transition", toWorldId: "B", death: true };
    g._onTransitionFrame(msg);
    g._onWorldState(state([me], [died(1, 332, 432)]));
    expect(bodies(g)).toEqual([["p:1", 300, 400]]);
    expect(g.onTransition).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VIEW_MS);
    expect(g.onTransition).toHaveBeenCalledTimes(1);
    expect(g.onTransition.mock.calls[0][0]).toMatchObject({ toWorldId: "B" });
  });

  it("changes world at once for a doorway, and for a death that cannot be shown", () => {
    const door = makeGame();
    door.onTransition = vi.fn();
    door._onTransitionFrame({ type: "transition", toWorldId: "B" });
    expect(door.onTransition).toHaveBeenCalledTimes(1);

    const plain = makeGame(sheet(["idle"]));
    plain.onTransition = vi.fn();
    plain._onTransitionFrame({ type: "transition", toWorldId: "B", death: true });
    expect(plain.onTransition).toHaveBeenCalledTimes(1);
  });

  it("a destroyed game never changes world later", () => {
    const g = makeGame();
    g.canvas = { removeEventListener: () => {} };
    g.onTransition = vi.fn();
    globalThis.cancelAnimationFrame ||= () => {};
    g._onTransitionFrame({ type: "transition", toWorldId: "B", death: true });
    g.destroy();
    vi.advanceTimersByTime(VIEW_MS * 2);
    expect(g.onTransition).not.toHaveBeenCalled();
  });
});
