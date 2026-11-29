// Regressions for a batch of verified client bugs, against a real Game with a recording
// fake authority client.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Game } from '../Game.js';
import { GAME_WIDTH, GAME_HEIGHT } from '../constants.js';
import { activePreset, verdictFor } from '../lootFilter.js';
import * as ed from '../lootFilterEditor.js';
import { applyHit, newLootUi } from '../lootFilterUi.js';
import { layoutQuestLog, QUEST_GIVER_RANGE } from '../../systems/questLogPanel.js';
import { WorldAuthorityClient } from '../../net/WorldAuthorityClient.js';
import { t, setLang } from '../../i18n/i18n.js';
import { isMinimapToggleKey } from '../../../../Minimap.jsx';

const realWindow = globalThis.window;
const realPerf = globalThis.performance;

function makeGame() {
  const g = new Game();
  g.state = 'playing';
  g.chunked = true;
  g.localUserId = 'me';
  g.player.x = 1000;
  g.player.y = 1000;
  g.canvas = {
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: GAME_WIDTH, height: GAME_HEIGHT }),
    width: GAME_WIDTH, height: GAME_HEIGHT,
  };
  g.camera = { screenX: 0, screenY: 0, update: () => {} };
  g.chunkedMap = { isWalkable: () => true, speedAt: () => 1, biomeAt: () => null };
  g.streamer = { update: () => {}, isLoadedAt: () => true };
  g.creatures = { interpolate: () => {}, creatures: new Map(), applySnapshot: () => {} };
  g.projectiles = null;
  g._inputBuffer = [];
  g._fetchStatusVisuals = () => Promise.resolve([]);
  g.sent = [];
  g.breaks = [];
  g.online = true;
  g.authorityClient = {
    sendInput: () => ({ sent: false }),
    sendAmberBreak: (a) => { g.breaks.push(a); return true; },
    sendAmberReady: () => true,
    sendLootFilter: (config) => { if (!g.online) return false; g.sent.push(config); return true; },
    disconnect: () => { g.online = false; },
  };
  g.setupInput();
  return g;
}

const press = (g, key, code, extra = {}) => g._keydownHandler({ key, code, target: null, preventDefault() {}, ...extra });
const release = (g, key, code) => g._keyupHandler({ key, code, target: null });
const sealed = (a) => ({ tick: a, players: [{ id: 'me', x: 1000, y: 1000, hp: 100, maxHp: 100, amber: { a, ms: 20000, v: null } }] });
const preset = (g) => activePreset(g.lootFilterState.config);

beforeEach(() => {
  vi.useFakeTimers();
  globalThis.window = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
  globalThis.performance = { now: () => 5000 };
});
afterEach(() => {
  setLang('en');
  vi.useRealTimers();
  globalThis.window = realWindow;
  globalThis.performance = realPerf;
});

describe('1. arrival protection and a movement key already held', () => {
  it('a key held from before the seal does not break it; a fresh press does', () => {
    const g = makeGame();
    press(g, 'w', 'KeyW');
    g._onWorldState(sealed(1));
    g.update(0.05);
    g.update(0.05);
    expect(g.breaks).toEqual([]);
    release(g, 'w', 'KeyW');
    g.update(0.05);
    press(g, 'w', 'KeyW');
    g.update(0.05);
    expect(g.breaks).toEqual([1]);
  });

  it('a key first heard as auto-repeat is a held one', () => {
    const g = makeGame();
    g._onWorldState(sealed(2));
    press(g, 'w', 'KeyW', { repeat: true });
    g.update(0.05);
    expect(g.breaks).toEqual([]);
  });

  it('a second key pressed beside the held one breaks', () => {
    const g = makeGame();
    press(g, 'w', 'KeyW');
    g._onWorldState(sealed(3));
    g.update(0.05);
    press(g, 'd', 'KeyD');
    expect(g.breaks).toEqual([3]);
  });
});

describe('2. no skills while the Loot Filter is open', () => {
  it('hotbar keys, held repeats and channels are ignored', () => {
    const g = makeGame();
    const cast = vi.spyOn(g, '_activateHotbarSkill').mockImplementation(() => {});
    press(g, 'l', 'KeyL');
    press(g, '1', 'Digit1');
    g.constantAttack = true;
    g.hotbarSkills = new Map([[1, { id: 'x' }]]);
    g._tickConstantSkills();
    expect(cast).not.toHaveBeenCalled();
    release(g, '1', 'Digit1');
    press(g, 'l', 'KeyL');
    press(g, '1', 'Digit1');
    expect(cast).toHaveBeenCalledWith(1);
  });

  it('a mouse-bound slot is ignored', () => {
    const g = makeGame();
    const cast = vi.spyOn(g, '_activateHotbarSkill').mockImplementation(() => {});
    g.keybinds = { ...(g.keybinds || {}), slot2: 'mouse2' };
    g.openLootFilter();
    g._mouseDownHandler({ button: 2, clientX: 5, clientY: 5, preventDefault() {}, stopPropagation() {} });
    expect(cast).not.toHaveBeenCalled();
  });
});

describe('3. loot filter list limits', () => {
  it('the editor stops adding at 50 but still removes', () => {
    let c = ed.addRule(ed.addStarterPreset({ activeId: 'default', presets: [{ id: 'default', name: 'Default', rules: [] }] }));
    const id = activePreset(c).rules[0].id;
    for (let i = 1; i <= 55; i += 1) c = ed.toggleAffix(ed.toggleTypeId(c, id, i), id, i);
    const cond = () => activePreset(c).rules[0].conditions;
    expect(cond().typeIds).toHaveLength(ed.MAX_LIST);
    expect(cond().affixIds).toHaveLength(ed.MAX_LIST);
    c = ed.toggleTypeId(c, id, 1);
    expect(cond().typeIds).toHaveLength(ed.MAX_LIST - 1);
  });

  it('clicking a 51st entry says why', () => {
    let c = ed.addRule({ activeId: 'default', presets: [{ id: 'default', name: 'Default', rules: [] }] });
    for (let i = 1; i <= 50; i += 1) c = ed.toggleTypeId(c, 'r1', i);
    const host = { lootFilterState: { config: c }, lootUi: { ...newLootUi(), ruleId: 'r1' }, saveLootFilter: vi.fn(), showToast: vi.fn() };
    applyHit(host, { kind: 'lfpick-item', pick: 'type', id: 99 });
    expect(host.saveLootFilter).not.toHaveBeenCalled();
    expect(host.showToast).toHaveBeenCalled();
  });

  it('a refused config is replaced by the last accepted one', () => {
    const g = makeGame();
    const good = { activeId: 'default', presets: [{ id: 'default', name: 'Good', rules: [] }] };
    g._setLootFilter(good);
    g.saveLootFilter({ ...good, presets: [{ ...good.presets[0], name: 'Bad' }] });
    vi.advanceTimersByTime(500);
    g._onLootFilterRejected({ message: 'typeIds has more than 50 entries' });
    expect(preset(g).name).toBe('Good');
  });

  it("the server's own failure keeps the edit for a resend", () => {
    const g = makeGame();
    g.saveLootFilter({ activeId: 'default', presets: [{ id: 'default', name: 'Mine', rules: [] }] });
    vi.advanceTimersByTime(500);
    g._onLootFilterRejected({ message: 'Could not save the filter' });
    expect(preset(g).name).toBe('Mine');
    g._flushLootFilter();
    expect(g.sent).toHaveLength(2);
  });
});

describe('4. filter edits with the socket down', () => {
  const cfg = (name) => ({ activeId: 'default', presets: [{ id: 'default', name, rules: [] }] });

  it('stays pending, survives the joined frame and is sent then', () => {
    const g = makeGame();
    g.online = false;
    g.saveLootFilter(cfg('offline edit'));
    vi.advanceTimersByTime(500);
    g._setLootFilter(cfg('old server copy'));
    expect(preset(g).name).toBe('offline edit');
    g.online = true;
    g._flushLootFilter();
    expect(g.sent.map((c) => c.presets[0].name)).toEqual(['offline edit']);
  });

  it('destroy() sends what is pending and leaves no timer', () => {
    const g = makeGame();
    g.audio = null;
    globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
    g.saveLootFilter(cfg('last'));
    g.destroy();
    expect(g.sent).toHaveLength(1);
    expect(g._lfTimer).toBeNull();
  });
});

describe('5. the Starter preset', () => {
  it('hides white gear only', () => {
    const c = ed.addStarterPreset({ activeId: 'default', presets: [{ id: 'default', name: 'Default', rules: [] }] });
    const state = { config: c, version: 1 };
    const types = { 1: 'weapon', 2: 'armor', 3: 'stone', 4: 'consumable' };
    const hidden = (typeId) => verdictFor({ typeId, rarity: 'white' }, state, (id) => ({ category: types[id] })).hidden;
    expect([1, 2, 3, 4].map(hidden)).toEqual([true, true, false, false]);
  });
});

describe('6 + 7. canvas text fields and the HUD', () => {
  it('M is a letter while a canvas field has focus', () => {
    const g = makeGame();
    expect(g.isTextEntryFocused()).toBe(false);
    g.openLootFilter();
    g.lootUi.focus = 'preset';
    expect(g.isTextEntryFocused()).toBe(true);
    g.closeLootFilter();
    g.passiveTreeOpen = true;
    g.passiveSearchFocused = true;
    expect(g.isTextEntryFocused()).toBe(true);
    const m = { key: 'm', code: 'KeyM', target: {} };
    expect(isMinimapToggleKey(m, false, true)).toBe(false);
    expect(isMinimapToggleKey(m, false, false)).toBe(true);
  });

  it('the Loot Filter clears the DOM HUD', () => {
    const g = makeGame();
    g.openLootFilter();
    expect(g.isHudClearWindowOpen()).toBe(true);
    g.closeLootFilter();
    expect(g.isHudClearWindowOpen()).toBe(false);
  });
});

describe('8. quest buttons away from a quest giver', () => {
  const available = { id: 1, key: 'a', status: 'available', act: 1, title: 'A', description: 'd' };
  const pick = { id: 2, key: 'p', status: 'active', objective_type: 'pick', choices: [{ key: 'x' }], act: 1, title: 'P', description: 'd' };
  const choice = { id: 3, key: 'c', status: 'active', objective_type: 'choice', progress_count: 1, target_count: 1, act: 4, title: 'C', description: 'd' };
  const kinds = (quest, nearQuestGiver) => layoutQuestLog({ quests: [quest], activeQuestKey: quest.key, pickChoices: { p: 'x' }, nearQuestGiver })
    .hitAreas.map((a) => a.kind).filter((k) => k.startsWith('quest_') && k !== 'quest_toggle_track');

  it('offers nothing but Abandon', () => {
    expect(kinds(available, false)).toEqual([]);
    expect(kinds(pick, false)).toEqual(['quest_abandon']);
    expect(kinds(choice, false)).toEqual([]);
    expect(kinds(available, true)).toEqual(['quest_accept']);
    expect(kinds(pick, true)).toEqual(['quest_pick_choice', 'quest_complete', 'quest_abandon']);
    const l = layoutQuestLog({ quests: [available], nearQuestGiver: false });
    expect(l.actionButtons.find((b) => b.kind === 'quest_accept').disabled).toBe(true);
  });

  it('the Game measures from the player centre against the joined givers', () => {
    const g = makeGame();
    const cx = g.player.x + g.player.width / 2;
    const cy = g.player.y + g.player.height / 2;
    g.questGivers = [{ x: cx + QUEST_GIVER_RANGE, y: cy }];
    expect(g._nearQuestGiver()).toBe(true);
    g.questGivers = [{ x: cx + QUEST_GIVER_RANGE + 1, y: cy }];
    expect(g._nearQuestGiver()).toBe(false);
  });
});

describe('9. portalBlocked', () => {
  it('reaches its callback', () => {
    const onPortalBlocked = vi.fn();
    const client = new WorldAuthorityClient({ url: 'ws://x', token: 't', onPortalBlocked });
    client._handleMessage({ type: 'portalBlocked', message: 'Guards block the way.' });
    expect(onPortalBlocked).toHaveBeenCalledWith(expect.objectContaining({ message: 'Guards block the way.' }));
  });
});

describe('10. server messages and own filter names in Ukrainian', () => {
  it('translates fixed and parametrised messages', () => {
    setLang('uk');
    for (const msg of [
      'requires level 12', 'requires 20 STR', 'requires 20 strength', 'that item goes in head',
      'This chest is empty for you - it fills again in 4:05',
      'Old Altar: nothing to do here right now (no active quest needs it, or you already used it).',
      'Quest reward dropped at your feet: long sword', 'Sealed in amber', 'You are sealed in amber',
      'equip failed', 'unsocket failed', 'Charm refused: over_budget', 'Charm refused: bosses cannot be charmed',
      'Guards block the way.', 'two-handed weapon needs the main hand', 'choose a scroll and a weapon',
      'a blessed scroll only works past +4', 'you can buy at most 10 scrolls at a time',
      'this weapon is already +10', 'this skill is already level 15', 'that skill changed, try again',
      'Iron Helm would no longer meet its requirements', 'weapons go in a hand slot',
    ]) {
      expect(t(msg), msg).toMatch(/[а-яіїєґ]/i);
      expect(t(msg), msg).not.toMatch(/requires|failed|refused|nothing|dropped|goes in/);
    }
    expect(t('requires 20 strength')).toBe('потрібно 20 СИЛ');
    expect(t('that item goes in head')).toContain('Голова');
  });

  it('shows client-made names translated and keeps the stored data', () => {
    setLang('uk');
    for (const n of ['Default', 'Starter', 'Rule 3', 'Unique drops', 'Rare drops', 'Magic drops', 'Hide ordinary gear', 'Starter 2']) {
      expect(ed.displayName(n), n).toMatch(/[а-яіїєґ]/i);
    }
    expect(ed.displayName('weapon')).toBe('weapon');
    // Opening the rename field and leaving it must not store the translation.
    const g = makeGame();
    g.openLootFilter();
    applyHit(g, { kind: 'lfpreset-rename' });
    applyHit(g, { kind: 'lfautoloot' });
    expect(preset(g).name).toBe('Default');
  });
});

describe('11. show-all bound to Space', () => {
  it('is held while Space is down', () => {
    const g = makeGame();
    g.keybinds = { ...(g.keybinds || {}), showLoot: 'space' };
    press(g, ' ', 'Space');
    expect(g._lootShowAllHeld()).toBe(true);
    release(g, ' ', 'Space');
    expect(g._lootShowAllHeld()).toBe(false);
  });
});

describe('12. rename quirks', () => {
  const open = () => {
    const g = makeGame();
    g.openLootFilter();
    applyHit(g, { kind: 'lfrule-add' });
    return g;
  };

  it('moving to the rule name keeps the typed preset name', () => {
    const g = open();
    applyHit(g, { kind: 'lfpreset-rename' });
    g.lootUi.draft = 'Typed';
    applyHit(g, { kind: 'lfrule-rename' });
    expect(preset(g).name).toBe('Typed');
    expect(g.lootUi.focus).toBe('rule');
  });

  it('clicking the focused field again keeps the draft', () => {
    const g = open();
    applyHit(g, { kind: 'lfpreset-rename' });
    g.lootUi.draft = 'half';
    applyHit(g, { kind: 'lfpreset-rename' });
    expect(g.lootUi.draft).toBe('half');
  });

  it('a click outside every hit area leaves the field', () => {
    const g = open();
    applyHit(g, { kind: 'lfrule-rename' });
    g.lootUi.draft = 'Kept';
    g.renderSystem = { _lfHitAreas: [] };
    g._mouseDownHandler({ button: 0, clientX: 1, clientY: 1, preventDefault() {} });
    expect(g.lootUi.focus).toBeNull();
    expect(preset(g).rules[0].name).toBe('Kept');
  });

  it('Escape closes the picker before the window', () => {
    const g = open();
    applyHit(g, { kind: 'lfpick-open', pick: 'type' });
    g.lootUi.focus = null;
    press(g, 'Escape', 'Escape');
    expect(g.lootUi.picker).toBeNull();
    expect(g.lootFilterOpen).toBe(true);
    press(g, 'Escape', 'Escape');
    expect(g.lootFilterOpen).toBe(false);
  });
});
