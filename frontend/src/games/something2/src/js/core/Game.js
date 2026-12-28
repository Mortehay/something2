import { GAME_WIDTH, GAME_HEIGHT } from "./constants.js";
import { fitCanvasBox } from "./canvasFit.js";
import { RenderSystem } from "../systems/RenderSystem.js";
import { Player } from "../entities/Player.js";
import { ImageManager, TEXTURES_QUIET_MS } from "../managers/ImageManager.js";
import { Camera } from "./Camera.js";
import { ChunkedMap } from "./ChunkedMap.js";
import { ChunkStreamer } from "../net/ChunkStreamer.js";
import { makeChunkFetcher } from "../net/chunkFetcher.js";
import { CreatureManager } from "../entities/CreatureManager.js";
import { ProjectileManager } from "../entities/ProjectileManager.js";
import { GroundItemManager } from "../entities/GroundItemManager.js";
import { WorldAuthorityClient } from "../net/WorldAuthorityClient.js";
import { getStoredToken, parseJwt } from "../net/auth.js";
import { reconcile } from "../net/reconcile.js";
import { inputVector, movementKeys, facingFromVector } from "../entities/Player.js";
import { PLAYER_SPEED_EFFECTIVE } from "./constants.js";
import { sprintWanted, drainStamina } from "./sprint.js";
import { stepSprintWind, sprintEmitters } from "./sprintWind.js";
import { formFromBuffs } from "./activeForm.js";
import {
  getBuildGuide as lookupBuildGuide, getBuildGuides, loadBuildVariant, saveBuildVariant, MAIN_BUILD_ID,
  resolvePlan, buildProgress, hotbarStatus,
  loadFollowing, saveFollowing,
} from "./buildGuide.js";
import { selfSpeedMult, debuffHudEntries, resetSelfAura, newlyAppliedAuraNames } from "./auraDebuffs.js";
import { aimVector, cursorToWorld } from "./aim.js";
import { nearQuestGiver } from "../systems/questLogPanel.js";
import { createInventory, applyJoined, applyEquipment, canEquipClient, typeOf, addItem, removeItem } from "./inventory.js";
import { resolveDrop } from '../systems/inventoryPanel.js';
import {
    itemActionFor, canSocket, defaultHostFor, hostOfStone, stoneIdForUnsocket, DOUBLE_CLICK_MS, CONFIRM_WINDOW_MS, describeWhere,
} from '../systems/itemActions.js';
import { resolvePairedDrop } from '../systems/pairedDrop.js';
import { INVENTORY_X } from '../systems/storageWindows.js';
import { tradeReasonText } from '../systems/tradeWindow.js';
import { pickTradeTarget, hoverPlayerKey } from '../systems/tradeInvite.js';
import { reduceGoldField, goldFromText } from '../systems/tradeGoldField.js';
import {
    enchantPlan, needsConfirm, applyEnchantResult, enchantResultMessage, ENCHANT_CONFIRM_MS, skillUpgradePlan,
    enchantedDamage, enchantLevelOf,
} from '../systems/enchantUi.js';
import { forgeWeapons } from '../systems/forgePanel.js';
import {
    buildTreeIndex, hitNodeAt, clampZoom, zoomAbout, DEFAULT_ZOOM,
} from '../systems/passiveTreePanel.js';
import {
    fetchPassiveTree, allocatePassive, unallocatePassive, respecPassives, fetchRespecQuote, fetchStartClass,
} from '../net/passiveTreeClient.js';
import { chestsFromFrame, applyChestOpened } from "./worldChests.js";
import { remotePlayerFromFrame } from './worldPlayers.js';
import { appearanceDrawScale, appearanceImageKey, indexAppearanceVisuals } from './characterAppearance.js';
import { wavesFromFrame } from './worldWaves.js';
import { telegraphsFromFrame } from './worldTelegraphs.js';
import { hazardsFromFrame, marksFromFrame } from './worldHazards.js';
import { trapsFromFrame } from './worldTraps.js';
import { addBlasts, pruneBlasts } from "./blasts.js";
import { indexBuffVisuals, snapshotBuffs } from "./buffAuras.js";
import { defaultFilterConfig } from "./lootFilter.js";
import { newLootUi, applyHit as lootFilterApplyHit, blur as lootFilterBlur, handleKey as lootFilterKey, handleWheel as lootFilterWheel, ensureSelection as lootFilterEnsure } from "./lootFilterUi.js";
import { indexStatusVisuals, shouldBreak, snapshotAmber, amberSheetFor, AMBER_FADE_MS } from "./amber.js";
// Minimum gap between status-visuals refetches for an unknown amber variant.
const STATUS_VISUALS_REFETCH_MS = 30000;
import { indexEffects, addEffects, pruneEffects, capParticles, spriteKey, beamDrawnByVisual } from "./vfx.js";
import { assetUrl } from "../net/assets.js";
import { shouldRepeatAttack, refusalStopsHold } from "./constantAttack.js";
import { DropSounds, dropCueName } from "./lootDropSound.js";
import { beginCast, noteCastSent, rollbackCast, refusalText } from "./castRefusal.js";
import { authorityWsUrl } from "../net/authorityUrl.js";
import {
    emptyExtras, frameCarriesStats, mergeFrameStats, mergeSeedStats,
    mergeLevelInfo, buildCharacterView,
} from "./progressionExtras.js";
import { fetchProgression } from "../net/progressionClient.js";
import { AudioEngine } from "../audio/AudioEngine.js";
import { fetchWorldAudio } from "../audio/audioClient.js";
import { loadVolumes } from "../audio/audioSettings.js";
import { screenRadiusWorld } from "../audio/screenRadius.js";
import {
    getSkillById, isTransformationSkill,
    isDruidExclusiveSkill, resolveSkillVfx, checkGemRequirements,
    getSkillPrice, SKILLS_BY_ID,
} from "./skillsData.js";
import {
    loadHotbarForCharacter, saveHotbarForCharacter,
    loadUnlockedSkillsForCharacter,
} from "./hotbarStorage.js";
import { createSkillVisual, updateSkillVisuals, pruneSkillVisuals } from "./skillVisuals.js";
import { partyMarkersOf } from "./partyMarkers.js";
import { worldBossHereOnly, worldBossCountdown, worldBossArenaHere, worldBossForMinimap } from "./worldBossVisibility.js";
import { API_URL } from "../../../../../config.js";
import { GameArt } from "../systems/gameArt.js";
import { fetchGameArt } from "../net/gameArtClient.js";
import { fetchAllQuests, fetchCharacterQuests, startQuest, completeQuest, abandonQuest, fetchQuestRoute } from "../net/questsClient.js";
import { fetchAchievements, setActiveTitle } from "../net/achievementsClient.js";
import { findWorldBossCreature } from "./worldBossMatch.js";
import { EntityAnimState, noteFrameEvents } from "../systems/entityAnimState.js";
import { CorpseStore, aoiFilter, makePlayerCorpse } from "../systems/corpses.js";
import { DEATH_FRAME_MS } from "../systems/sheetActions.js";
import { loadUiPrefs, saveUiPrefs, normalizeUiPrefs } from "./uiPrefs.js";
import { questMarkerFor, villageMarkers } from "./questMarkers.js";
import { lockedToastText } from "../systems/shopReputation.js";
import { t, tn } from "../i18n/i18n.js";
import { essentialArtKeys, nearbyCreatureArtKeys, isHostileCreature } from "../systems/entryArt.js";

// How long the view stays on the player's own body once it lies still.
export const DEATH_VIEW_HOLD_MS = 700;

// SOMET-742. How long entering a world waits for art before opening anyway with
// the renderer's placeholders. The second wait has a character in the world.
// How long a join waits. Silence means a dead socket, so that fails fast; once the
// server has answered, its joined frame may just be slow to arrive (0.2 MB).
const JOIN_TIMEOUT_MS = 5000;
const JOIN_ANSWERED_TIMEOUT_MS = 30000;
const ESSENTIAL_ART_WAIT_MS = 15000;
const NEARBY_ART_WAIT_MS = 3000;
const NEARBY_CREATURE_RADIUS = 1500;

// Fallback weapon name shown when nothing is equipped in main_hand yet
// (mirrors the server's DEFAULT_WEAPON_NAME in authority/items.js).
//
// SOMET-509: was "dagger". Under equal starts a character is handed nothing, so
// the empty-hands case stopped being rare -- it is now every new player for the
// whole opening stretch -- and naming a weapon they do not have, whose damage is
// nearly three times what they are actually swinging, would be a lie.
//
// SAID PLAINLY, BECAUSE IT WOULD BE EASY TO OVERCLAIM THIS: fixing the constant
// changes nothing on screen TODAY. `weaponName` is computed below, passed into
// RenderSystem.renderHud, and never drawn -- renderHud destructures it and no
// call site reads it (checked across the whole frontend). So this is not a HUD
// fix; it is keeping a mirror constant true so that whoever does wire the HUD
// up inherits the right name instead of a stale one.
//
// The server-side row is authored by migration 1714440517000, and
// items.js#DEFAULT_WEAPON_NAME names it there; keep the two in step.
const DEFAULT_WEAPON_NAME = "unarmed";

// Native Map shadowed by the world Map import above; alias to keep the
// distinction obvious at the call sites.
const NativeMap = globalThis.Map;

// A press that never travels this far is a CLICK, not a drag. Without the
// threshold every click on a cell would arm a drag, and the select-then-click-
// a-slot flow the panel has always had would stop working.
const DRAG_THRESHOLD_PX = 4;

// SOMET-493: how long a clicked inspect target stays pinned once the cursor
// leaves it. Long enough to read three lines and two bars, short enough that a
// forgotten pin clears itself rather than becoming a card the player has to
// work out how to dismiss.
const INSPECT_PIN_MS = 6000;
// How long a merchant or chest open request stays answerable. `interact` has
// replies that never mention the shop, so a request nothing answered must not
// linger until some later frame looks like its answer. Well above any real round
// trip; a player whose frame took longer than this just presses the key again.
const OPEN_REQUEST_TTL_MS = 5000;
// Authority socket auto-reconnect: attempts before asking for a reload, and how
// long one attempt may wait for the server's `joined` before it counts as failed.
const RECONNECT_MAX = 6;
// Amber Stance: what the prediction and the input sender see while sealed.
const NO_KEYS = Object.freeze({});
const RECONNECT_JOIN_TIMEOUT_MS = 8000;

// Healing up to this many HP at once is passive regeneration noise: no floating
// text. Anything above it (a potion, a heal spell) is shown.
export const MIN_HEAL_TEXT = 5;
// `threshold` is the player's own setting (uiPrefs.minHealText); 5 by default.
export const shouldShowHealText = (heal, threshold = MIN_HEAL_TEXT) => heal > threshold;

export const DEFAULT_KEYBINDS = {
    slot1: '1',
    slot2: '2',
    slot3: '3',
    slot4: '4',
    slot5: '5',
    slot6: '6',
    slot7: '7',
    slot8: '8',
    slot9: '9',
    inventory: 'i',
    character: 'c',
    passiveTree: 'p',
    skills: 'k',
    questLog: 'j',
    achievements: 'h',
    buildGuide: 'u',
    // The loot filter window, and the hold-to-reveal key (every item on the ground, hidden ones too).
    lootFilter: 'l',
    showLoot: 'alt',
    interact: 'e',
    bank: 'b',
    openChest: 'f',
    pickup: 'g',
    teleport: 't',
    // T is the teleport key, so a trade starts on the nearest free letter.
    trade: 'r',
};

// Saved binds laid over the defaults. The one place both readers (the game and
// the Settings panel) and setKeybinds go through. `trade` defaults to R, which an
// existing player may already have given to another action: then trade stays
// unbound ('') unless they saved a `trade` of their own, so their binding keeps
// working. An empty bind matches no key (isKey rejects it).
export function mergeKeybinds(saved) {
    const src = (saved && typeof saved === 'object') ? saved : {};
    const merged = { ...DEFAULT_KEYBINDS, ...src };
    if (src.trade === undefined) {
        const rTaken = Object.entries(src).some(([action, bound]) => action !== 'trade'
            && String(bound ?? '').toLowerCase().trim() === DEFAULT_KEYBINDS.trade);
        if (rTaken) merged.trade = '';
    }
    // LMB is reserved for standard weapon attack / interaction.
    // Sanitize any hotbar slot that was accidentally bound to mouse1/LMB.
    for (let s = 1; s <= 9; s++) {
        const b = String(merged[`slot${s}`] || '').toLowerCase().trim();
        if (b === 'mouse1' || b === 'lmb' || b === 'left' || b === 'left click') {
            merged[`slot${s}`] = `${s}`;
        }
    }
    return merged;
}

export function getMouseKeyNames(button) {
    if (button === 0) return ['mouse1', 'lmb', 'left', 'left click'];
    if (button === 1) return ['mouse3', 'mmb', 'middle', 'middle click'];
    if (button === 2) return ['mouse2', 'rmb', 'right', 'right click'];
    if (button === 3) return ['mouse4', 'back'];
    if (button === 4) return ['mouse5', 'forward'];
    return [`mouse${button + 1}`];
}

export function matchesMouseKey(boundKey, button) {
    if (!boundKey) return false;
    const b = String(boundKey).toLowerCase().trim();
    const names = getMouseKeyNames(button);
    return names.includes(b);
}

// SOMET-622: the keydown listener sits on window, so it also hears keys typed
// into admin form fields rendered alongside the game. Those belong to the field.
// Non-text inputs (the in-game Settings checkboxes and volume sliders) keep
// focus after a click but take no typing, so they must not block game keys.
const NON_TEXT_INPUT_TYPES = new Set([
    'checkbox', 'radio', 'range', 'button', 'submit', 'reset', 'color', 'image', 'file',
]);

function isEditableTarget(target) {
    if (!target) return false;
    if (target.isContentEditable) return true;
    const tag = target.tagName;
    if (tag === 'INPUT') return !NON_TEXT_INPUT_TYPES.has(String(target.type || 'text').toLowerCase());
    return tag === 'TEXTAREA' || tag === 'SELECT';
}

export class Game {
    constructor() {
        console.log("Game constructor");
        this.canvas = null;
        this.ctx = null;
        this.imageManager = new ImageManager();

        this.player = new Player();
        this.camera = new Camera();
        // SOMET-606: server aura multiplier / HUD debuff rows (own state frame).
        this.selfSpeedMult = 1;
        this.auraDebuffRows = [];
        // SOMET-607 (S5): last frame's active debuff names, diffed every
        // frame to synthesize the one-shot 'apply' sfx -- see auraDebuffs.js.
        this.selfAuraNames = new Set();

        this.chunked = false;
        this.chunkedMap = null;
        this.streamer = null;

        this.keys = {};
        this.keybinds = this._loadKeybinds();
        this.lastTime = 0;
        this.state = 'menu';
        this.onStateChange = null;

        // Networking — set via setEngineClient. Something2.jsx only ever
        // calls this with (null, null) as teardown (the live path is
        // initChunked's WorldAuthorityClient below); kept only so that
        // teardown call has something to no-op against.
        this.engine = null;
        this.localUserId = null;
        this.remotePlayers = new NativeMap(); // user_id -> {x, y, hp}
        // SOMET-656: per-actor animation timing for box sprite sheets;
        // created per world in initChunked and shared with the renderer.
        this.entityAnim = null;
        // Client-only death animations (systems/corpses.js); cleared per world.
        this.corpses = new CorpseStore();
        // {x, y, width, height} of the local player's body while the view stays on it.
        this._deathView = null;
        this._deathViewTimer = null;
        this._deathTransition = null; // the change of world waiting for the view to end
        this.waves = [];              // SOMET-528, replaced by each world frame
        this.telegraphs = [];         // SOMET-608, same replace-every-frame rule
        // Boss ground that stays (lava, a ring of fire, a frost field) and delayed explosions on
        // players (a mark): both replaced by each world frame; see core/worldHazards.js.
        this.hazards = [];
        this.hazardsAt = 0;
        this.marks = [];
        this.lastServerTick = 0;

        // Combat (Slice 3b): local mana state from `state`, and the
        // projectile render store.
        this.localMana = null;
        this.localMaxMana = null;
        // SOMET-472. Set from the `joined` frame; false until then so a
        // pre-join frame draws the ordinary two-orb HUD.
        this.usesLifeCost = false;
        this.localStamina = null;
        this.localMaxStamina = null;
        this.projectiles = null;

        // AoE (Slice 3b-3b): active blast rings.
        // Detonations ride a single `state` frame and are never repeated, so
        // they are copied into this list on arrival and animated locally.
        this.blasts = [];

        // Live attack effects, and the library their names resolve against.
        this.vfx = [];
        this.vfxDefs = {};
        // SOMET-607 (S5): the aura visual library (ring/disc/particles),
        // indexed by name the same way vfxDefs is.
        this.auraDefs = {};
        // Character buff auras: the buff-visuals library by skill id, and the
        // main/other opacities. Empty until initChunked receives it.
        this.buffVisuals = {};
        this.buffVisualSettings = indexBuffVisuals(null).settings;
        // Amber Stance. statusVisuals: GET /api/status-visuals by subject key
        // (core/amber.js); empty draws the code fallback. `amber` is the own
        // snapshot's { a, ms, v } or null. The rest is per-arrival bookkeeping:
        // the arrival ready/break was sent for, whether initChunked finished
        // (join answered + preload + chunk under the player loaded), whether a
        // state frame has arrived since, a held-move latch (a key held since
        // before ready is not a fresh input), and the fades by player id.
        this.statusVisuals = {};
        // Refetching the list when a snapshot names a variant it lacks
        // (_amberWantVariant): one request in flight, a minimum gap, and never
        // again for a variant the server's own answer did not have approved.
        this._svInFlight = false;
        this._svFetchedAt = -Infinity;
        this._svMissing = new Set();
        this._resetAmber();

        // Inventory / paper-doll (Slice 3b-2a). `inventory` mirrors the
        // account-wide item catalog + owned items + equipment; the server is
        // authoritative for equip legality (see core/inventory.js).
        this.inventory = createInventory();
        this.inventoryOpen = false;
        this.inventorySelectedItemId = null;
        this.inventoryDrag = null;
        this.inventoryTab = 'all';
        this.inventoryPage = 0;

        // Skills panel & Hotbar (1-9)
        this.characterId = null;
        this.skillsOpen = false;
        this.skillsTab = 'all';
        this.skillsClassFilter = 'all';
        this.skillsPage = 0;
        this.selectedSkillId = null;
        this.skillDrag = null;
        this.skillHoverSlot = null;
        this.hotbarSkills = new Map();
        this.unlockedSkills = new Set();
        // Weapon enchanting + paid skill levels (server config and the character's levels).
        this.enchantCfg = null;
        this.skillLevelingCfg = null;
        this.skillLevels = {};
        this._enchantArmed = null;       // { itemId, until } -- the second click of a dangerous enchant
        this._lastEnchantSentAt = 0;
        this._lastUpgradeSentAt = 0;
        this.skillVisuals = [];
        this.floatingTexts = [];
        this._inputBuffer = [];
        this.activeForm = null;
        this.hotbarFlashSlot = null;
        this.hotbarFlashUntil = 0;
        this.skillCooldowns = new Map();

        // Quest Log (hotkey 'J') & Open World Storyline
        this.questLogOpen = false;
        // Achievements journal (hotkey 'H')
        this.achievementsOpen = false;
        this.achievementsData = null;
        this.achievementsStale = true;
        this.achievementsTab = 'all';
        this.achievementsScroll = 0;
        // Loot filter: the account's config (from the joined frame; `version` invalidates the per-item
        // verdict cache), and the item-affix catalog the editor offers. See core/lootFilter.js.
        this.lootFilterState = { config: defaultFilterConfig(), version: 0, affixes: [] };
        this.dropSounds = new DropSounds();
        this.lootFilterOpen = false;
        this.lootUi = newLootUi();
        this._lfEditSeq = 0;   // bumped by every local edit
        this._lfSentSeq = 0;   // the edit the last send carried
        this._lfTimer = null;  // debounce for sends
        // Build Guide window (hotkey 'U') and the "follow this build" switch.
        this.buildGuideOpen = false;
        this.buildGuideTab = 'overview';
        this.buildGuideScroll = 0;
        this.buildFollowing = false;
        this.buildVariantId = MAIN_BUILD_ID;   // which of the class's builds the U window shows
        this.allQuests = [];
        this.activeQuestKey = null;
        this.legacyChoice = null;

        // Ground items (Slice 3b-2b): render-only store of items on the
        // ground, plus a local mirror of the server-owned auto-loot flag.
        // SOMET-493 moved the toggle itself into the React Settings panel, so
        // this mirror is now read BY that panel (via getSettingsSnapshot)
        // rather than to label a canvas button -- the flag is still owned by
        // the server and still corrected by every `state` frame.
        this.groundItems = new GroundItemManager();
        this.autoLoot = false;

        // SOMET-493 -- inspect-on-hover. Off unless the player turns it on in
        // Settings; GameSettings.jsx owns the persisted preference and pushes
        // it here with setInspectEnabled, so localStorage is read in exactly
        // one place instead of by both halves of the app.
        this.inspectEnabled = false;
        // SOMET-494 -- "Constant attack". Same ownership as inspectEnabled:
        // GameSettings.jsx holds the persisted preference and pushes it here.
        this.constantAttack = false;
        // Whether the left button is currently down ON THE WORLD (a press that
        // opened a shop or hit a panel never sets it). Cleared by the release,
        // by losing focus, by the context menu, and by a resource refusal.
        this._attackHeld = false;
        this._lastAttackSentAt = 0;
        // A left-click PINS whatever the cursor was over, so the card survives
        // the pointer moving on. Kept as a key rather than an object: the
        // drawable is rebuilt every frame and a held reference would keep
        // describing a creature the server has already dropped.
        this._inspectPinnedKey = null;
        this._inspectPinnedUntil = 0;
        // The /api/map/config entityTypes map (name -> def), kept whole so the
        // card can read `prompt`/`mana`/`faction`/behaviour. decoTypes below
        // is a FILTERED copy for the renderer and deliberately excludes
        // creatures, so it cannot serve this.
        this.entityDefs = null;

        // World chests (SOMET-372) -- the guarded, lootable kind authored into
        // a map spec or spawned by a loot map, NOT the account chest/bank
        // above. Whole-list mirror of the server's AOI `chests` frame, exactly
        // like creatures and ground items: never reconciled as a delta, so a
        // chest that leaves the neighbourhood simply stops being sent.
        this.worldChests = [];

        // Wallet balance (Slice C, gold economy): server-owned, set from
        // `joined.gold` and kept live by `wallet` messages on pickup. Gold
        // never enters the inventory (see onPicked/onWallet below).
        this.gold = 0;

        // Progression (SOMET-242): the COMPOSED player_progression row (level,
        // experience, the six effective stats, and since SOMET-475 the
        // sources/modifiers/passivePoints/allocatedNodeIds composeStats
        // produced) -- set from `joined.progression` and refreshed by
        // `progression` push messages (kill XP, level-up, death, allocate,
        // respec). null until the first join lands. EXACTLY ONE WRITER: the
        // onProgression handler in initChunked. The inventory panel's Character
        // tab and the passive-tree overlay are its readers, and both read it
        // rather than caching a copy -- see core/progressionExtras.js.
        this.progression = null;

        // The handful of fields the progression row does NOT carry: the derived
        // stat bundle (which rides the socket frame beside the row but not the
        // join frame) and the server's own xpFloor/xpToNext/respecCost. Never
        // computed here -- see progressionExtras.js's header for both rules.
        this.progressionExtras = emptyExtras();
        // Latched true the first time a websocket frame carries the derived
        // bundle, after which the HTTP seed may no longer write it (the F1
        // race).
        this._statsFromSocket = false;
        this._progressionBundleBusy = false;
        // The Character tab's own paging state, beside inventoryTab/Page.
        this.characterModPage = 0;
        // Class identity for the Character tab's header and its strong/weak
        // tie-break. Supplied by GameShell from the resolved activeCharacter
        // rather than the wire: listCharacters already sends both.
        this.className = null;
        this.mainStat = null;

        // Merchant + shop (Slice D): `merchants` is the join-time list of
        // village merchant markers to render; `shop` is the catalog/buyback
        // snapshot from the last `shop` message (null when no shop is open),
        // and `shopOpen` gates the panel render/input independently of
        // `shop` itself staying populated across a close/reopen.
        this.merchants = [];
        // Dedicated Skill Gem Merchant in settlement
        this.gemMerchants = [];
        this.gemShopOpen = false;
        // The blacksmith's enchanting menu.
        this.blacksmiths = [];
        this.forgeOpen = false;
        this.forgePage = 0;
        this.forgeSelectedId = null;
        this.forgeBlessed = false;     // spend a BLESSED scroll (a miss drops the weapon to +3 instead of burning it)
        this.forgeResult = null;       // { outcome, level, at } -- drives the result animation
        this._lastBuyScrollsAt = 0;
        this.gemShopColorFilter = 'all';
        this.gemShopClassFilter = 'all';
        this.gemShopPage = 0;
        this.gemShopSelectedGemId = null;
        this.skillMerchants = [];
        this.questGivers = [];
        this.questNodes = [];
        // SOMET-297. Empty until a `joined` frame arrives, and reset here on
        // the same line merchants is -- both are per-world join payload.
        this.landmarks = [];
        this.doorways = [];
        this.shop = null;
        this.shopOpen = false;
        // When the player last asked for each window, or null. See _onShopFrame.
        this._shopRequestedAt = null;
        this._bankRequestedAt = null;
        // Which stock list the shop panel shows and which page of it. The
        // panel's catalog/buyback lists are longer than one panel-height (a
        // village carries 24 catalog rows), so the tab/page selection has to
        // live somewhere across frames — RenderSystem re-derives the layout
        // every frame and owns no state. Clamped at render time; clicks only
        // ever set a page the last rendered frame offered.
        this.shopView = { tab: 'catalog', page: 0 };

        // Account chest (SOMET-310). Same three-field shape as the shop above,
        // and for the same reasons: `banks` is the join-time marker list,
        // `bank` is the last server snapshot, `bankOpen` gates render/input
        // independently so the snapshot survives a close/reopen.
        //
        // The chest is ACCOUNT-scoped server-side, so this state is NOT reset
        // per world join the way `shop` is -- but it is reset anyway (see the
        // reset block below), because the panel must never show one world's
        // stale snapshot after a transition; the server re-sends the whole
        // chest on the next open regardless.
        this.banks = [];
        this.bank = null;
        this.bankOpen = false;

        // Player-to-player trade. `trade` is the last tradeState frame (stamped
        // with receivedAtMs, which turns confirmOpensInMs into a deadline) and
        // `tradeOpen` gates render/input like bankOpen does. `tradeInvite` is the
        // invitation waiting for an answer, or null. A window the player closed
        // stays dismissed until `tradeEnded`, so a late tradeState (an edit the
        // partner made before the abort landed) cannot reopen it.
        this.trade = null;
        this.tradeOpen = false;
        this.tradeInvite = null;
        this.tradeGoldField = { focused: false, text: '' };
        this._tradeDismissed = false;
        this._tradeTheirFlashUntil = 0;
        // Item type rows the partner's frames carried, by type id. Local to the
        // session: never merged into inventory.types while the items are theirs.
        this._tradeTypes = new Map();

        // Passive tree overlay (SOMET-476). `passiveTree` is the immutable
        // graph, fetched ONCE on the first open; `passiveIndex` is its spatial
        // index, rebuilt only when the graph itself changes. The ALLOCATED SET
        // is NOT stored here -- it lives on this.progression, whose single
        // writer is the onProgression handler above (see progressionExtras.js's
        // F1 header for the cross-channel race that rule exists to prevent).
        this.passiveTree = null;
        this.passiveIndex = null;
        this.passiveTreeOpen = false;
        this.passiveStartClass = null;
        this.passiveView = { panX: GAME_WIDTH / 2, panY: GAME_HEIGHT / 2, zoom: DEFAULT_ZOOM };
        this.passiveDrag = null;
        this.passiveSearchText = "";
        this.passiveSearchFocused = false;
        // Contract §6.4. The COST is the server's number, refetched on every
        // open; it is never recomputed from respec_base_gold x level here,
        // which is the drift systems/characterTab.js's F2 rule records.
        this.passiveRespecCost = null;
        this.passiveGold = null;
        this.passiveRespecBusy = false;

        // Transient on-screen toast (Slice 3b fast-follow F3): the server's
        // rejection frames (equip/drop/etc "error" replies) previously only
        // hit console.error, so a rejected action produced no in-game
        // feedback at all. {message, expiresAt} in performance.now() units;
        // null when nothing is showing. See _showToast / onError below.
        this.toast = null;
        // Arrival banner: {name, levelText, startedAt, expiresAt} (performance.now()).
        this.locationBanner = null;
        // Display preferences (settings tab): banner on/off, heal-text threshold, tracker width.
        this.uiPrefs = loadUiPrefs();
        // Teleport cast in progress: {startedAt, durationMs} (performance.now()).
        this.teleportCast = null;
        this.teleportPending = null;
    }

    // Settings tab: apply and persist display preferences.
    setUiPrefs(next) {
        const prev = this.uiPrefs;
        this.uiPrefs = normalizeUiPrefs(next);
        saveUiPrefs(this.uiPrefs);
        if (!this.uiPrefs.showLocationBanner) this.locationBanner = null;
        this._applyAnimationPrefs(prev && prev.animations);
    }

    // SOMET-768: push the animation choices to the renderer, drop corpses when
    // death animations go off, and fetch a sheet family the moment it is
    // switched on -- world entry skipped its preload while it was off.
    _applyAnimationPrefs(prevAnimations) {
        const a = this.uiPrefs.animations;
        const on = (k) => a[k] !== false;
        if (this.renderSystem) this.renderSystem.animations = a;
        if (!on('death') && this.corpses) this.corpses.clear();
        const turnedOn = (k) => on(k) && !(prevAnimations && prevAnimations[k] !== false);
        if (turnedOn('vfx')) this._loadEffectSheets(this.vfxDefs);
        if (turnedOn('auras')) this._loadEffectSheets(this.auraDefs);
        if (turnedOn('buffs')) this._loadBuffSheets();
        if (turnedOn('tiles')) this._preloadTileAssets(this.tileTypes);
    }

    // The sprite sheets of a vfx / aura catalogue (a handful of small PNGs), unless
    // the player has that family switched off (SOMET-768).
    _loadEffectSheets(defs) {
        if (!defs || !this.imageManager) return;
        for (const def of Object.values(defs)) {
            // SOMET-769: a row drawn as code never shows its sheet, so it is not fetched.
            if (def && def.display === 'code') continue;
            const key = spriteKey(def);
            if (key) this.imageManager.load(key, assetUrl(API_URL, def.sprite_image));
        }
    }

    // True unless the player switched that animation key off (uiPrefs.animations).
    _animOn(key) {
        const a = this.uiPrefs && this.uiPrefs.animations;
        return !a || a[key] !== false;
    }

    // Buff and status (Amber Stance) sheets, same rule.
    _loadBuffSheets() {
        if (!this.imageManager || !this._animOn('buffs')) return;
        for (const lib of [this.buffVisuals, this.statusVisuals]) {
            for (const def of Object.values(lib || {})) {
                if (def && def.display === 'code') continue;
                const key = spriteKey(def);
                if (key) this.imageManager.load(key, assetUrl(API_URL, def.sprite_image));
            }
        }
    }

    // "Thornbriar Reach / Monsters: level 3-9" for a few seconds on entering a world.
    _announceLocation(loc) {
        if (!loc || !loc.name || (this.uiPrefs && this.uiPrefs.showLocationBanner === false)) { this.locationBanner = null; return; }
        const lo = Number.isFinite(loc.levelMin) ? loc.levelMin : null;
        const hi = Number.isFinite(loc.levelMax) ? loc.levelMax : null;
        let levelText = null;
        if (lo != null && hi != null) levelText = lo === hi ? t('Monsters: level {lo}', { lo }) : t('Monsters: level {lo}-{hi}', { lo, hi });
        else if (lo != null) levelText = t('Monsters: level {lo}+', { lo });
        const now = performance.now();
        this.locationBanner = { name: String(loc.name), levelText, startedAt: now, expiresAt: now + 5000 };
    }

    // Show `message` for `durationMs`, then let it clear on its own — no
    // queueing; a newer toast simply replaces whatever was showing.
    _showToast(message, durationMs = 3000, kind = 'error') {
        this.toast = { message, kind, expiresAt: performance.now() + durationMs };
    }

    // ~40 call sites (quest log, skills, shops, gems) call `this.showToast`
    // behind an `if (this.showToast)` guard, but only `_showToast` existed, so
    // none of those messages ever appeared. Tests still override this per
    // instance, which keeps working.
    showToast(message, durationMs) {
        this._showToast(message, durationMs);
    }

    // Spawn floating combat / resource text (Damage numbers, Mana restore, Heals, Stamina)
    spawnFloatingText(x, y, text, color = '#ffffff', options = {}) {
        if (!this.floatingTexts) this.floatingTexts = [];
        this.floatingTexts.push({
            x,
            y,
            text,
            color,
            size: options.size || 15,
            duration: options.duration || 1.1,
            createdAt: performance.now(),
        });
    }

    setEngineClient(engine, localUserId) {
        this.engine = engine;
        this.localUserId = localUserId;
    }

    setOnStateChange(callback) {
        this.onStateChange = callback;
    }

    setOnTransition(cb) {
        this.onTransition = cb;
    }

    // SOMET-293. WaypointTravel.jsx registers this so it can refetch its list
    // the moment a waypoint lights up. Without it the player walks onto a
    // waypoint, the server writes the row, and the popup keeps calling that
    // place undiscovered until the page is reloaded -- the feature would look
    // broken at exactly the moment it worked.
    setOnWaypointActivated(cb) {
        this.onWaypointActivated = cb;
    }

    // WaypointTravel.jsx registers this to open its list when a teleport cast
    // completes (the server then lets ONE trip start from anywhere).
    setOnTeleportReady(cb) {
        this.onTeleportReady = cb;
    }

    // WaypointTravel.jsx registers this to close its list when a trade window
    // opens (the server freezes travel for the trade's length).
    setOnTradeOpen(cb) {
        this.onTradeOpen = cb;
    }

    // T: ask the server to start the 2.5s teleport cast. The bar only starts when
    // the server confirms (teleportCastStarted); a refusal ("no saved point", not
    // enough mana) arrives as an ordinary error toast.
    startTeleportCast() {
        if (!this.authorityClient || this.teleportCast || this.teleportPending) return false;
        if (this._otherPanelOpen()) return false;
        this.teleportPending = performance.now();
        return this.authorityClient.sendTeleportCast() !== false;
    }

    // Fades out the rising cast sound, if one is playing.
    _stopCastCue() {
        if (this._castStop) { try { this._castStop(); } catch { /* already stopped */ } }
        this._castStop = null;
    }

    cancelTeleportCast() {
        const was = !!this.teleportCast || !!this.teleportPending;
        if (this.teleportCast) {
            this._stopCastCue();
            if (this.audio) this.audio.playCue('cast-cancel');
        }
        // A cancel that beats the server's "started" answer is replayed when it
        // arrives (the server handles start on a chain and cancel immediately).
        this._teleportAborted = !!this.teleportPending && !this.teleportCast;
        this.teleportCast = null;
        this.teleportPending = null;
        if (was && this.authorityClient) this.authorityClient.sendTeleportCancel();
    }

    _onTeleportFrame(msg) {
        this.teleportPending = null;
        if (msg.type === 'teleportCastStarted' && this._teleportAborted) {
            this._teleportAborted = false;
            if (this.authorityClient) this.authorityClient.sendTeleportCancel();
            return;
        }
        this._teleportAborted = false;
        if (msg.type === 'teleportCastStarted') {
            const now = performance.now();
            this.teleportCast = { startedAt: now, durationMs: Number(msg.durationMs) || 2500 };
            this._stopCastCue();
            this._castStop = this.audio ? this.audio.playCue('cast-start') : null;
        } else if (msg.type === 'teleportReady') {
            this.teleportCast = null;
            this._stopCastCue();
            if (this.audio) this.audio.playCue('cast-ready');
            if (this.onTeleportReady && !this.tradeOpen) this.onTeleportReady(msg);
        } else if (msg.type === 'teleportCancelled') {
            const had = !!this.teleportCast;
            this.teleportCast = null;
            this._stopCastCue();
            if (had && this.audio) this.audio.playCue('cast-cancel');
            const why = { moved: t('you moved'), hurt: t('you took damage'), poor: t('not enough mana'), input: null }[msg.reason];
            if (had && why) this._showToast(t('Teleport interrupted: {why}', { why }));
        }
    }

    // Ask the authority to move this character to a waypoint. Returns whether
    // the frame went out at all; the ANSWER arrives asynchronously as either an
    // `error` toast or a `transition`, so a `true` here means "asked", never
    // "arrived". The server re-derives where the player is standing from its own
    // copy of the position, so nothing about the origin is sent.
    travelToWaypoint(waypointId) {
        if (!this.authorityClient || this.tradeOpen) return false;
        return this.authorityClient.sendTravel(waypointId) !== false;
    }

    setState(newState) {
        if (this.state !== newState) {
            // SOMET-79: snapshot the last live frame on the way into a frozen
            // state. Both frozen states claim to "freeze on the last frame's
            // background" and dim it, but they redrew a 0.75-alpha black over
            // whatever was already on the canvas EVERY frame -- and since
            // nothing clears in between, the alpha compounds: ~1-p^n toward
            // opaque, i.e. solid black within a second or so. The scene the
            // dimming exists to keep visible was destroyed by the dimming.
            // Capturing once here means each frame can restore the frozen
            // pixels and apply exactly one veil over them.
            if ((newState === 'kicked' || newState === 'disconnected') && this.canvas) {
                this._frozenFrame = this._captureFrame();
            }
            if (newState === 'playing') this._frozenFrame = null;
            this.state = newState;
            if (this.onStateChange) {
                this.onStateChange(newState);
            }
        }
    }

    // Best-effort: a tainted or zero-sized canvas must not break the state
    // transition, so a failure just means no frozen backdrop (the veil still
    // draws, over black) rather than a throw on the way into an error state.
    _captureFrame() {
        try {
            if (!this.ctx || !this.canvas.width || !this.canvas.height) return null;
            return this.ctx.getImageData(0, 0, this.canvas.width, this.canvas.height);
        } catch { return null; }
    }

    // One veil over the frozen frame, not a fresh veil over the last veil.
    _drawFrozenBackdrop() {
        if (this._frozenFrame) this.ctx.putImageData(this._frozenFrame, 0, 0);
        else { this.ctx.fillStyle = '#000'; this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height); }
        this.ctx.fillStyle = 'rgba(0,0,0,0.75)';
        this.ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
    }

    // WorldAuthorityClient's onClose fires for every close, including ones
    // Game itself triggered on purpose (a doorway transition's re-entry
    // guard, the 'kicked' flow's own disconnect(), destroy() on unmount).
    // `wasIntentional` (WorldAuthorityClient's _closed, set synchronously
    // before it calls ws.close()) tells those apart from the socket simply
    // dying under us (backend restart/crash/network blip). Only the latter
    // is fatal: it leaves state=='playing' with input handlers silently
    // dropping every send against a dead socket (F-028) unless we surface
    // it. Mirrors the existing 'kicked' state transition/render branch.
    //
    // An unannounced drop is retried with backoff (a tunnel or wifi blip is the
    // usual cause) before giving up. The frozen 'disconnected' view stays up
    // while retrying, so prediction cannot drift under a dead socket (F-028);
    // a successful re-join flips back to 'playing'. Only after RECONNECT_MAX
    // failed attempts does the player have to reload.
    _onAuthorityClose(wasIntentional) {
        if (wasIntentional) return;
        if (this.state !== 'playing' && !this._reconnecting) return;
        this._scheduleReconnect();
    }

    _scheduleReconnect() {
        if (this._reconnectTimer) return;
        const client = this.authorityClient;
        const attempt = this._reconnectAttempts || 0;
        if (!client || client.worldId == null || client.characterId == null || attempt >= RECONNECT_MAX) {
            console.warn('[authority] connection lost — giving up, reload to resume');
            this._cancelReconnect();
            this.setState('disconnected');
            return;
        }
        // A failed attempt's join-guard is still armed when its socket's close
        // brings us here. Left alone it would be overwritten by the next attempt's
        // guard (leaking the timer), and could fire during THAT attempt and cut it
        // short.
        clearTimeout(this._reconnectGuard);
        this._reconnectGuard = null;
        this._reconnecting = true;
        this._reconnectAttempts = attempt + 1;
        this.setState('disconnected');
        const delay = Math.min(1000 * 2 ** attempt, 10000);
        console.warn(`[authority] connection lost — reconnecting in ${delay}ms (attempt ${attempt + 1}/${RECONNECT_MAX})`);
        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            if (!this._reconnecting || this.authorityClient !== client) return;
            // A refused join sends an error frame but never closes the socket, so
            // without this the retry loop would sit on it forever.
            this._reconnectGuard = setTimeout(() => {
                this._reconnectGuard = null;
                if (!this._reconnecting || this.authorityClient !== client) return;
                // A deliberate close, so onClose won't tell a join that is waiting.
                if (this._joinSocketLost) this._joinSocketLost();
                client.disconnect();
                this._scheduleReconnect();
            }, RECONNECT_JOIN_TIMEOUT_MS);
            try {
                client.connect(client.worldId, client.characterId);
            } catch {
                clearTimeout(this._reconnectGuard);
                this._reconnectGuard = null;
                this._scheduleReconnect();
            }
        }, delay);
    }

    _cancelReconnect() {
        clearTimeout(this._reconnectTimer);
        clearTimeout(this._reconnectGuard);
        this._reconnectTimer = null;
        this._reconnectGuard = null;
        this._reconnecting = false;
        this._reconnectAttempts = 0;
    }

    // Rebuilds the buff panel from the server's `mine.buffs` (id, name, icon,
    // remainingSec). The server owns what is active and for how long; remainingSec
    // is converted to this client's clock. 'channel_focus' is a purely local
    // channelling readout (not a server buff) and is carried over untouched.
    _syncBuffsFromServer(buffs) {
        const nowMs = performance.now();
        const prevMap = this.activeBuffs;
        const next = new Map();
        const focus = prevMap && prevMap.get('channel_focus');
        if (focus) next.set('channel_focus', focus);
        if (Array.isArray(buffs)) {
            for (const b of buffs) {
                if (!b || !b.id) continue;
                const remainingMs = Math.max(0, Number(b.remainingSec) || 0) * 1000;
                const prev = prevMap && prevMap.get(b.id);
                next.set(b.id, {
                    id: b.id,
                    nameUk: b.nameUk,
                    nameEn: b.nameEn,
                    icon: b.icon || '✨',
                    iconColor: b.iconColor || '#fbbf24',
                    // Keep the first-seen length so a timer bar drains from full; a
                    // re-cast that lifts the remaining time past it widens the bar.
                    startedAt: prev ? prev.startedAt : nowMs,
                    durationMs: prev ? Math.max(prev.durationMs, remainingMs) : remainingMs,
                    expiresAt: nowMs + remainingMs,
                });
            }
        }
        this.activeBuffs = next;
    }

    _onReconnected() {
        this._cancelReconnect();
        // The server numbers acknowledgements from 0 again for the new session.
        // Inputs still in the buffer belong to the dead one: replayed over the
        // fresh server position they would drag the player back (or trip the snap
        // threshold), so reconciliation starts from an empty buffer.
        this._inputBuffer = [];
        // Whatever was asked of the dead session will never be answered.
        this._shopRequestedAt = null;
        this._bankRequestedAt = null;
        this._resetTrade();
        this.setState('playing');
        this._showToast(t('Reconnected'));
    }

    // Load each sprited entity type's atlas image + manifest and attach the
    // manifest to the type's sprite descriptor. Because entity instances share
    // that descriptor object (Object.assign copies the ref), attaching here
    // also lights up already-created entities. Any failure leaves the manifest
    // unset, so rendering degrades to a rectangle.
    //
    // Assets go through the backend proxy (/api/assets/<key>), the same route
    // _preloadTileAssets uses — MinIO's own port is not reachable from the
    // browser in every deployment.
    async preloadSprites(entityTypes) {
        if (!entityTypes) return;
        // Hostile creatures are loaded on first sight (ensureEntityArt).
        const defs = Object.values(entityTypes).filter((d) => d && !isHostileCreature(d));
        await Promise.all(defs.map((d) => this._loadDefArt(d)));
    }

    // Per-type art load for a type first seen after entry (a hostile creature).
    // Idempotent per type; until the art lands the renderer draws its colour
    // fallback. Reset on every entry so a new world re-requests its own defs.
    ensureEntityArt(typeName) {
        const def = this._entityTypes && this._entityTypes[typeName];
        // Non-hostile defs were preloaded (preloadSprites): never fetch them twice.
        if (!def || !isHostileCreature(def)) return Promise.resolve();
        if (!this._entityArtRequested) this._entityArtRequested = new Set();
        if (this._entityArtRequested.has(typeName)) return Promise.resolve();
        this._entityArtRequested.add(typeName);
        return this._loadDefArt(def);
    }

    // URLs carry the row's updated_at so an approved regeneration is actually
    // fetched (see assetUrl) -- but the imageManager CACHE KEY stays the bare
    // asset key, because RenderSystem looks entities up by `e.image` /
    // `sprite.atlas_key`. The manifest is attached to the def's shared sprite
    // descriptor, which lights up creatures already created from it. Any
    // failure leaves the manifest unset, so rendering degrades to a rectangle.
    async _loadDefArt(def) {
        const v = def.updated_at;
        // Entities approved through the object pipeline carry a plain `image`
        // and no atlas; RenderSystem's single-image fallback needs it loaded
        // under that same key to find it.
        if (def.image) {
            this.imageManager.load(def.image, assetUrl(API_URL, def.image, v));
        }
        const spr = def.sprite;
        if (!spr || !spr.atlas_key) return;
        await this.imageManager.load(spr.atlas_key, assetUrl(API_URL, spr.atlas_key, v));
        try {
            const res = await fetch(assetUrl(API_URL, spr.manifest_key, v));
            if (res.ok) spr.manifest = await res.json();
        } catch { /* leave unset -> rect fallback */ }
    }

    // Applies a GET /api/buff-visuals response: rows by skill id plus the opacity
    // settings, and starts loading every row's sprite sheet (until one lands, that
    // buff draws its ring/glow fallback). Callable at any time -- GameShell calls
    // it when the library arrives after world entry or is refetched after an edit.
    setBuffVisuals(response) {
        const lib = indexBuffVisuals(response);
        this.buffVisuals = lib.visuals;
        this.buffVisualSettings = lib.settings;
        this._loadBuffSheets();
    }

    // GET /api/status-visuals rows (Amber Stance variants). Same contract as
    // setBuffVisuals: callable any time, starts loading every approved sheet.
    setStatusVisuals(rows) {
        this.statusVisuals = indexStatusVisuals(rows);
        this._loadBuffSheets();
    }

    // GET /api/status-visuals (the same rows as GameShell's useStatusVisuals).
    _fetchStatusVisuals() {
        return fetch(`${API_URL}/api/status-visuals?art=web`).then((res) => {
            if (!res.ok) throw new Error(`status visuals: HTTP ${res.status}`);
            return res.json();
        });
    }

    // A running game keeps the status-visuals list it entered with, so a
    // variant approved since then would draw the code fallback until the next
    // page load. A snapshot naming a variant with no approved sheet here
    // refetches the list; the fallback draws until the answer lands. Bounded:
    // one request in flight, STATUS_VISUALS_REFETCH_MS between requests, and a
    // variant the answer still lacks is never asked for again (no loop). A
    // failed request marks nothing, so it is retried after the gap.
    _amberWantVariant(v) {
        if (v === null || v === undefined) return;
        if (amberSheetFor(v, this.statusVisuals)) return;
        if (this._svMissing.has(v) || this._svInFlight) return;
        const now = performance.now();
        if (now - this._svFetchedAt < STATUS_VISUALS_REFETCH_MS) return;
        this._svInFlight = true;
        this._svFetchedAt = now;
        let req;
        try { req = Promise.resolve(this._fetchStatusVisuals()); } catch (e) { req = Promise.reject(e); }
        req
            .then((rows) => {
                if (!Array.isArray(rows)) return;
                this.setStatusVisuals(rows);
                if (!amberSheetFor(v, this.statusVisuals)) this._svMissing.add(v);
            })
            .catch((e) => { console.warn('status visuals refetch failed:', e && e.message); })
            .finally(() => { this._svInFlight = false; });
    }

    _resetAmber() {
        this.amber = null;
        this._amberReadySent = null;
        this._amberBrokeFor = null;
        this._amberEntryReady = false;
        this._amberSawState = false;
        this._amberMoveLatched = false;
        this._amberFrameAt = 0;
        if (this._amberFades) this._amberFades.clear();
        else this._amberFades = new NativeMap();
        if (this.player) this.player.amber = null;
    }

    // Every answered join, first entry AND reconnect (the same Game, no
    // initChunked): what was sent for an arrival belongs to the old session.
    // The server seals the rejoin afresh, and its arrival id may even equal the
    // old one (the authority restarted), so a remembered ready/break for that id
    // would suppress the new ready and send a break the server refuses.
    _amberOnJoined() {
        this.amber = null;
        if (this.player) this.player.amber = null;
        this._amberReadySent = null;
        this._amberBrokeFor = null;
        this._amberSawState = false;
    }

    // The readiness condition, minus the drawn frame: initChunked finished (the
    // join was answered, the essential + nearby art waits settled, loadCenter
    // returned the chunk under the player), a state frame has arrived, the
    // chunk under the player is still loaded (a respawn can move it), and the
    // textures have gone quiet. The entry waits are time-limited and loadAll()
    // waits for nothing, so the last is the "Loading textures…" chip's own rule
    // (ImageManager.isQuiet): ready never goes out while the chip is up.
    _amberPrereqsMet() {
        if (!this._amberEntryReady || !this._amberSawState || !this.player) return false;
        if (this.imageManager && !this.imageManager.isQuiet(performance.now(), TEXTURES_QUIET_MS)) return false;
        if (this.streamer && typeof this.streamer.isLoadedAt === 'function') {
            const cx = this.player.x + (this.player.width || 64) / 2;
            const cy = this.player.y + (this.player.height || 64) / 2;
            if (!this.streamer.isLoadedAt(cx, cy)) return false;
        }
        return true;
    }

    // Called by gameLoop after a frame drawn while _amberPrereqsMet held: the
    // game is visibly ready, so tell the server once per arrival.
    _amberFrameDrawn() {
        const a = this.amber;
        if (!a || this._amberReadySent === a.a || !this.authorityClient) return;
        if (typeof this.authorityClient.sendAmberReady !== 'function') return;
        // Recorded only when it left: a ready dropped by a closed socket is
        // retried on the next drawn frame.
        if (this.authorityClient.sendAmberReady(a.a) !== false) this._amberReadySent = a.a;
    }

    // A move / attack / skill / ground-click input while sealed. Never acts:
    // the caller has already been stopped. Sends amberBreak the first time
    // after ready (core/amber.js shouldBreak), once per arrival.
    _amberInput(input) {
        const a = this.amber;
        if (!a || this._amberBrokeFor === a.a) return;
        if (!shouldBreak({ amber: a, input })) return;
        if (!this.authorityClient || typeof this.authorityClient.sendAmberBreak !== 'function') return;
        // Recorded only when it left, so a dropped break is retried by the next press.
        if (this.authorityClient.sendAmberBreak(a.a) !== false) this._amberBrokeFor = a.a;
    }

    async initChunked({ worldId, characterId, chunkSize, tileTypes, vfxEffects = null, auraEffects = null, buffVisuals = null, statusVisuals = null, entityTypes = null, className = null, mainStat = null, appearanceVariant = 1, characterClasses = [], onProgress = null }) {
        // Entering a world takes several network round trips (join, first map
        // chunks) and over a slow link that is tens of seconds of nothing on
        // screen. The caller shows these phases so the wait reads as progress.
        const progress = (text) => { try { if (onProgress) onProgress(text); } catch { /* UI only */ } };
        // SOMET-742: entry now waits on images, long enough for a newer entry or a
        // destroy() to arrive meanwhile. A superseded run stops and returns false.
        this._entryToken = (this._entryToken || 0) + 1;
        const entryToken = this._entryToken;
        // A join this entry replaced may have left the queue paused, and that join
        // no longer resumes it. Before anything here can return early.
        this.imageManager.resume();
        // A world switch during a reconnect would otherwise leave _reconnecting
        // set, and the next `joined` (this very join) would show "Reconnected".
        this._cancelReconnect();
        if (!this.canvas) {
            console.error("Canvas not found!");
            return false;
        }
        // SOMET-606: a world switch must not carry the old world's slow / rows.
        resetSelfAura(this);
        // Re-entry guard: if initChunked runs twice on the same Game instance
        // (double-click, retry after join timeout, StrictMode double-invoke),
        // tear down the previous run's leakable resources before starting a
        // new one. destroy() is not guaranteed to be called in between.
        if (this.authorityClient) {
            this.authorityClient.disconnect();
            this.authorityClient = null;
        }
        if (this._resizeHandler) {
            window.removeEventListener('resize', this._resizeHandler);
            this._resizeHandler = null;
        }
        this._disconnectCanvasContainerObserver();
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
        }
        this.ctx = this.canvas.getContext("2d", { willReadFrequently: true });
        this.state = "playing";
        this.chunked = true;
        this.worldId = worldId;
        this.questRoute = null; this._questRouteSig = null;
        if (this.renderSystem) this.renderSystem.questRoute = null;
        // Game audio (spec §3). One engine per Game; a re-entry (new world)
        // swaps its world rather than building a second AudioContext.
        if (!this.audio) {
            this.audio = new AudioEngine();
            this.audio.setVolumes(loadVolumes());
            if (import.meta.env && import.meta.env.DEV) window.__s2audio = () => this.audio.snapshot();
            this._audioMissTimer = setInterval(() => this.audio && this.audio.flushMisses(), 30000);
        } else {
            // Re-entry (world transition on the same Game): fetchWorldAudio
            // below is async, so without this the OLD world's music/rotation
            // timer keeps playing into the new world until the new bundle
            // resolves. Flush the old world's misses (spec: "on world leave"
            // as well as every 30s) and drop to a null world synchronously --
            // setWorld({world:null}) stops both channels and clears the
            // pending music-rotation timer without recording a miss.
            this.audio.flushMisses();
            this.audio.setWorld({ world: null, bindings: {} });
        }
        this.audio.unlock(); // initChunked runs from the Play click: sticky user activation
        fetchWorldAudio(worldId).then((bundle) => {
            if (this.audio && this.worldId === worldId) this.audio.setWorld(bundle);
        });
        this.renderSystem = new RenderSystem(this.canvas, this.imageManager);
        // SOMET-598: generated icons for skills / passive labels / items. The
        // index is fetched once per session and never awaited -- a slow or
        // failed fetch just leaves every surface on its emoji/initials fallback.
        if (!this.gameArt) {
            this.gameArt = new GameArt(this.imageManager, API_URL);
            fetchGameArt()
                .then((index) => this.gameArt.setIndex(index))
                .catch((err) => console.warn('game art index unavailable, using fallback icons', err));
        }
        this.renderSystem.gameArt = this.gameArt;
        // SOMET-656: fresh per world -- no old world's actor survives entry.
        this.entityAnim = new EntityAnimState();
        this.renderSystem.entityAnim = this.entityAnim;
        // SOMET-768: the player's animation choices, applied before any preload below.
        this.renderSystem.animations = this.uiPrefs.animations;
        this.corpses.clear();
        this._dropDeathView();
        this.chunkedMap = new ChunkedMap(chunkSize, tileTypes);
        this.tileTypes = tileTypes;
        this._preloadTileAssets(tileTypes);
        // Names arrive on the wire already resolved; this is the only lookup
        // the client does. Empty until the fetch lands — effects then simply
        // do not draw, rather than throwing.
        this.vfxDefs = indexEffects(vfxEffects);
        // Effects that carry a sprite sheet: fetched now (a handful of small PNGs, not the
        // catalogue-sized burst the image manager's window exists for). Until one lands the
        // effect draws as its vector shape. Skipped while the player has effect
        // sheets off (SOMET-768); _applyAnimationPrefs fetches them when turned on.
        if (this._animOn('vfx')) this._loadEffectSheets(this.vfxDefs);
        // SOMET-607 (S5): same contract, for the active-aura visuals (ring/
        // disc/particles) RenderSystem draws beneath an entity.
        this.auraDefs = indexEffects(auraEffects);
        // Character buff auras (GET /api/buff-visuals). A null here (the query has not
        // landed yet) keeps whatever setBuffVisuals already applied; GameShell calls
        // setBuffVisuals again whenever the query data changes.
        if (buffVisuals) this.setBuffVisuals(buffVisuals);
        // Amber Stance variants, same contract (GameShell's useStatusVisuals).
        if (statusVisuals) this.setStatusVisuals(statusVisuals);
        // A new world entry: nothing is ready until this run finishes below.
        this._resetAmber();
        // Aura sprite sheets, same contract as the vfx sheets above: until one lands the
        // aura draws as its ring.
        if (this._animOn('auras')) this._loadEffectSheets(this.auraDefs);
        // Approved entity images/atlases, so authority-driven creatures render
        // with their generated sprite rather than a colored box. Fire-and-forget
        // like the tile preload: until it resolves, rendering degrades to color.
        this._entityTypes = entityTypes;
        this._entityArtRequested = new Set();
        this.preloadSprites(entityTypes);
        this.streamer = new ChunkStreamer(this.chunkedMap, makeChunkFetcher(worldId, API_URL), 1);

        this.creatures = new CreatureManager(entityTypes, { onType: (n) => this.ensureEntityArt(n) });
        this.creatures.onCreatureDamage = (creature, dmg) => {
            const cx = creature.tx != null ? creature.tx : creature.x;
            const cy = creature.ty != null ? creature.ty : creature.y;
            const jitterX = (Math.random() - 0.5) * 16;
            const jitterY = (Math.random() - 0.5) * 8;
            this.spawnFloatingText(cx + jitterX, cy - 25 + jitterY, `-${dmg}`, '#ef4444', { size: 15, bold: true });
        };
        this._bindCreatureAnim(this.creatures);
        this.projectiles = new ProjectileManager();
        // Non-creature entity types (map decorations: rocks, bushes, ...),
        // keyed by name for RenderSystem.collectDecorations. Built once here
        // rather than re-filtered every frame in render().
        this.entityDefs = entityTypes || null;
        this.decoTypes = new Map();
        for (const name in (entityTypes || {})) {
            const def = entityTypes[name];
            if (def && def.isCreature === false) this.decoTypes.set(name, def);
        }

        // Fresh inventory state per join (re-entry guard above tears down the
        // previous authority connection, so mirror that for the paper-doll).
        this.inventory = createInventory();
        this.inventoryOpen = false;
        this.inventorySelectedItemId = null;
        this.inventoryDrag = null;
        this.inventoryTab = 'all';
        this.inventoryPage = 0;
        this.groundItems = new GroundItemManager();
        this.autoLoot = false;
        // SOMET-494. The SETTING survives a join (it is the player's, not the
        // world's); the in-flight hold does not. Walking through a doorway
        // re-inits the world, and arriving in a new one already swinging --
        // off a button press made in the previous one -- is not something the
        // player asked for.
        this._attackHeld = false;
        this._lastAttackSentAt = 0;
        // SOMET-372. Cleared on join for the same reason merchants/landmarks
        // are: the first `chests` frame of the new world may be a few ticks
        // out, and until it lands the previous world's chests would otherwise
        // still be drawn -- in the new world's coordinates.
        this.worldChests = [];
        this.gold = 0;
        this.progression = null;
        // Reset alongside the row they describe: a stale derived bundle or a
        // stale xpFloor from the previous world would be read against the new
        // world's row for however long it takes the first frame to land.
        this.progressionExtras = emptyExtras();
        this._statsFromSocket = false;
        this.characterModPage = 0;
        this.characterId = characterId;
        this.buildFollowing = loadFollowing(characterId);
        this.buildVariantId = loadBuildVariant(characterId);
        this.loadQuests();
        this.className = className || this.passiveStartClass || null;
        this.appearanceVariant = Number(appearanceVariant) || 1;
        this.appearanceVisuals = indexAppearanceVisuals(characterClasses);
        this.player.className = this.className;
        this.player.appearanceVariant = this.appearanceVariant;
        this.player.imageKey = appearanceImageKey(this.className, this.appearanceVariant);
        const localVisual = this.appearanceVisuals.get(this.player.imageKey);
        if (localVisual) {
            this.player.renderMode = localVisual.renderMode;
            this.player.sprite = localVisual.sprite;
        }
        for (const [key, visual] of this.appearanceVisuals) {
            if (visual.image) this.imageManager.load(key, assetUrl(API_URL, visual.image));
            if (visual.sprite?.atlas_key) {
                this.imageManager.load(
                    visual.sprite.atlas_key,
                    assetUrl(API_URL, visual.sprite.atlas_key),
                );
                if (visual.sprite.manifest_key && !visual.sprite.manifest) {
                    fetch(assetUrl(API_URL, visual.sprite.manifest_key))
                        .then((r) => r.ok ? r.json() : null)
                        .then((manifest) => { if (manifest) visual.sprite.manifest = manifest; })
                        .catch(() => undefined);
                }
            }
        }
        if (className) this.passiveStartClass = className;
        this.mainStat = mainStat;
        this.hotbarSkills = loadHotbarForCharacter(characterId, this.className || className || 'Warrior');
        // Ownership is the SERVER's (joined.gems). What this browser remembers is only the
        // legacy list from before that, kept to be offered once for import.
        this.unlockedSkills = new Set();
        this._legacyGemIds = [...loadUnlockedSkillsForCharacter(characterId)];
        this._channeledSlot = null;
        this._channeledSkillId = null;
        this._lastChannelTick = 0;
        this.skillVisuals = [];
        this.floatingTexts = [];
        this.merchants = [];
        this.skillMerchants = [];
        this.questGivers = [];
        this.questNodes = [];
        // SOMET-297. Empty until a `joined` frame arrives, and reset here on
        // the same line merchants is -- both are per-world join payload.
        this.landmarks = [];
        this.doorways = [];
        this.shop = null;
        this.shopOpen = false;
        this.shopView = { tab: 'catalog', page: 0 };
        // SOMET-310. Reset alongside the shop even though the chest's CONTENTS
        // are account-scoped and survive the world change: what is being
        // cleared is the client's snapshot and which bank it was read at, both
        // of which belong to the world being left. The next `openbank` refills
        // them from the server.
        this.banks = [];
        this.bank = null;
        this.bankOpen = false;
        this._resetTrade();
        // An answer to either can only come from the socket being replaced.
        this._shopRequestedAt = null;
        this._bankRequestedAt = null;
        this.blasts = [];
        this.vfx = [];
        // SOMET-476. The GRAPH is world-independent and deliberately survives a
        // join (it is ~1800 rows and identical everywhere), but the open state,
        // the pan and any in-flight drag belong to the world being left.
        this.passiveTreeOpen = false;
        this.passiveDrag = null;
        this.passiveRespecBusy = false;

        this._inputBuffer = [];
        // Connect to the authoritative sim; spawn comes from the server. The
        // token comes from the login the player already completed (stored in
        // localStorage + memory); user_id is read off the token's own claims.
        const token = getStoredToken();
        if (!token) throw new Error('not signed in');
        const claims = parseJwt(token);
        if (!claims || claims.user_id == null) throw new Error('invalid session token');
        this.localUserId = String(claims.user_id);
        const wsUrl = authorityWsUrl(API_URL, window.location);
        // G1. From here the previous world's socket and render loop are already gone.
        // If the join is refused or times out, nothing used to restart them: state
        // stayed 'playing', the shell still thought it was playing (so its recovery
        // panel never showed), and the canvas froze on the last frame until a reload.
        // On a timeout the new socket was even left open, so the server held the
        // character in the new world with nobody driving it. Any failure now closes
        // the half-open client, stops the loop and hands the error back; the shell
        // shows its retry panel.
        try {
        // Before the join on purpose: no character is standing in the world while
        // this waits, and there is no spawn protection to rely on.
        progress(t('Loading images…'));
        await this.imageManager.whenSettled(essentialArtKeys({
            tileTypes, entityTypes,
            playerKey: this.player.imageKey,
            playerAtlas: this.player.sprite && this.player.sprite.atlas_key,
        }), { timeoutMs: ESSENTIAL_ART_WAIT_MS });
        if (entryToken !== this._entryToken) return false;
        progress(t('Connecting to the world…'));
        // Art past the limit is still downloading. At 4 Mbps it held the joined
        // frame past the timer below, and most fresh entries failed.
        this.imageManager.pause();
        const spawn = await new Promise((resolve, reject) => {
            // Scoped to THIS join attempt. There used to be an
            // `authorityJoined` field here; it was set on join and cleared on
            // close and NEVER READ (SOMET-96), and it could not have served
            // this purpose anyway -- on a second initChunked (map travel while
            // already playing) it was still true from the previous world, so
            // an "is this a refused join" test written against it would answer
            // no. It has been removed rather than wired in: the consequence it
            // was filed for (the loop running on after a silent disconnect) is
            // handled by the 'disconnected' state, and a maintained-but-unread
            // flag is something a later reader will eventually trust.
            let settled = false;
            const joinTimedOut = () => reject(new Error('authority join timeout'));
            let joinTimer = setTimeout(joinTimedOut, JOIN_TIMEOUT_MS);
            let answered = false;
            // That socket's answer says nothing about the next one.
            const socketLost = () => {
                if (settled) return;
                answered = false;
                clearTimeout(joinTimer);
                joinTimer = setTimeout(joinTimedOut, JOIN_TIMEOUT_MS);
            };
            this._joinSocketLost = socketLost;
            // The server's first frame on every join is `party`, sent well before
            // `joined`: that is what tells a slow link from a dead socket.
            this.authorityClient = new WorldAuthorityClient({
                url: wsUrl,
                token,
                onFrame: () => {
                    if (answered) return;
                    answered = true;
                    clearTimeout(joinTimer);
                    joinTimer = setTimeout(joinTimedOut, JOIN_ANSWERED_TIMEOUT_MS);
                },
                onJoined: (msg) => {
                    settled = true;
                    this._amberOnJoined();
                    // Ask whether the admin menu is locked for this account (a non-admin is told no).
                    this.adminGateRequest('status');
                    if (this._reconnecting) this._onReconnected();
                    applyJoined(this.inventory, msg);
                    this.autoLoot = msg.autoLoot === true;
                    this._setLootFilter(msg.lootFilter, msg.lootFilterAffixes);
                    this._flushLootFilter(); // edits made while the socket was down
                    this.gold = Number(msg.gold) || 0;
                    this.merchants = Array.isArray(msg.merchants) ? msg.merchants : [];
                    this.gemMerchants = Array.isArray(msg.gemMerchants) ? msg.gemMerchants : [];
                    this.skillMerchants = Array.isArray(msg.skillMerchants) ? msg.skillMerchants : [];
                    this._announceLocation(msg.location);
                    this.questGivers = Array.isArray(msg.questGivers) ? msg.questGivers : [];
                    this.questNodes = Array.isArray(msg.questNodes) ? msg.questNodes : [];
                    this.loadQuests({ silent: true });
                    this.landmarks = Array.isArray(msg.landmarks) ? msg.landmarks : [];
                    this.doorways = Array.isArray(msg.doorways) ? msg.doorways : [];
                    this.banks = Array.isArray(msg.banks) ? msg.banks : [];
                    this.progression = msg.progression || null;
                    // The server's enchant odds / skill price list, and this character's
                    // purchased skill levels. Display only: the server enforces all of it.
                    this.enchantCfg = msg.enchant || null;
                    this.blacksmiths = Array.isArray(msg.blacksmiths) ? msg.blacksmiths : [];
                    this.forgeOpen = false;
                    this.forgeResult = null;
                    this.skillLevelingCfg = msg.skillLeveling || null;
                    this.skillLevels = { ...(msg.skillLevels || {}) };
                    // The gems this character owns, from the server. A character that has
                    // not yet claimed the gems its browser used to keep sends them once.
                    this.unlockedSkills = new Set(msg.gems || []);
                    this._gemsSettled = msg.gemsImported !== false || !(this._legacyGemIds && this._legacyGemIds.length);
                    if (!this._gemsSettled && this.authorityClient) this.authorityClient.sendImportGems(this._legacyGemIds);
                    this._reconcileGems();
                    this._enchantArmed = null;
                    this._refreshProgressionBundle();
                    // SOMET-472 -- a Cultist pays every mana cost in HP, so
                    // the mana orb would be a bar that never moves. Server-
                    // supplied, never inferred from the class name here: the
                    // client has no class catalog.
                    this.usesLifeCost = msg.usesLifeCost === true;
                    resolve(msg.spawn);
                },
                onState: (msg) => this._onWorldState(msg),
                onCreatures: (msg) => {
                    // The snapshot is around the respawn point; the body's surroundings stay as they were.
                    if (!this._deathView) this.creatures.applySnapshot(msg.creatures);
                    if (this._onWorldBossStatusChange && this.worldBossStatus && this.worldBossStatus.state === 'active') {
                        this._onWorldBossStatusChange(this.getWorldBossStatus());
                    }
                },
                onItems: (msg) => this._onGroundItems(msg.items || []),
                // An item arriving while the merchant is open needs a sell quote,
                // and quotes only come with a `shop` frame.
                onPicked: (msg) => { if (msg.item) { addItem(this.inventory, msg.item); this._refreshShop(); } },
                // Gold pickup is out-of-band from the inventory: the server
                // never sends a `picked` frame for it, only this wallet
                // balance (see onPicked above — items only).
                onWallet: (msg) => { this.gold = Number(msg.gold) || 0; },
                onEnchanted: (msg) => this._onEnchanted(msg),
                onUsed: (msg) => this._onItemUsed(msg),
                onSocketed: (msg) => this._onSocketed(msg),
                onUnsocketed: (msg) => this._onUnsocketed(msg),
                onSkillUpgraded: (msg) => this._onSkillUpgraded(msg),
                onGemBought: (msg) => this._onGemBought(msg),
                onScrollsBought: (msg) => this._onScrollsBought(msg),
                onGemsImported: (msg) => this._onGemsImported(msg),
                // Interacting near a merchant opens the panel with its
                // current stock; the server is the sole source of truth for
                // catalog/buyback/prices, so this simply mirrors the frame.
                // A `shop` frame also arrives after every buy/sell to refresh
                // the stock, so the tab/page selection is reset only on a real
                // open (panel currently closed) — otherwise buying row 3 of
                // buyback page 2 would bounce the player back to catalog p1.
                onShop: (msg) => this._onShopFrame(msg),
                // SOMET-310. The server sends the WHOLE chest on open and again
                // after every deposit/withdraw, so this mirrors the frame and
                // never reconciles a delta -- the same rule onShop follows, and
                // for the same reason: capacity and slot occupancy are server
                // facts the client has no business recomputing.
                onBank: (msg) => this._onBankFrame(msg),
                onTradeInvited: (msg) => this._onTradeInvited(msg),
                onTradeState: (msg) => this._onTradeState(msg),
                onTradeEnded: (msg) => this._onTradeEnded(msg),
                // The chest half of a move arrives as the `bank` frame above;
                // these two carry the INVENTORY half. Deliberately not folded
                // into onBank: the inventory mirror must be corrected whether
                // or not the panel is open, and a withdrawn instance carries a
                // NEW player_items id (the server deletes and re-creates it),
                // so this must add the server's item rather than resurrect a
                // remembered one.
                onDeposited: (msg) => {
                    removeItem(this.inventory, msg.itemId);
                    if (this.inventorySelectedItemId === msg.itemId) this.inventorySelectedItemId = null;
                },
                onWithdrawn: (msg) => { if (msg.item) addItem(this.inventory, msg.item); },
                // Kill XP / level-up / death / allocate / respec pushes. The
                // whole body is Game._applyProgressionFrame -- see there.
                onProgression: (msg) => this._applyProgressionFrame(msg),
                onQuestProgress: (msg) => this._applyQuestProgress(msg),
                // `interact` answered with a quest node: no shop frame is coming.
                onQuestNode: (msg) => { this._shopRequestedAt = null; this._applyQuestNode(msg); },
                onAchievement: (msg) => this._applyAchievement(msg),
                // SOMET-372. Both handlers are one line each on purpose: the
                // rules they carry (whole-list replacement, and the item-shape
                // mapping openChest needs) live in core/worldChests.js, where
                // they can be tested without a canvas.
                onChests: (msg) => { this.worldChests = chestsFromFrame(msg); },
                onChestOpened: (msg) => {
                    this._showToast(applyChestOpened(this.inventory, this.worldChests, msg));
                    this._refreshShop();
                },
                // SOMET-482 -- a standalone presentation frame (today: the puff
                // a ground item leaves when its lifetime runs out). It goes
                // through the SAME addEffects/capParticles/pruneEffects path as
                // attacks and impacts rather than a parallel list, so the
                // lifetime and particle budget cannot drift between the two.
                onVfx: (msg) => {
                    if (!msg || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return;
                    addEffects(this.vfx, [{ v: msg.name, x: msg.x, y: msg.y }],
                               performance.now(), this.vfxDefs);
                    // Same budget the impacts path enforces the moment the list
                    // grows -- a crowded floor expiring at once is exactly when
                    // it would blow.
                    this.vfx = capParticles(this.vfx);
                },
                // A trade lands its inventory/wallet effect via the existing
                // item/gold plumbing (addItem/removeItem, wallet frame); what
                // 'bought'/'sold' add on top is re-issuing `interact` so the
                // now-stale catalog/buyback the panel is showing gets
                // refreshed from the server rather than guessed locally. Only
                // while the panel shows them: the inventory half always applies.
                onBought: (msg) => { if (msg.item) addItem(this.inventory, msg.item); this._refreshShop(); },
                onSold: (msg) => { removeItem(this.inventory, msg.itemId); this._refreshShop(); },
                onDropped: (msg) => {
                    removeItem(this.inventory, msg.itemId);
                    if (this.inventorySelectedItemId === msg.itemId) this.inventorySelectedItemId = null;
                },
                onAttackRefused: (msg) => this._onAttackRefused(msg),
                onWorldBossStatus: (msg) => {
                    // Stamped on arrival: the warning countdown runs from it (worldBossCountdown).
                    this.worldBossStatus = msg.status ? { ...msg.status, _at: performance.now() } : null;
                    if (this._onWorldBossStatusChange) {
                        this._onWorldBossStatusChange(this.worldBossStatus);
                    }
                },
                onDps: (msg) => { this.dpsMeter = { ...msg, at: performance.now() }; },
                onParty: (party) => this._setParty(party),
                onPartyInvite: (msg) => this._setPartyInvite(msg),
                onPartyError: (msg) => this._onPartyError(msg),
                onSynergy: (msg) => { this.synergyFx = { ...msg, at: performance.now() }; },
                onSkillRefused: (m) => this._onSkillRefused(m),
                onAdminResult: (msg) => { if (this._onAdminResult) this._onAdminResult(msg); },
                onLootFilter: (msg) => this._setLootFilter(msg && msg.config),
                onLootFilterRejected: (msg) => this._onLootFilterRejected(msg),
                // Pushed back off a guarded portal.
                onPortalBlocked: (msg) => this._showToast(t((msg && msg.message) || 'Guards block the way.')),
                onAdminGate: (msg) => {
                    this.adminGate = msg && typeof msg === 'object' ? msg : null;
                    for (const cb of [...(this._adminGateListeners || [])]) cb(this.adminGate);
                },
                onAnnouncement: (msg) => {
                    if (msg && msg.text) {
                        this._showToast(t(msg.text));
                    }
                },
                onError: (e) => {
                    console.error('[authority]', e);
                    // A server rejection that arrives BEFORE `joined` is a
                    // refused join, not an in-game rejection: the authority's
                    // join policy can say no (an unreachable world, a character
                    // that is not yours). Fail the join promise with the
                    // server's own words instead of letting it sit until the
                    // 5s timeout below and then reporting the useless
                    // "authority join timeout" -- with the real reason already
                    // gone past in a toast.
                    if (!settled && e && e.isServerRejection && e.serverMessage) {
                        settled = true;
                        reject(new Error(e.serverMessage));
                        return;
                    }
                    // Only a server-issued protocol rejection (type:'error' frame,
                    // e.g. "unequip it first") is worth surfacing to the player —
                    // a raw socket failure has no actionable server message and
                    // would just be noise (and may fire repeatedly).
                    if (e && e.isServerRejection && e.serverMessage) this._showToast(t(e.serverMessage));
                },
                onClose: (ev, wasIntentional) => {
                    if (!wasIntentional) socketLost();
                    this._onAuthorityClose(wasIntentional);
                },
                onKicked: () => {
                    console.warn('[authority] kicked: signed in elsewhere');
                    this._cancelReconnect();
                    this.setState('kicked');
                    if (this.authorityClient) this.authorityClient.disconnect();
                    if (!settled) {
                        settled = true;
                        reject(new Error(t('Signed in elsewhere — this session was disconnected.')));
                    }
                },
                onTransition: (msg) => this._onTransitionFrame(msg),
                onTeleport: (msg) => this._onTeleportFrame(msg),
                onWaypointActivated: (msg) => {
                    // Light the marker on the ground the moment the server says
                    // so (SOMET-297). Without this the outline only becomes a
                    // filled diamond on the NEXT join, so the player walks onto
                    // a waypoint, the popup gains an entry, and the tile they
                    // are standing on still looks unvisited.
                    //
                    // Matched by tile, not by id: a landmark carries no id (the
                    // wire shape is kind/x/y/name/activated) and only one
                    // waypoint can occupy a tile -- waypoints_world_tile_unique
                    // and the tick loop's single-entry Map both say so.
                    const wp = msg && msg.waypoint;
                    if (wp && Array.isArray(this.landmarks)) {
                        for (const l of this.landmarks) {
                            if (l.kind === 'waypoint' && l.x === wp.x && l.y === wp.y) l.activated = true;
                        }
                    }
                    if (this.onWaypointActivated) this.onWaypointActivated(msg);
                },
            });
            this.authorityClient.connect(worldId, characterId);
        }).finally(() => {
            // A newer entry owns the queue now.
            if (entryToken === this._entryToken) {
                this.imageManager.resume();
                this._joinSocketLost = null;
            }
        });
        if (entryToken !== this._entryToken) return false;
        this.player.x = spawn.x;
        this.player.y = spawn.y;
        progress(t('Loading the map…'));
        // Bounded: this image queues behind the catalogue, and requests that never
        // finish would otherwise hold the loading screen up indefinitely. Nothing
        // draws from it without a null check, so going on without it is safe.
        this.imageManager.loadAll();
        await this.imageManager.whenSettled(['player'], { timeoutMs: NEARBY_ART_WAIT_MS });
        if (entryToken !== this._entryToken) return false;
        // Load the initial neighborhood before the first frame so we don't render empty.
        // An unloaded chunk is unwalkable, so a swallowed first-load failure used to
        // start the game with the player boxed in on an empty map. loadCenter retries
        // through the backoff; if the chunk under the player still is not there, the
        // join fails (and is retryable) instead of starting broken.
        const startX = this.player.x + this.player.width / 2;
        const startY = this.player.y + this.player.height / 2;
        if (!(await this.streamer.loadCenter(startX, startY))) {
            throw new Error(t('Could not load the map around your character. Check the connection and try again.'));
        }
        // The character is in the world from here on, so this wait stays short.
        await this.imageManager.whenSettled(nearbyCreatureArtKeys({
            creatures: [...this.creatures.creatures.values()],
            entityTypes, x: startX, y: startY, radius: NEARBY_CREATURE_RADIUS,
        }), { timeoutMs: NEARBY_ART_WAIT_MS });
        if (entryToken !== this._entryToken) return false;
        this.camera.update(this.player);

        this.resizeCanvas();
        this._resizeHandler = () => this.resizeCanvas();
        window.addEventListener("resize", this._resizeHandler);
        this.setupInput();
        // Amber readiness: the join was answered, the art waits settled and the
        // chunk under the player loaded. The first state frame and one drawn
        // frame after it are checked per frame (_amberPrereqsMet / gameLoop).
        this._amberEntryReady = true;

        if (this.animationFrameId) cancelAnimationFrame(this.animationFrameId);
        this.lastTime = performance.now();
        this.animationFrameId = requestAnimationFrame((t) => this.gameLoop(t));
        console.log(`chunked game loop started (world ${worldId})`);
        return true;
        } catch (err) {
            // A superseded run must not close the socket of the entry that replaced it.
            if (entryToken !== this._entryToken) return false;
            this._abortEntry();
            throw err;
        }
    }

    // Undo a half-finished initChunked: close the (possibly half-open) authority
    // socket, stop the render loop and return to the pre-game state, so the shell's
    // "try again" path starts from a clean slate.
    _abortEntry() {
        this._cancelReconnect();
        if (this.authorityClient) {
            try { this.authorityClient.disconnect(); } catch { /* already closed */ }
            this.authorityClient = null;
        }
        if (this.animationFrameId) {
            cancelAnimationFrame(this.animationFrameId);
            this.animationFrameId = null;
        }
        this.setState('menu');
    }

    // Preload approved tile textures/atlases so the renderer can draw them.
    // Fire-and-forget image loads (the renderer falls back to color until they
    // arrive); animated tiles also need their atlas manifest, fetched inline
    // and attached to the shared def so RenderSystem can crop frames.
    async _preloadTileAssets(tileTypes) {
        if (!tileTypes) return;
        for (const def of Object.values(tileTypes)) {
            const mode = def.render_mode || def.renderMode;
            // Versioned for the same reason as preloadSprites (imageManager
            // caches by bare asset key). SOMET-235: a re-approved tile texture
            // now lands under a brand-new job-id-scoped key rather than
            // overwriting the old one in place, so this `v` is
            // redundant-but-harmless insurance, not what makes the swap visible.
            const v = def.updated_at;
            if (def.image) {
                this.imageManager.load(def.image, assetUrl(API_URL, def.image, v));
            }
            // SOMET-768: an animated tile's atlas is only wanted while tile animation is on.
            if (mode === 'animated' && def.sprite?.atlas_key && this._animOn('tiles')) {
                this.imageManager.load(def.sprite.atlas_key, assetUrl(API_URL, def.sprite.atlas_key, v));
            }
        }
        // Separate loop (SOMET-742): every image above is requested before the first
        // await, so the caller's entry wait can see all of them.
        for (const def of Object.values(tileTypes)) {
            const mode = def.render_mode || def.renderMode;
            const v = def.updated_at;
            if (mode === 'animated' && def.sprite) {
                if (def.sprite.manifest_key && !def._manifest) {
                    try {
                        const r = await fetch(assetUrl(API_URL, def.sprite.manifest_key, v));
                        if (r.ok) def._manifest = await r.json();
                    } catch (_) { /* leave unset → renderer uses the static image or color */ }
                }
            }
        }
    }

    // Read-only live snapshot for the minimap HUD. Keeps Game the single source of
    // truth so the React component never reaches into engine internals. Returns
    // null unless we're actually in a playing chunked world.
    getMinimapSnapshot() {
        if (this.state !== 'playing' || !this.chunked || !this.player) return null;
        // movementKeys, not this.keys: the minimap's heading arrow would
        // otherwise keep pointing wherever a held key says while the player is
        // standing still with a panel open.
        const { dx, dy } = inputVector(movementKeys(this));
        if (dx !== 0 || dy !== 0) {
            const m = Math.hypot(dx, dy) || 1;
            this._minimapDir = { dx: dx / m, dy: dy / m };
        }
        return {
            worldId: this.worldId ?? null,
            chunkSize: this.chunkedMap ? this.chunkedMap.chunkSize : null,
            // SOMET-298. The same array the ground renderer draws, handed over
            // by reference on purpose: when onWaypointActivated flips a marker
            // to lit, the minimap changes on the very next frame with no
            // refetch and no second copy to keep in step.
            landmarks: this.landmarks || [],
            doorways: this.doorways || [],
            player: {
                x: this.player.x + (this.player.width || 0) / 2,
                y: this.player.y + (this.player.height || 0) / 2,
                dir: this._minimapDir || { dx: 0, dy: 1 },
            },
            creatures: (this.creatures ? this.creatures.all() : []).map((c) => ({ x: c.x, y: c.y, color: c.color })),
            // Only in the boss's own world: its coordinates mean nothing in another one.
            worldBoss: worldBossForMinimap(this.worldBossStatus || null, this.worldId, this.creatures && this.creatures.all ? this.creatures.all() : [], findWorldBossCreature),
            partyMembers: partyMarkersOf(this.party, this.localUserId, this.worldId),
            questGivers: (this.questGivers || []).map((qg) => ({
                x: qg.x,
                y: qg.y,
                name: t(qg.name || 'Quest Giver'),
            })),
            // One entry per village with something to do: { villageKey, marker }
            // where marker is "?" (turn in) or "!" (open to take at this level),
            // by the same rule as the markers above the quest givers.
            questMarkers: villageMarkers(this.allQuests, (this.progression && this.progression.level) || 1),
        };
    }

    // Read-only live snapshot for the travel popup (SOMET-293), same convention
    // as getMinimapSnapshot above. Its own method rather than a reuse of the
    // minimap's: that one maps every visible creature on each call, and the
    // popup needs exactly two facts. The player's CENTRE, because that is the
    // point the authority derives the player's tile from -- a snapshot handing
    // over the top-left corner would light the wrong tile near a boundary.
    getWaypointSnapshot() {
        if (this.state !== 'playing' || !this.chunked || !this.player) return null;
        return {
            worldId: this.worldId ?? null,
            playerX: this.player.x + (this.player.width || 0) / 2,
            playerY: this.player.y + (this.player.height || 0) / 2,
        };
    }

    // Read-only live snapshot for the character sheet HUD (SOMET-242), same
    // convention as getMinimapSnapshot above: Game stays the single source of
    // truth so the React component never reaches into engine internals. null
    // unless we're actually in a playing chunked world with a joined
    // progression row.
    getProgressionSnapshot() {
        if (this.state !== 'playing' || !this.chunked || !this.progression) return null;
        return { progression: this.progression, gold: this.gold };
    }

    // SOMET-483. One HTTP read of GET /api/progression, fired when the
    // Character tab is opened and again when the level actually changes.
    //
    // It writes ONLY progressionExtras -- never this.progression, which would
    // reintroduce the F1 race applyGoldResult's comment below describes. The
    // derived-`stats` half is additionally latched off once a socket frame has
    // carried it (mergeSeedStats), so a late response can never overwrite a
    // newer push. xpFloor/xpToNext/respecCost have no websocket sender at all,
    // so they are applied unconditionally.
    //
    // `_progressionBundleBusy` is a single-flight guard, not a cache: clicking
    // the tab five times must not issue five requests, but the sixth click
    // after the first settles must still refresh.
    // The websocket `progression` frame's whole effect. A METHOD rather than a
    // closure inside initChunked because the latch below is a rule, and a rule
    // buried in a closure that needs a live websocket to reach is a rule
    // nothing tests -- which is how this epic shipped nine features that were
    // live in the database and inert in play.
    //
    // This is still the SINGLE writer of this.progression: an unconditional
    // overwrite on the one channel that has a real ordering guarantee (see
    // progressionExtras.js's header, and applyGoldResult's below).
    //
    // The derived bundle rides the same frame (contract §6.3) and latches the
    // HTTP seed off once it has. A level change triggers ONE targeted refetch
    // of the level-dependent xpFloor/xpToNext/respecCost -- a level-up is a
    // real event, not the no-op push the original sheet was required not to
    // refetch on.
    _applyProgressionFrame(msg) {
        if (!msg || !msg.progression) return;
        const prevLevel = this.progression ? this.progression.level : null;
        this.progression = msg.progression;
        if (frameCarriesStats(msg)) {
            this.progressionExtras = mergeFrameStats(this.progressionExtras, msg);
            this._statsFromSocket = true;
        }
        if (msg.progression.level !== prevLevel) this._refreshProgressionBundle();
    }

    _refreshProgressionBundle() {
        if (this._progressionBundleBusy) return;
        this._progressionBundleBusy = true;
        fetchProgression()
            .then((bundle) => {
                if (!bundle) return;
                this.progressionExtras = mergeLevelInfo(this.progressionExtras, bundle);
                this.progressionExtras = mergeSeedStats(
                    this.progressionExtras, bundle, this._statsFromSocket,
                );
            })
            .catch(() => { /* the next tab-open or level-up retries */ })
            .finally(() => { this._progressionBundleBusy = false; });
    }

    // Everything the Character pane renders, assembled fresh each frame from
    // the single-writer row plus the extras above. Not cached: a kill that
    // levels the player up must move the bar on the very next frame.
    // A skill's cooldown in seconds. Damaging skills are hasted by the server's
    // own number (derived stats `skillCooldownMult`, playerStats.js), so the
    // hotbar timer matches the server's gate instead of being a second copy of
    // the rule. Before the first stats frame the base cooldown stands.
    _skillCooldownSec(s) {
        const base = s.cooldown || 1;
        const view = this.characterView();
        const m = view && view.stats && view.stats.skillCooldownMult;
        if (!m) return base;
        const k = s.type === 'melee' ? m.melee : (s.type === 'magic' ? m.spell : 1);
        return base * (Number(k) > 0 ? Number(k) : 1);
    }

    characterView() {
        return buildCharacterView({
            progression: this.progression,
            extras: this.progressionExtras,
            className: this.className,
            mainStat: this.mainStat,
        });
    }

    // SOMET-493 -- the in-game Settings panel's read side, following the same
    // convention as getMinimapSnapshot/getProgressionSnapshot above: React
    // polls Game rather than reaching into engine internals, so there is one
    // source of truth for what the settings currently are.
    //
    // `autoLoot` is the SERVER's value (every `state` frame overwrites it), so
    // a panel rendering from this snapshot cannot show a flip the server never
    _loadKeybinds() {
        try {
            if (typeof localStorage !== 'undefined') {
                const raw = localStorage.getItem('something2_keybinds');
                if (raw) {
                    const parsed = JSON.parse(raw);
                    const merged = mergeKeybinds(parsed);
                    return merged;
                }
            }
        } catch {
            // ignore
        }
        return { ...DEFAULT_KEYBINDS };
    }

    setKeybinds(binds) {
        const merged = mergeKeybinds(binds);
        // The Settings panel pushes its binds on every poll (twice a second): an unchanged set is not
        // written to storage again.
        if (this.keybinds && JSON.stringify(this.keybinds) === JSON.stringify(merged)) return;
        this.keybinds = merged;
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem('something2_keybinds', JSON.stringify(this.keybinds));
            }
        } catch {
            // ignore
        }
    }

    getKeybinds() {
        return { ...DEFAULT_KEYBINDS, ...(this.keybinds || {}) };
    }

    // Settings panel snapshot.
    getSettingsSnapshot() {
        if (this.state !== 'playing' || !this.chunked) return null;
        return {
            autoLoot: this.autoLoot === true,
            inspect: this.inspectEnabled === true,
            constantAttack: this.constantAttack === true,
            keybinds: this.getKeybinds(),
        };
    }

    // Ask the server to turn auto-loot on/off. Returns whether the intent
    // actually went out: on a dead socket the send is silently dropped and no
    // later `state` frame can correct us, so an unconditional local flip would
    // leave the UI reading a value the server never agreed to -- the exact
    // failure this flag's wire echo exists to prevent. The optimistic local
    // mirror is kept (the panel would otherwise not move until the next state
    // frame) but only on a send that left.
    setAutoLoot(on) {
        const want = on === true;
        if (!this.authorityClient) return false;
        if (!this.authorityClient.sendAutoLoot(want)) return false;
        this.autoLoot = want;
        return true;
    }

    // SOMET-656: a creature's hp drop plays its damage action (on top of
    // whatever onCreatureDamage already does), and a creature that leaves the
    // snapshot drops its animation record.
    // Whether the client currently tracks the actor behind an anim key; the
    // server broadcasts attacks/impacts/sfx world-wide, tracked or not.
    _isTrackedActor(key) {
        if (key === 'self') return true;
        const id = key.slice(2);
        const num = Number(id);
        const has = (m) => !!m && (m.has(id) || (Number.isFinite(num) && m.has(num)));
        if (key.startsWith('c:')) return has(this.creatures);
        if (key.startsWith('p:')) return has(this.remotePlayers);
        return false;
    }

    // The creature snapshot's neighbourhood as a point test (corpses.aoiFilter),
    // or null before a chunked world is up.
    _creatureAoi() {
        const n = this.chunkedMap && this.chunkedMap.chunkSize;
        return this.player ? aoiFilter(this.player.x, this.player.y, n) : null;
    }

    // What the camera and the map loader follow: the player, or their body.
    _viewTarget() {
        return this._deathView || this.player;
    }

    // Lay down the body of player `p` who died at (x, y). Returns it, or null when the
    // animation is off or their sheet has no death row.
    _addPlayerCorpse(p, userId, x, y) {
        if (!p || !this._animOn('death')) return null;
        const scale = appearanceDrawScale(p.imageKey);
        const corpse = makePlayerCorpse({ ...p, id: `p:${userId}` }, x, y, performance.now(), scale);
        if (corpse) this.corpses.add(corpse);
        return corpse;
    }

    // `seen`: the remote players of the frame before, since the respawn may have
    // taken the dead one out of this frame's list.
    _notePlayerDeaths(sfx, seen) {
        if (!Array.isArray(sfx)) return;
        for (const e of sfx) {
            if (!e || e.e !== 'death' || typeof e.a !== 'string' || !e.a.startsWith('p:')) continue;
            const id = e.a.slice(2);
            if (id === String(this.localUserId)) this._startDeathView(e.x, e.y);
            else for (const [rid, p] of seen || []) if (String(rid) === id) this._addPlayerCorpse(p, id, e.x, e.y);
        }
    }

    // Keep the view on the local player's body for a moment. True while it does.
    _startDeathView(x, y) {
        if (this._deathView) return true;
        const body = this._addPlayerCorpse(this.player, this.localUserId, x, y);
        if (!body) return false;
        this._deathView = { x: body.x, y: body.y, width: body.width, height: body.height };
        this._attackHeld = false;
        this._deathViewTimer = setTimeout(() => {
            const msg = this._deathTransition;
            this._dropDeathView();
            if (msg) this._onTransitionFrame({ ...msg, death: false });
        }, body.frames * DEATH_FRAME_MS + DEATH_VIEW_HOLD_MS);
        return true;
    }

    _dropDeathView() {
        clearTimeout(this._deathViewTimer);
        this._deathView = null;
        this._deathViewTimer = null;
        this._deathTransition = null;
    }

    _bindCreatureAnim(manager) {
        const prev = manager.onCreatureDamage;
        manager.onCreatureDamage = (creature, dmg) => {
            if (this.entityAnim) this.entityAnim.noteHit(`c:${creature.id}`, performance.now());
            if (typeof prev === 'function') prev(creature, dmg);
        };
        manager.onCreatureRemoved = (creature) => {
            if (this.entityAnim) this.entityAnim.forget(`c:${creature.id}`);
        };
        // A killed creature with a death row stays as a corpse (systems/corpses.js).
        manager.onCreaturesRemoved = (list) => {
            // SOMET-768: death animations off -> no corpse, the creature just goes.
            if (this.corpses && this._animOn('death')) this.corpses.onRemovedBatch(list, performance.now(), this._creatureAoi());
        };
        manager.onCreatureAdded = (creature) => {
            if (this.corpses) this.corpses.dropId(creature.id);
        };
    }

    // SOMET-494 -- send an attack toward wherever the cursor is NOW.
    //
    // The aim is recomputed per send rather than captured at mousedown, so a
    // held attack follows the pointer: swinging at where the cursor was a
    // second ago is not what "hold to keep attacking" means to anyone.
    _sendAttackAtCursor() {
        if (this._deathView) { this._attackHeld = false; return; }
        if (!this.authorityClient || !this.camera) return;
        // Sealed in amber: never attack. The press may break the seal instead,
        // and the hold ends either way (a repeat would just ask again).
        if (this.amber) {
            this._attackHeld = false;
            this._amberInput('attack');
            return;
        }
        const pcx = (this.player && this.player.x != null) ? (this.player.x + (this.player.width || 64) / 2) : 0;
        const pcy = (this.player && this.player.y != null) ? (this.player.y + (this.player.height || 64) / 2) : 0;
        const canW = (this.canvas && this.canvas.width) || GAME_WIDTH;
        const canH = (this.canvas && this.canvas.height) || GAME_HEIGHT;
        const { nx, ny } = aimVector(
            this._cursorX ?? canW / 2,
            this._cursorY ?? canH / 2,
            this.camera, pcx, pcy,
        );
        this.authorityClient.sendAttack(nx, ny);
        this._lastAttackSentAt = performance.now();
        // SOMET-656: the local swing plays at send time, not one round trip later.
        if (this.entityAnim) this.entityAnim.noteAttack('self', this._lastAttackSentAt, false);
        if (this.player) {
            const f = facingFromVector(
                Math.abs(nx) > 0.3 ? Math.sign(nx) : 0,
                Math.abs(ny) > 0.3 ? Math.sign(ny) : 0
            );
            if (f) this.player.facing = f;
        }
    }

    // True while any full-screen panel owns the cursor. The same three panels
    // RenderSystem suppresses the inspect card for -- it computes that from
    // the render params it is handed rather than calling this, since it must
    // answer for the frame it is drawing, not for the tick that follows.
    _anyPanelOpen() {
        return this.inventoryOpen === true || this.shopOpen === true || this.bankOpen === true
            || this.tradeOpen === true || this.passiveTreeOpen === true || this.lootFilterOpen === true;
    }

    // One repeat step, called from update(). Everything it decides lives in
    // core/constantAttack.js so the conditions can be asserted directly --
    // a stuck hold is an input bug no screenshot shows and no player can undo
    // without reloading.
    _tickConstantAttack() {
        if (!this._attackHeld) return;
        // A panel opening ENDS the hold rather than merely pausing it. Pausing
        // would resume swinging the moment the panel closed, off a button
        // press the player made before they went shopping.
        if (this._anyPanelOpen()) { this._attackHeld = false; return; }
        const should = shouldRepeatAttack({
            enabled: this.constantAttack === true,
            held: true,
            playing: this.state === 'playing' && !!this.chunked && !!this.authorityClient,
            panelOpen: false,
            lastSentAt: this._lastAttackSentAt,
        }, performance.now());
        if (should) this._sendAttackAtCursor();
    }

    _stopChanneledSkill(skillId) {
        const id = skillId || this._channeledSkillId;
        if (id) {
            const nowMs = performance.now();
            const RELEASE_CD_MS = 1000; // 1 second cooldown after releasing channeled skill
            const existingCd = this.skillCooldowns.get(id) || 0;
            if (nowMs >= existingCd) {
                this.skillCooldowns.set(id, nowMs + RELEASE_CD_MS);
            }
        }
        this._channeledSlot = null;
        this._channeledSkillId = null;
        this._channelTicks = 0;
        if (this.activeBuffs) this.activeBuffs.delete('channel_focus');
    }

    // Shift held while moving: should this frame sprint? The same rule the server applies
    // (core/sprint.js); a mismatch only costs a small reconcile. The local stamina is
    // drained here and overwritten by the next server frame.
    _sprintNow(keys, dt) {
        const { dx, dy } = inputVector(keys);
        const shift = !!(keys && (keys.shift || keys.shiftleft || keys.shiftright));
        const stamina = this.localStamina != null ? this.localStamina : 100;
        const on = sprintWanted({
            shift,
            moving: dx !== 0 || dy !== 0,
            stamina,
            active: !!this._sprintActive,
            locked: !!this._sprintLockedServer,
            speedMult: this.selfSpeedMult,
            channeling: this._channeledSlot != null,
        });
        this._sprintActive = on;
        if (on) this.localStamina = drainStamina(stamina, dt);
        return on;
    }

    _isSlotHeld(slot) {
        if (!this.keys) return false;
        const binds = this.keybinds || DEFAULT_KEYBINDS;
        const bind = String(binds[`slot${slot}`] || `${slot}`).toLowerCase().trim();
        if (bind === 'mouse1' || bind === 'lmb' || bind === 'left' || bind === 'left click') {
            return false;
        }
        if (this.keys[bind] || this.keys[`${slot}`] || this.keys[`digit${slot}`] || this.keys[`numpad${slot}`]) {
            return true;
        }
        if (bind === ' ' || bind === 'space' || bind === 'spacebar') {
            return !!this.keys[' '] || !!this.keys['space'] || !!this.keys['spacebar'];
        }
        if (bind === 'mouse2' || bind === 'rmb' || bind === 'right') {
            return !!this.keys['mouse2'] || !!this.keys['rmb'] || !!this.keys['right'];
        }
        if (bind === 'mouse3' || bind === 'mmb' || bind === 'middle') {
            return !!this.keys['mouse3'] || !!this.keys['mmb'] || !!this.keys['middle'];
        }
        if (bind === 'mouse4' || bind === 'back') {
            return !!this.keys['mouse4'] || !!this.keys['back'];
        }
        if (bind === 'mouse5' || bind === 'forward') {
            return !!this.keys['mouse5'] || !!this.keys['forward'];
        }
        if (this.keys[`key${bind}`]) return true;
        return false;
    }

    _tickConstantSkills() {
        if (!this.constantAttack) return;
        if (this.state !== 'playing' || !this.chunked || !this.authorityClient) return;
        if (this._anyPanelOpen()) return;

        const nowMs = performance.now();
        for (let slot = 1; slot <= 9; slot++) {
            if (this._isSlotHeld(slot)) {
                const s = this.hotbarSkills.get(slot);
                if (!s) continue;
                if (s.channeled || isTransformationSkill(s)) continue;

                const readyAt = this.skillCooldowns.get(s.id) || 0;
                if (nowMs >= readyAt) {
                    this._activateHotbarSkill(slot, true);
                }
            }
        }
    }

    _tickChanneledSkill() {
        if (this._channeledSlot == null) return;
        if (this._anyPanelOpen()) {
            this._stopChanneledSkill();
            return;
        }
        const s = this.hotbarSkills.get(this._channeledSlot);
        if (!s || !s.channeled || s.id !== this._channeledSkillId) {
            this._stopChanneledSkill();
            return;
        }

        if (!this._isSlotHeld(this._channeledSlot)) {
            this._stopChanneledSkill();
            return;
        }

        const nowMs = performance.now();
        const CHANNEL_INTERVAL_MS = 250;
        if (nowMs - (this._lastChannelTick || 0) >= CHANNEL_INTERVAL_MS) {
            this._lastChannelTick = nowMs;
            this._channelTicks = (this._channelTicks || 0) + 1;
            this._activateHotbarSkill(this._channeledSlot, true);
        }
    }

    // The server refused a cast: take back what the client did in advance and say why.
    _onSkillRefused(msg) {
        if (!msg) return;
        // Sealed in amber: stop any held skill/attack repeat, or every held input
        // earns another refusal.
        if (msg.reason === 'amber') this._stopConstantAttack();
        // A channel the server will not continue ends here, with no release cooldown.
        // A 'cooldown' tick is only ahead of the server's gate: the channel goes on.
        if (msg.reason !== 'cooldown' && this._channeledSkillId === msg.skillId) {
            this._channeledSlot = null;
            this._channeledSkillId = null;
            this._channelTicks = 0;
            if (this.activeBuffs) this.activeBuffs.delete('channel_focus');
        }
        rollbackCast(this, msg.skillId);
        // No life was paid, so the next drop in HP is not an expected one.
        this._expectSelfHpDropUntil = 0;
        // Network jitter can bunch two channel ticks inside the server's gap: not news.
        if (msg.reason === 'cooldown' && this._channeledSkillId === msg.skillId) return;
        this._showToast(t(refusalText(msg)));
    }

    // The server refused an attack. Only a refusal the player cannot wait out
    // ends the hold -- see refusalStopsHold for why a cooldown refusal must
    // not, and why a shock interrupt must not either.
    _onAttackRefused(msg) {
        // 'amber': sealed, refused until the seal ends -- a held button would
        // only collect a refusal per repeat.
        if (refusalStopsHold(msg && msg.reason) || (msg && msg.reason === 'amber')) this._stopConstantAttack();
    }

    // Ends a held attack. Public-ish because two different server frames reach
    // it (`attackrefused` and `noammo`) and both mean the same thing to the
    // player: you have run out, so the character stops.
    _stopConstantAttack() {
        this._attackHeld = false;
        this._stopChanneledSkill();
    }

    // Purely local: no server involvement, so unlike setAutoLoot this always
    // takes. Turning it OFF drops any pinned target too, or the card would
    // hang on screen until the pin expired.
    setInspectEnabled(on) {
        this.inspectEnabled = on === true;
        if (!this.inspectEnabled) {
            this._inspectPinnedKey = null;
            this._inspectPinnedUntil = 0;
        }
        return this.inspectEnabled;
    }

    // SOMET-494. Also local. Turning it OFF drops any hold in progress, so the
    // character stops swinging the instant the box is unticked rather than
    // when the player happens to let go.
    setConstantAttack(on) {
        this.constantAttack = on === true;
        if (!this.constantAttack) this._attackHeld = false;
        return this.constantAttack;
    }

    // Write-through cache update for gold ONLY (SOMET-242 D1 fix, narrowed by
    // the F1 fix below). The passive-tree overlay's respec calls this right
    // after a successful respec HTTP response so the canvas-drawn gold HUD
    // (RenderSystem reads this.gold directly) reflects the payment
    // immediately, the same way D1 originally fixed the sheet's own stale
    // display.
    //
    // This used to also accept and apply `progression` the same way -- that
    // was D1's fix. F1 (a later browser pass) found it was racy: the HTTP
    // response and a concurrent kill/death websocket push travel on two
    // independent connections with no ordering guarantee between them, so a
    // late allocate/respec response could overwrite a NEWER kill/death push
    // with a stale pre-mutation snapshot, silently undoing a level-up in the
    // display. Fixed by removing progression from this method entirely:
    // this.progression now has exactly one writer, the onProgression
    // websocket handler above, which is the only channel with a genuine
    // ordering guarantee (a single WebSocket connection preserves send
    // order, and server.js's refreshPlayerStats -- e77d929/bbab966 -- now
    // pushes a 'progression' frame after every successful allocate/respec
    // too, through that same ordered channel). See progressionExtras.js's
    // module header for the full reasoning, including why a naive
    // "only apply if experience increased" guard was considered and
    // rejected (death decreases experience, so that check is not a valid
    // total order either).
    //
    // gold has no equivalent websocket echo for a respec (refreshPlayerStats
    // does not carry gold, and a respec never sends a 'wallet' message), so
    // it keeps being written through directly here -- a real, narrower
    // version of the same race remains possible against a concurrent
    // 'wallet' push (e.g. an item pickup mid-respec), left as a documented,
    // out-of-scope residual risk in the task report rather than silently
    // ignored.
    applyGoldResult(gold) {
        if (typeof gold === 'number') this.gold = gold;
    }

    destroy() {
        this._entryToken = (this._entryToken || 0) + 1;
        this._dropDeathView();
        if (this._resizeHandler) window.removeEventListener('resize', this._resizeHandler);
        this._disconnectCanvasContainerObserver();
        if (this._keydownHandler) window.removeEventListener('keydown', this._keydownHandler);
        if (this._keyupHandler) window.removeEventListener('keyup', this._keyupHandler);
        if (this._contextMenuHandler) window.removeEventListener('contextmenu', this._contextMenuHandler);
        if (this._blurHandler) window.removeEventListener('blur', this._blurHandler);
        if (this._mouseMoveHandler) this.canvas.removeEventListener('mousemove', this._mouseMoveHandler);
        if (this._mouseDownHandler) this.canvas.removeEventListener('mousedown', this._mouseDownHandler);
        if (this._mouseUpHandler) this.canvas.removeEventListener('mouseup', this._mouseUpHandler);
        if (this._windowMouseUpHandler) window.removeEventListener('mouseup', this._windowMouseUpHandler);
        if (this._wheelHandler) this.canvas.removeEventListener('wheel', this._wheelHandler);
        if (this._auxClickHandler) {
            window.removeEventListener('auxclick', this._auxClickHandler);
            if (this.canvas) this.canvas.removeEventListener('auxclick', this._auxClickHandler);
        }
        this._cancelReconnect();
        // Send a pending loot filter edit while the socket is still open (and drop its timer).
        this._flushLootFilter();
        if (this.authorityClient) this.authorityClient.disconnect();
        if (this._audioMissTimer) clearInterval(this._audioMissTimer);
        if (this.audio) { this.audio.destroy(); this.audio = null; }

        cancelAnimationFrame(this.animationFrameId);
    }

    update(dt){
        this._expireTradeInvite();
        if(this.state !== 'playing') return;
        if (this.chunked) {
            const cx = this.player.x + this.player.width / 2;
            const cy = this.player.y + this.player.height / 2;
            if (this.audio) {
                this.audio.tick(this.chunkedMap.biomeAt(cx, cy), performance.now());
                // SOMET-605: half the viewport diagonal in world units, per
                // tick (spec §4.4); the boss presence loop's in/out edge.
                this.audio.setScreenRadius(screenRadiusWorld(
                    (this.canvas && this.canvas.width) || GAME_WIDTH,
                    (this.canvas && this.canvas.height) || GAME_HEIGHT,
                ));
                // Task 7 (game audio slice 3): creature/world-point "nearby"
                // ambience. tickNearby is internally throttled to 250ms, so
                // this passes a thunk (fix round 1, item 3) rather than
                // merging the six arrays here on every one of the other ~59
                // frames per second it does nothing with them -- the spread
                // only actually runs on a tick that proceeds past the
                // throttle. AudioEngine itself filters out anything missing
                // an `art` field, so a plain village (no chests/gem/skill
                // merchants this run) still works with the rest present.
                this.audio.tickNearby(this.creatures.creatures, () => [
                    ...(this.landmarks || []),
                    ...(this.worldChests || []),
                    ...(this.merchants || []),
                    ...(this.gemMerchants || []),
                    ...(this.skillMerchants || []),
                    ...(this.questGivers || []),
                    ...(this.banks || []),
                ], { x: cx, y: cy });
            }
            const view = this._viewTarget();
            this.streamer.update(view.x + view.width / 2, view.y + view.height / 2); // fire-and-forget; wanted-guard makes it safe
            const nowMs = performance.now();
            // Amber Stance: while sealed nothing moves and no input is sent. A
            // fresh move press (not one held since before the seal) breaks it. The
            // latch is released by the raw keys: a panel hiding them is no release.
            if (this.amber && !this._deathView) {
                const raw = inputVector(this.keys);
                if (raw.dx === 0 && raw.dy === 0) this._amberMoveLatched = false;
                else if (!this._amberMoveLatched) {
                    const held = inputVector(movementKeys(this));
                    if (held.dx !== 0 || held.dy !== 0) {
                        this._amberMoveLatched = true;
                        this._amberInput('move');
                    }
                }
            }
            const keys = this.amber || this._deathView ? NO_KEYS : movementKeys(this);
            const isAttacking = this._attackHeld || (nowMs - (this._lastAttackSentAt || 0) < 250);
            const sprint = this._sprintNow(keys, dt); // hold Shift (core/sprint.js)
            this.player.update(dt, keys, this.chunkedMap, isAttacking, sprint); // local prediction
            // Send input to the authority; buffer actual sends for reconciliation.
            if (this.authorityClient && !this.amber) {
                const { dx, dy } = inputVector(keys);
                const s = this.authorityClient.sendInput(dx, dy, dt, sprint);
                if (s.sent) {
                    if (Array.isArray(s.inputs)) {
                        for (const inp of s.inputs) {
                            this._inputBuffer.push({ seq: inp.seq, dx: inp.dx, dy: inp.dy, dt: inp.dt, sprint: !!inp.sprint });
                        }
                    } else {
                        this._inputBuffer.push({ seq: s.seq, dx: s.dx, dy: s.dy, dt: s.dt, sprint: !!sprint });
                    }
                }
            }
            this._tickConstantAttack();
            this._tickChanneledSkill();
            this._tickConstantSkills();
            this._tickSprintWind(dt);
            if (this.skillVisuals && this.skillVisuals.length > 0) {
                this.skillVisuals = updateSkillVisuals(this.skillVisuals, dt, nowMs, (proj) => {
                    const elem = (proj && proj.element) || 'fire';
                    const vfxName = (proj && proj.vfxName) || 'fireball_blast';
                    const reach = (proj && proj.reach) || ((proj && proj.radius) ? proj.radius * 3.5 : 80);
                    const toX = proj && proj.toX != null ? proj.toX : 0;
                    const toY = proj && proj.toY != null ? proj.toY : 0;
                    addEffects(this.vfx, [{
                        v: vfxName,
                        x: toX,
                        y: toY,
                        nx: (proj && proj.aimNx) || Math.cos((proj && proj.aimAngle) || 0),
                        ny: (proj && proj.aimNy) || Math.sin((proj && proj.aimAngle) || 0),
                        reach,
                        arc: Math.PI * 2,
                        el: elem,
                        hit: true,
                    }], nowMs, this.vfxDefs);
                    addBlasts(this.blasts, [{ x: toX, y: toY, radius: Math.max(80, reach), element: elem }], nowMs);
                    this.vfx = capParticles(this.vfx);
                });
                this.skillVisuals = pruneSkillVisuals(this.skillVisuals, nowMs);
            }
            if (this.floatingTexts && this.floatingTexts.length > 0) {
                const nowMs = performance.now();
                this.floatingTexts = this.floatingTexts.filter(ft => (nowMs - ft.createdAt) < (ft.duration * 1000));
            }
            this.creatures.interpolate(dt);
            if (this.projectiles) this.projectiles.interpolate(dt);
            this.camera.update(this._viewTarget());
            return;
        }
    }

    // Authoritative tick from the world authority. Reconcile the local player
    // (snap to server pos for the acked seq, replay un-acked inputs) and refresh
    // remote players for the renderer.
    // Amber Stance, per state frame: the own amber (replaced every frame -- the
    // key is absent when unsealed), and a fade start for every player whose
    // amber just left the snapshot. Remote players carry `amber` through
    // remotePlayerFromFrame's spread. Runs after this.remotePlayers is rebuilt;
    // `prevRemote` is read off the previous map via this._amberPrevRemote.
    _applyAmberFrame(mine) {
        const now = performance.now();
        this._amberSawState = true;
        this._amberFrameAt = now;
        const fades = this._amberFades;
        const prevSelf = this.amber;
        const next = mine ? snapshotAmber(mine.amber) : null;
        if (next && prevSelf && next.a !== prevSelf.a) this._amberBrokeFor = null;
        this.amber = next;
        if (this.player) this.player.amber = next;
        // A new seal: a movement key already held (portal entered while holding W)
        // is not a fresh press and must not break it.
        if (next && (!prevSelf || next.a !== prevSelf.a)) {
            const held = inputVector(this.keys);
            this._amberMoveLatched = held.dx !== 0 || held.dy !== 0;
        }
        if (next) this._amberWantVariant(next.v);
        const selfId = this.localUserId;
        if (selfId != null) {
            if (next) fades.delete(selfId);
            else if (prevSelf) fades.set(selfId, { at: now, v: prevSelf.v, a: prevSelf.a });
        }
        const prevRemote = this._amberPrevRemote;
        if (prevRemote) {
            for (const [id, p] of prevRemote) {
                if (!p || !p.amber) continue;
                const cur = this.remotePlayers && this.remotePlayers.get(id);
                if (cur && !cur.amber) fades.set(id, { at: now, v: p.amber.v ?? null, a: p.amber.a });
            }
        }
        if (this.remotePlayers) {
            for (const [id, p] of this.remotePlayers) {
                if (!p || !p.amber) continue;
                fades.delete(id);
                this._amberWantVariant(p.amber.v);
            }
        }
        for (const [id, f] of fades) if (now - f.at >= AMBER_FADE_MS) fades.delete(id);
        this._amberPrevRemote = null;
    }

    _onWorldState(msg) {
        this.lastServerTick = msg.tick || 0;
        // Walk away from the smith and his menu closes: the server only enchants within reach, so an
        // open menu out of range would just answer every click with a refusal.
        if (this.forgeOpen && this.player) {
            const fx = this.player.x + (this.player.width || 64) / 2;
            const fy = this.player.y + (this.player.height || 64) / 2;
            const near = (Array.isArray(this.blacksmiths) ? this.blacksmiths : [])
                .some((bs) => Math.hypot(bs.x - fx, bs.y - fy) <= 220);
            if (!near) this.forgeOpen = false;
        }
        const next = new NativeMap();
        // Before the local player's own block: it goes by whether the view is on their body.
        this._notePlayerDeaths(msg.sfx, this.remotePlayers);
        let mine = null;
        for (const p of (msg.players || [])) {
            if (p.id === this.localUserId) { mine = p; continue; }
            const prevRemote = this.remotePlayers && this.remotePlayers.get(p.id);
            if (prevRemote && prevRemote.hp !== undefined && p.hp !== undefined && p.hp < prevRemote.hp) {
                const dmg = Math.round(prevRemote.hp - p.hp);
                if (dmg > 0) {
                    this.spawnFloatingText(p.x, p.y - 25, `-${dmg}`, '#ef4444', { size: 14, bold: true });
                    if (this.entityAnim) this.entityAnim.noteHit(`p:${p.id}`, performance.now());
                }
            }
            // The field list lives in worldPlayers.js so a test can hold it:
            // this map is built from named fields, not a spread, so anything
            // the server sends and the list omits is dropped SILENTLY. See
            // that module's header for the bug that taught us.
            const remote = remotePlayerFromFrame(p);
            remote.imageKey = appearanceImageKey(remote.className, remote.appearanceVariant);
            const visual = this.appearanceVisuals && this.appearanceVisuals.get(remote.imageKey);
            if (visual) {
                remote.renderMode = visual.renderMode;
                remote.sprite = visual.sprite;
            }
            next.set(p.id, remote);
        }
        // SOMET-656: a player who left this frame takes its anim record along.
        if (this.entityAnim && this.remotePlayers) {
            for (const id of this.remotePlayers.keys()) {
                if (!next.has(id)) this.entityAnim.forget(`p:${id}`);
            }
        }
        this._amberPrevRemote = this.remotePlayers || null;
        this.remotePlayers = next;
        // No local row this frame (dead, between worlds): its buff list is stale, so
        // no buff aura may draw from it.
        if (!mine && this.player) this.player.buffs = [];
        this._applyAmberFrame(mine);
        if (mine) {
            if (this.player && this.player.hp !== undefined && mine.hp !== undefined && mine.hp < this.player.hp) {
                const dmg = Math.round(this.player.hp - mine.hp);
                // A drop the player just paid for (a Life-cost skill) is not a hit:
                // no hit animation, no red number.
                const selfInflicted = performance.now() < (this._expectSelfHpDropUntil || 0);
                if (dmg > 0 && !selfInflicted) {
                    if (this.entityAnim) this.entityAnim.noteHit('self', performance.now());
                    const jitterX = (Math.random() - 0.5) * 12;
                    this.spawnFloatingText(this.player.x + jitterX, this.player.y - 25, `-${dmg}`, '#ef4444', { size: 16, bold: true });
                }
            } else if (this.player && this.player.hp !== undefined && mine.hp !== undefined && mine.hp > this.player.hp) {
                const heal = Math.round(mine.hp - this.player.hp);
                // Passive regeneration arrives as a trickle of small gains every
                // few ticks; only a substantial one (> MIN_HEAL_TEXT) is worth a
                // floating number. HP bar and orb still move for every point.
                if (!this._deathView && shouldShowHealText(heal, this.uiPrefs.minHealText)) {
                    const jitterX = (Math.random() - 0.5) * 12;
                    this.spawnFloatingText(this.player.x + jitterX, this.player.y - 25, t('+{n} HP', { n: heal }), '#4ade80', { size: 16, bold: true });
                }
            }
            this.player.hp = mine.hp;
            this.player.maxHp = mine.maxHp;
            this.activeForm = formFromBuffs(mine.buffs); // server-authoritative form (null when no form buff / field omitted)
            this._syncBuffsFromServer(mine.buffs);
            // The raw snapshot entries (castAt, auraRadius) for the buff auras. REPLACED
            // every frame: the server omits `buffs` when there are none.
            this.player.buffs = snapshotBuffs(mine.buffs);
            // Assigned on EVERY frame, including the (common) one where the
            // server omits the field — otherwise a `if (mine.effects)` guard
            // would leave the HUD reading "Burning" long after the burn ended.
            this.player.effects = mine.effects || null;
            // The +N of the weapon in hand (omitted by the server below +1): drives the aura.
            this.player.enchant = Number(mine.enchant) || 0;
            // The leech-aura radius (SOMET-523). The server sends it on every player
            // row, the local one included, but this list is a hand-written copy of
            // the fields the frame handler takes -- and it never named `aura`, so
            // the ring was drawn around everyone EXCEPT yourself. Omitted by the
            // server when there is no aura, hence the explicit 0 every frame.
            this.player.aura = Number(mine.aura) || 0;
            // Equipped items the character no longer qualifies for (still worn, doing
            // nothing). Omitted by the server when empty.
            this.player.dormantGear = Array.isArray(mine.dormantGear) ? mine.dormantGear : [];
            // SOMET-606. Both assigned EVERY frame (the server omits them when
            // clear -- same reason as `effects` above).
            this.selfSpeedMult = selfSpeedMult(msg);
            this.player.debuffSpeedMult = this.selfSpeedMult;
            this.auraDebuffRows = debuffHudEntries(msg.debuffs);
            // SOMET-607 (S5, spec §4.4): "apply" plays when the LOCAL player
            // enters an enemy aura. The server pushes the current debuff set
            // every frame, not a one-shot "you just entered" event, so it is
            // synthesized here by diffing against last frame's names.
            const justApplied = newlyAppliedAuraNames(this.selfAuraNames, msg.debuffs);
            this.selfAuraNames = new Set((msg.debuffs || []).filter(Boolean).map((d) => d.n).filter(Boolean));
            if (justApplied.length && this.audio) {
                this.audio.playSfxEvents(justApplied.map((n) => ({
                    e: 'apply', c: n, a: `p:${this.localUserId}`, x: this.player.x, y: this.player.y,
                })), {
                    listener: {
                        x: this.player.x + (this.player.width || 0) / 2,
                        y: this.player.y + (this.player.height || 0) / 2,
                    },
                    ownActor: `p:${this.localUserId}`,
                });
            }
            // SOMET-523. Assigned on EVERY frame for the same reason `effects`
            // is one line up: the server OMITS the field entirely when the
            // player has no aura, so a guarded assignment would leave a ring
            // on screen after a respec removed the node.
            const keys = this.amber || this._deathView ? NO_KEYS : movementKeys(this);
            const { dx, dy } = inputVector(keys);
            const nowMs = performance.now();
            const isAttacking = this._attackHeld || (nowMs - (this._lastAttackSentAt || 0) < 250);
            const isMoving = (dx !== 0 || dy !== 0);
            if (mine.facing && !isAttacking && !isMoving && !this.player.facing) {
                this.player.facing = mine.facing;
            }
            const pendingDt = (this.authorityClient && typeof this.authorityClient._accumDt === 'number')
                ? this.authorityClient._accumDt
                : 0;
            const out = reconcile(
                { x: mine.x, y: mine.y },
                msg.ackSeq || 0,
                this._inputBuffer,
                this.chunkedMap,
                { width: this.player.width, height: this.player.height, speed: PLAYER_SPEED_EFFECTIVE * this.selfSpeedMult },
                { dx, dy, dt: pendingDt, sprint: !!this._sprintActive }
            );
            const errX = out.x - this.player.x;
            const errY = out.y - this.player.y;
            const errDist = Math.hypot(errX, errY);
            if (errDist > 64) {
                this.player.x = out.x;
                this.player.y = out.y;
            } else if (isMoving ? errDist >= 1.0 : errDist >= 2.0) {
                this.player.x += errX * 0.25;
                this.player.y += errY * 0.25;
            }
            this._inputBuffer = out.buffer.length > 50 ? out.buffer.slice(-30) : out.buffer;
        } else {
            // SOMET-606: no own entry this frame -> no stale slow / debuff rows.
            resetSelfAura(this);
        }
        if (mine) {
            this.localMana = mine.mana;
            this.localMaxMana = mine.maxMana;
            this.localStamina = mine.stamina;
            this.localMaxStamina = mine.maxStamina;
            // The server omits the field when clear, so assign every frame (no stale lock).
            this._sprintLockedServer = !!msg.sprintLock;
            applyEquipment(this.inventory, mine.equipment || {});
            // Server wins: a click sets this.autoLoot optimistically (see
            // _handleInventoryClick), but every subsequent state frame
            // corrects it to whatever the server actually holds, so a lost
            // 'autoloot' send (e.g. socket closed silently) can't leave the
            // UI reading a value the server never agreed to.
            this.autoLoot = mine.autoLoot === true;
        }
        if (this.projectiles) this.projectiles.applySnapshot(msg.projectiles || []);
        // SOMET-528. Lingering melee waves. REPLACED every frame, not merged:
        // the server re-sends every live wave, so treating a shorter list as a
        // delta would leave an expired wave burning on the ground forever.
        // The field list lives in worldWaves.js so a test can hold it -- see
        // that module's header for the bug that taught us to do this.
        this.waves = wavesFromFrame(msg);
        // SOMET-608 (S6). Same "frame replaces the list every tick" rule
        // waves uses -- the server re-sends every still-active telegraph.
        this.telegraphs = telegraphsFromFrame(msg);
        this.hazards = hazardsFromFrame(msg);
        this.hazardsAt = performance.now();
        this.marks = marksFromFrame(msg);
        this.traps = trapsFromFrame(msg);
        // Detonations are present only on the tick they happened (the server
        // clears its stash after this broadcast), so they must be taken off
        // THIS frame — there is no snapshot to re-read them from later.
        if (msg.detonations && msg.detonations.length) {
            addBlasts(this.blasts, msg.detonations, performance.now());
        }
        // Attacks are present only on the tick they happened (the server
        // clears its stash after this broadcast), so they must be taken off
        // THIS frame — there is no snapshot to re-read them from later.
        if (msg.attacks && msg.attacks.length) {
            addEffects(this.vfx, msg.attacks, performance.now(), this.vfxDefs);
        }
        // MulticastCastSkill: other players' skill casts that are in view. The
        // caster is never in this list (the server omits their own), so nothing
        // is drawn twice.
        if (msg.casts && msg.casts.length) this._playRemoteCasts(msg.casts);
        // SOMET-656: the same single-shot attacks/impacts/sfx drive box-sheet
        // action playback (attack, cast, damage) for every actor.
        const animNow = performance.now();
        noteFrameEvents(this.entityAnim, msg, animNow, this.localUserId, (k) => this._isTrackedActor(k));
        // A creature's death is a `death` sfx tagged with its id (`a: 'c:<id>'`;
        // older servers send type + spot only); the creature leaving the next
        // snapshot is matched against it, exactly by id when tagged.
        if (this.corpses && this._animOn('death')) this.corpses.noteDeaths(msg.sfx, animNow, this._creatureAoi());
        if (this.entityAnim) this.entityAnim.sweep(animNow);
        // Slice C: impacts ride the same frame and are equally single-shot.
        // They go through addEffects too -- an impact IS an effect, just one
        // positioned on the target rather than the attacker -- so pruning,
        // easing and the particle cap all apply to them for free rather than
        // needing a parallel list that could drift.
        if (msg.impacts && msg.impacts.length) {
            addEffects(this.vfx, msg.impacts, performance.now(), this.vfxDefs);
            // Enforce the live-particle budget the moment the list grows,
            // which is exactly when a crowded fight would blow it.
            this.vfx = capParticles(this.vfx);
        }
        // Game audio slice 3. `sfx` rides the same frame and is equally
        // single-shot (the authority clears its stash after this broadcast),
        // omitted entirely on a quiet tick. AudioEngine never throws out of
        // this call -- a bad event is silence plus one warning, same
        // contract as every other clip lookup in that module.
        if (this.audio) {
            const sfx = msg.sfx || [];
            // SOMET-610 (S7): the live cross-reference sfxPriority needs to
            // tell a boss's skill_telegraph/_cast/_hit from an ordinary
            // creature's (those three event names are not boss-exclusive
            // the way spawn/phase/enrage are -- see sfxResolve.js's own
            // comment). Built only when there is something to resolve: a
            // quiet tick (the overwhelming majority) never pays for it,
            // unlike tickNearby's own `if (c.bossTier)` scan a few lines up,
            // which already runs on its own 250ms cadence regardless.
            let bossActorIds;
            if (sfx.length > 0) {
                bossActorIds = new Set();
                for (const c of this.creatures.creatures.values()) {
                    if (c.bossTier) bossActorIds.add(`c:${c.id}`);
                }
            }
            this.audio.playSfxEvents(sfx, {
                listener: {
                    x: this.player.x + (this.player.width || 0) / 2,
                    y: this.player.y + (this.player.height || 0) / 2,
                },
                ownActor: `p:${this.localUserId}`,
                bossActorIds,
            });
        }
    }

    // The HUD weapon name: whatever occupies main_hand, else the default
    // weapon (mirrors the server's DEFAULT_WEAPON_NAME fallback).
    _resolveWeaponName() {
        const equipped = this._resolveEquippedWeapon();
        if (equipped) return equipped.name;
        for (const t of this.inventory.types.values()) {
            if (t.name === DEFAULT_WEAPON_NAME) return t.name;
        }
        return DEFAULT_WEAPON_NAME;
    }

    // The weapon in hand AS THE PLAYER HAS IT: the catalog row, but with the damage the enchant
    // level really gives. Reading the bare catalog row made a +6 staff show the same skill damage
    // as a +0 one, because the level lives on the owned item, not on its type.
    _resolveEquippedWeapon() {
        const type = this._resolveEquippedWeaponType();
        const id = this.inventory && this.inventory.equipment ? this.inventory.equipment.main_hand : null;
        if (!type || id == null || typeof id === "object" || !Array.isArray(this.inventory.items)) return type;
        const item = this.inventory.items.find((i) => i.id === id);
        const level = enchantLevelOf(item);
        if (!(level > 0) || !this.enchantCfg) return type;
        return { ...type, damage: enchantedDamage(type.damage, level, this.enchantCfg), enchantLevel: level };
    }

    _resolveEquippedWeaponType() {
        if (!this.inventory || !this.inventory.equipment) return null;
        const mainHandId = this.inventory.equipment.main_hand;
        if (mainHandId == null) return null;
        if (typeof mainHandId === 'object' && mainHandId !== null) return mainHandId;
        if (Array.isArray(this.inventory.items) && this.inventory.types) {
            const equipped = typeOf(this.inventory, mainHandId);
            if (equipped) return equipped;
        }
        if (this.inventory.types) {
            const type = typeof this.inventory.types.get === 'function'
                ? this.inventory.types.get(mainHandId)
                : this.inventory.types[mainHandId];
            if (type) return type;
        }
        if (typeof mainHandId === 'string') {
            return { id: mainHandId, name: mainHandId };
        }
        return null;
    }

    render(){
        if(this.state === 'menu'){
            this.ctx.fillStyle = '#0f3460';
            this.ctx.fillRect(0,0,this.canvas.width,this.canvas.height);
        } else if (this.state === 'kicked') {
            // Freeze on the last frame's background and surface why input stopped
            // working; the authority socket is already gone (see onKicked).
            // _drawFrozenBackdrop restores the captured frame before veiling it,
            // so the veil is applied once rather than compounding per frame.
            this._drawFrozenBackdrop();
            this.ctx.save();
            this.ctx.fillStyle = '#ef4444';
            this.ctx.font = '24px sans-serif';
            this.ctx.textAlign = 'center';
            this.ctx.textBaseline = 'middle';
            this.ctx.fillText(t('Signed in elsewhere — this session was disconnected.'), this.canvas.width / 2, this.canvas.height / 2);
            this.ctx.restore();
        } else if (this.state === 'disconnected') {
            // Same freeze-and-explain treatment as 'kicked' above, for the
            // other way the authority socket dies: it just closed on us
            // (server restart/crash/network), rather than the server
            // deliberately kicking this session (see _onAuthorityClose).
            this._drawFrozenBackdrop();
            this.ctx.save();
            this.ctx.fillStyle = '#ef4444';
            this.ctx.font = '24px sans-serif';
            this.ctx.textAlign = 'center';
            this.ctx.textBaseline = 'middle';
            this.ctx.fillText(
                this._reconnecting ? t('Connection lost — reconnecting…') : t('Connection lost — reload to reconnect.'),
                this.canvas.width / 2, this.canvas.height / 2,
            );
            this.ctx.restore();
        } else if (this.chunked) {
            // Expire the toast here (once per frame) rather than on a timer,
            // consistent with how the rest of Game drives state off the loop.
            if (this.toast && performance.now() >= this.toast.expiresAt) this.toast = null;
            if (this.locationBanner && performance.now() >= this.locationBanner.expiresAt) this.locationBanner = null;
            // Safety nets for a lost server frame: a bar that outlives its cast by
            // 2s, or a start request never answered, is dropped.
            if (this.teleportCast && performance.now() > this.teleportCast.startedAt + this.teleportCast.durationMs + 2000) this.teleportCast = null;
            if (this.teleportPending && performance.now() - this.teleportPending > 3000) this.teleportPending = null;
            // Expire finished blasts once per frame, on the same clock the
            // ring animation reads.
            const nowMs = performance.now();
            if (this.skillVisuals && this.skillVisuals.length > 0) {
                this.skillVisuals = pruneSkillVisuals(this.skillVisuals, nowMs);
            }
            if (this.floatingTexts && this.floatingTexts.length > 0) {
                this.floatingTexts = this.floatingTexts.filter(ft => (nowMs - ft.createdAt) < (ft.duration * 1000));
            }
            if (this.activeBuffs && this.activeBuffs.size > 0) {
                for (const [id, b] of this.activeBuffs) {
                    if (nowMs >= b.expiresAt) this.activeBuffs.delete(id);
                }
            }
            this.blasts = pruneBlasts(this.blasts, nowMs);
            this.vfx = pruneEffects(this.vfx, nowMs);
            // Resolve hovered skill for the tooltip
            let hoveredSkill = null;
            if (this._cursorX != null && this._cursorY != null && !(this.skillDrag && this.skillDrag.armed)) {
                if (this.skillsOpen) {
                    const areas = (this.renderSystem && this.renderSystem._skillsHitAreas) || [];
                    const itemHit = areas.find((a) => a.kind === 'skills_item' && this._cursorX >= a.box.x && this._cursorX <= a.box.x + a.box.w && this._cursorY >= a.box.y && this._cursorY <= a.box.y + a.box.h);
                    if (itemHit) hoveredSkill = itemHit.skill;
                }
                if (!hoveredSkill) {
                    const slotAreas = (this.renderSystem && this.renderSystem._skillSlotHitAreas) || [];
                    const slotHit = slotAreas.find((a) => this._cursorX >= a.box.x && this._cursorX <= a.box.x + a.box.w && this._cursorY >= a.box.y && this._cursorY <= a.box.y + a.box.h);
                    if (slotHit && slotHit.skill) hoveredSkill = slotHit.skill;
                }
            }

            this.renderSystem.renderChunked({
                player: this.player,
                camera: this.camera,
                chunkedMap: this.chunkedMap,
                remotePlayers: this.remotePlayers,
                localUserId: this.localUserId,
                creatures: this.creatures.all(),
                corpses: this.corpses.live(nowMs),
                hideSelf: this._deathView !== null,
                projectiles: this.projectiles ? this.projectiles.all() : [],
                mana: this.localMana,
                maxMana: this.localMaxMana,
                // The mana ORB is hidden outright, not fed a null pool: an
                // empty blue orb reads as "out of mana", which is the opposite
                // of the truth for a class that never spends it.
                showMana: !this.usesLifeCost,
                stamina: this.localStamina,
                maxStamina: this.localMaxStamina,
                sprinting: !!this._sprintActive,
                weaponName: this._resolveWeaponName(),
                inventory: this.inventory,
                enchantCfg: this.enchantCfg,
                skillLevels: this.skillLevels,
                skillLevelingCfg: this.skillLevelingCfg,
                inventoryOpen: this._inventoryVisible(),
                selectedItemId: this.inventorySelectedItemId,
                // Skills & Hotbar
                skillsOpen: this.skillsOpen,
                skillsTab: this.skillsTab,
                skillsClassFilter: this.skillsClassFilter,
                skillsPage: this.skillsPage,
                selectedSkillId: this.selectedSkillId,
                skillDrag: this.skillDrag,
                skillHoverSlot: this.skillHoverSlot,
                hotbarSkills: this.hotbarSkills,
                keybinds: this.keybinds,
                inventoryGems: this.getInventoryGems(),
                activeForm: this.activeForm,
                activeBuffs: [...(this.activeBuffs ? Array.from(this.activeBuffs.values()) : []), ...this.auraDebuffRows],
                flashSlot: (nowMs < this.hotbarFlashUntil) ? this.hotbarFlashSlot : null,
                skillCooldowns: this.skillCooldowns,
                unlockedSkills: this.unlockedSkills || new Set(),
                playerClass: this.className || this.passiveStartClass || (this.player && this.player.className) || "Druid",
                hoveredSkill,
                cursorX: this._cursorX,
                cursorY: this._cursorY,
                inventoryView: {
                    tab: this.inventoryTab,
                    page: this.inventoryPage,
                    gold: this.gold,
                    // The host whose stone take-out waits for its confirming click.
                    unsocketArmedId: this._unsocketArmedId(),
                    // The server's odds, for the +N tooltip and the real-damage line.
                    enchantCfg: this.enchantCfg,
                    drag: this.inventoryDrag,
                    hoverX: this._cursorX ?? null,
                    hoverY: this._cursorY ?? null,
                    // SOMET-483. Built fresh, never cached -- see characterView.
                    character: this.characterView(),
                    playerImageKey: this.player && this.player.imageKey,
                    modPage: this.characterModPage,
                    // A chest/merchant window beside it shifts the inventory right.
                    paired: this._pairedKind() !== null,
                    originX: this._pairedKind() !== null ? INVENTORY_X : null,
                },
                groundItems: this.groundItems.all(),
                worldChests: this.worldChests,
                gold: this.gold,
                merchants: this.merchants,
                gemMerchants: this.gemMerchants,
                gemShopOpen: this.gemShopOpen,
                blacksmiths: this.blacksmiths,
                forgeOpen: this.forgeOpen,
                forgeState: this.forgeOpen ? this._forgeState() : null,
                gemShopColorFilter: this.gemShopColorFilter,
                gemShopClassFilter: this.gemShopClassFilter,
                gemShopPage: this.gemShopPage,
                gemShopSelectedGemId: this.gemShopSelectedGemId,
                gemQuestCtx: this._gemQuestCtx(),
                ownedGemIds: new Set(this.getInventoryGems().map((g) => g.id)),
                gemPlayerLevel: (this.progression && this.progression.level) || 1,
                equippedWeapon: this._resolveEquippedWeapon(),
                dpsMeter: this.dpsMeter || null,
                synergyFx: this.synergyFx || null,
                playerStats: this.characterView() || this.progression || null,
                skillMerchants: this.skillMerchants,
                questGivers: this.questGivers,
                questNodes: this.questNodes,
                landmarks: this.landmarks,
                doorways: this.doorways,
                shop: this.shop,
                shopOpen: this.shopOpen,
                shopView: this.shopView,
                banks: this.banks,
                bank: this.bank,
                bankOpen: this.bankOpen,
                pairedKind: this._pairedKind(),
                tradeInviteView: this.tradeInvite ? { invite: this.tradeInvite, nowMs: performance.now() } : null,
                tradeView: this._pairedKind() === 'trade' ? {
                    trade: this.trade,
                    goldField: this.tradeGoldField,
                    theirFlashUntilMs: this._tradeTheirFlashUntil,
                    nowMs: performance.now(),
                } : null,
                decoTypes: this.decoTypes,
                // SOMET-584 -- resolves a landmark/village-post/chest's bound
                // art name to a drawable def inside renderChunked.
                entityDefs: this.entityDefs,
                toast: this.toast,
                locationBanner: this.locationBanner,
                trackerWidth: this.uiPrefs.trackerWidth,
                teleportCast: this.teleportCast,
                blasts: this.blasts,
                // SOMET-528. Empty until a wave-granting node is allocated.
                waves: this.waves || [],
                telegraphs: this.telegraphs || [],
                hazards: this.hazards || [],
                hazardsAt: this.hazardsAt || 0,
                marks: this.marks || [],
                // The ground the world boss fights on, while it is alive in this world.
                bossArena: worldBossArenaHere(this.worldBossStatus || null, this.worldId),
                traps: this.traps || [],
                vfx: this.vfx, vfxDefs: this.vfxDefs,
                auraDefs: this.auraDefs,
                buffVisuals: this.buffVisuals,
                buffVisualSettings: this.buffVisualSettings,
                // Amber Stance overlay: approved sheets, when the current
                // frame's amber ms were received, and the fades in progress.
                statusVisuals: this.statusVisuals,
                amberFrameAt: this._amberFrameAt,
                amberFades: this._amberFades,
                skillsById: SKILLS_BY_ID,
                skillVisuals: this.skillVisuals,
                sprintWind: this.sprintWind ? this.sprintWind.particles : [],
                floatingTexts: this.floatingTexts,
                // The local player's own effects, for the HUD line. The rings
                // at their feet come from this.player.effects via drawCreature.
                effects: this.player.effects || null,
                progression: this.progression ? {
                    ...this.progression,
                    xpFloor: this.progressionExtras.xpFloor,
                    xpToNext: this.progressionExtras.xpToNext,
                } : null,
                // SOMET-476 — the passive-tree overlay. Every field here is
                // read straight off the single-writer progression row rather
                // than cached anywhere: a kill that levels the player up must
                // open new nodes on the very next frame.
                passiveTreeOpen: this.passiveTreeOpen,
                passiveIndex: this.passiveIndex,
                passiveView: this.passiveView,
                allocatedNodeIds: (this.progression && this.progression.allocatedNodeIds) || [],
                passivePoints: (this.progression && this.progression.passivePoints) || 0,
                startNodeId: this._passiveStartNodeId(),
                // Contract §6.4. `passiveRespecCost` is the SERVER's number; a
                // null keeps the button disabled rather than guessing one.
                passiveRespecCost: this.passiveRespecCost,
                passiveRespecBusy: this.passiveRespecBusy,
                passiveHoverX: this.passiveTreeOpen ? (this._cursorX ?? null) : null,
                passiveHoverY: this.passiveTreeOpen ? (this._cursorY ?? null) : null,
                passiveSearchText: this.passiveSearchText,
                passiveSearchFocused: this.passiveSearchFocused,
                // Quests & Storyline (SOMET / Open World)
                questLogOpen: this.questLogOpen,
                lootFilter: this.lootFilterState,
                lootShowAll: this._lootShowAllHeld(),
                lootFilterOpen: this.lootFilterOpen,
                lootFilterUi: this.lootUi,
                achievementsOpen: this.achievementsOpen,
                achievementsData: this.achievementsData,
                achievementsTab: this.achievementsTab,
                achievementsScroll: this.achievementsScroll || 0,
                buildGuideOpen: this.buildGuideOpen,
                buildGuideState: this.buildGuideOpen ? this._buildGuideState() : null,
                passiveBuild: this.passiveTreeOpen ? this._passiveBuildState() : null,
                quests: this.allQuests || [],
                activeQuestKey: this.activeQuestKey,
                legacyChoice: (this.progression && this.progression.legacyChoice) || this.legacyChoice || null,
                questScroll: this.questLogScrollY || 0,
                spireProgress: this.spireProgress || null,
                reputation: this.questReputation || [],
                characterClass: this.characterClass || null,
                pickChoices: this.questPickChoices || {},
                questTab: this.questTab || 'all',
                nearQuestGiver: this._nearQuestGiver(),
                questGivers: this.questGivers || [],
                playerPos: this.player ? {
                    x: this.player.x + (this.player.width || 64) / 2,
                    y: this.player.y + (this.player.height || 64) / 2,
                } : null,
                xpToNext: (this.progressionExtras && this.progressionExtras.xpToNext) ?? null,
                trackedQuestKey: this.trackedQuestKey || null,
                // SOMET-493. `enabled` false short-circuits the whole pass in
                // RenderSystem, so a player who never turns it on pays one
                // property read per frame.
                inspect: {
                    enabled: this.inspectEnabled === true,
                    camera: this.camera,
                    cursorX: this._cursorX ?? null,
                    cursorY: this._cursorY ?? null,
                    pinnedKey: nowMs < this._inspectPinnedUntil ? this._inspectPinnedKey : null,
                    entityDefs: this.entityDefs,
                    itemTypes: this.inventory ? this.inventory.types : null,
                    localPlayer: { mana: this.localMana, maxMana: this.localMaxMana },
                },
            });
        }
    }

    gameLoop(timestamp){
        if(this.lastTime === 0) this.lastTime = timestamp;
        const dt = Math.min((timestamp - this.lastTime) / 1000, 0.1);
        this.lastTime = timestamp;
        
        // Amber readiness is sampled BEFORE the draw, so ready goes out only
        // after a frame drawn once everything else held.
        const amberPrereqs = this._amberPrereqsMet();
        this.update(dt);
        this.render();
        if (amberPrereqs) this._amberFrameDrawn();
        
        this.animationFrameId = requestAnimationFrame((t) => this.gameLoop(t));
    }

    // The ONE way the inventory panel closes. Escape, the panel's [X] and the
    // 'i' toggle all land here so they cannot drift: an in-flight drag that
    // outlived its panel would otherwise resolve against a layout that is no
    // longer on screen.
    // Canvas-pixel position of a mouse event. mousedown/mouseup use this
    // rather than the last _cursorX/_cursorY, so a press is located by its own
    // event: a browser always sends a mousemove first, but depending on that
    // makes the press silently wrong whenever it does not.
    _canvasPoint(e) {
        if (this.canvas && typeof this.canvas.getBoundingClientRect === 'function' && e && e.clientX != null && e.clientY != null) {
            const rect = this.canvas.getBoundingClientRect();
            if (rect && rect.width > 0 && rect.height > 0) {
                return {
                    x: (e.clientX - rect.left) * (this.canvas.width / rect.width),
                    y: (e.clientY - rect.top) * (this.canvas.height / rect.height),
                };
            }
        }
        return {
            x: this._cursorX ?? 0,
            y: this._cursorY ?? 0,
        };
    }

    // Which window sits beside the inventory: the Account Chest, the merchant,
    // or none. `inventoryOpen` is NEVER set by a paired window (that would make
    // _otherPanelOpen refuse the refresh frames); the inventory is merely drawn.
    _pairedKind() {
        if (this.bankOpen && this.bank) return 'chest';
        if (this.shopOpen && this.shop) return 'merchant';
        if (this.tradeOpen && this.trade) return 'trade';
        return null;
    }

    _inventoryVisible() {
        return this.inventoryOpen === true || this._pairedKind() !== null;
    }

    // For the React HUD, which must keep clear of the paired layout.
    isPairedWindowOpen() {
        return this._pairedKind() !== null;
    }

    // What the React HUD actually asks (SOMET-674). The paired windows are not
    // the only ones that reach the canvas's right edge: the passive tree is
    // 1200 of the canvas's 1280 px wide, so its [X] and "Follow build" button
    // sit exactly where the minimap and the HUD stack are. The minimap is DOM
    // at a fixed CSS offset while the canvas scales with the window, so the
    // overlap is worst in a window and hides at large fullscreen sizes.
    isHudClearWindowOpen() {
        return this.isPairedWindowOpen() || this.passiveTreeOpen === true || this.lootFilterOpen === true;
    }

    // True when a window OTHER than `except` is open. Windows do not stack or
    // replace each other: while one is open the others refuse to open, so the
    // player closes it first (Esc, its hotkey, or its X).
    _otherPanelOpen(except = null) {
        return (except !== "inventory" && !!this.inventoryOpen)
            || (except !== "passiveTree" && !!this.passiveTreeOpen)
            || (except !== "questLog" && !!this.questLogOpen)
            || (except !== "achievements" && !!this.achievementsOpen)
            || (except !== "lootFilter" && !!this.lootFilterOpen)
            || (except !== "buildGuide" && !!this.buildGuideOpen)
            || (except !== "skills" && !!this.skillsOpen)
            || (except !== "gemShop" && !!this.gemShopOpen)
            || (except !== "forge" && !!this.forgeOpen)
            || (except !== "shop" && !!this.shopOpen)
            || (except !== "bank" && !!this.bankOpen)
            || (except !== "trade" && !!this.tradeOpen);
    }

    closeAllPanels(except = null) {
        if (except !== 'inventory') this.closeInventory();
        if (except !== 'passiveTree') this.closePassiveTree();
        if (except !== 'questLog') this.closeQuestLog();
        if (except !== 'achievements') this.closeAchievements();
        if (except !== 'lootFilter') this.closeLootFilter();
        if (except !== 'buildGuide') this.buildGuideOpen = false;
        if (except !== 'skills') this.skillsOpen = false;
        if (except !== 'gemShop') this.gemShopOpen = false;
        if (except !== 'forge') this.forgeOpen = false;
        if (except !== 'shop') this._closeShop();
        if (except !== 'bank') this._closeBank();
        // Closing a trade is cancelling it: the partner is told.
        if (except !== 'trade') this._abortTrade();
    }

    openInventory(tab = 'inventory') {
        if (this._otherPanelOpen('inventory')) return;
        this.closeAllPanels('inventory');
        // A selection made beside the chest or merchant, which close without
        // clearing it, must not bring up Drop selected here.
        if (!this.inventoryOpen) this.inventorySelectedItemId = null;
        this.inventoryOpen = true;
        this.inventoryTab = tab;
        if (tab === 'character') {
            this.inventoryPage = 0;
            this.characterModPage = 0;
            this._refreshProgressionBundle();
        }
    }

    closeInventory() {
        this.inventoryOpen = false;
        this.inventorySelectedItemId = null;
        this.inventoryDrag = null;
    }

    openPassiveTree() {
        if (this._otherPanelOpen('passiveTree')) return;
        this.closeAllPanels('passiveTree');
        this.passiveTreeOpen = true;
        // Recentred on every open: a player who panned into a far sector last
        // time should not reopen to an empty screen with no idea which way
        // home is.
        this.passiveView = { panX: GAME_WIDTH / 2, panY: GAME_HEIGHT / 2, zoom: DEFAULT_ZOOM };
        this._ensurePassiveTree();
        if (this.passiveStartClass == null) {
            fetchStartClass()
                .then((name) => { this.passiveStartClass = name; })
                .catch(() => { this.passiveStartClass = null; });
        }
        this._refreshRespecQuote();
    }

    // The ONE way it closes. Escape, the panel's [X] and the 'p' toggle all
    // land here so an in-flight PAN that outlived its panel cannot resolve
    // against a layout that is no longer on screen -- the same hazard
    // closeInventory's header describes for an in-flight drag.
    closePassiveTree() {
        this.passiveTreeOpen = false;
        this.passiveDrag = null;
        this.passiveSearchFocused = false;
    }

    // Contract §6.4's affordability inputs, refetched rather than cached with
    // the graph: the cost is respec_base_gold x LEVEL and the player levels up
    // mid-session. Failure leaves the cost null, which respecDisabled reads as
    // "disabled", never as "free".
    _refreshRespecQuote() {
        return fetchRespecQuote()
            .then((q) => {
                this.passiveRespecCost = q.respecCost;
                this.passiveGold = q.gold;
            })
            .catch(() => { this.passiveRespecCost = null; });
    }

    async loadQuests({ silent = false } = {}) {
        try {
            const [quests, charQuests] = await Promise.all([
                (this.allQuests && this.allQuests.length > 0) ? Promise.resolve(this.allQuests) : fetchAllQuests(),
                this.characterId ? fetchCharacterQuests(this.characterId) : Promise.resolve({ quests: [], legacyChoice: null, reputation: [], characterClass: null }),
            ]);

            const charQuestsList = Array.isArray(charQuests)
                ? charQuests
                : (charQuests && Array.isArray(charQuests.quests) ? charQuests.quests : []);

            const legacyChoice = (charQuests && !Array.isArray(charQuests) && charQuests.legacyChoice)
                ? charQuests.legacyChoice
                : null;
            if (legacyChoice) {
                this.legacyChoice = legacyChoice;
                if (this.progression) this.progression.legacyChoice = legacyChoice;
            }
            // Spire progress for the quest log footer (highest floor, next boss).
            this.spireProgress = (charQuests && !Array.isArray(charQuests) && charQuests.spire) || this.spireProgress || null;
            this.questReputation = (charQuests && !Array.isArray(charQuests) && Array.isArray(charQuests.reputation)) ? charQuests.reputation : (this.questReputation || []);
            this.characterClass = (charQuests && !Array.isArray(charQuests) && charQuests.characterClass) || this.characterClass || null;
            const fetchedAt = Date.now();

            const statusMap = new Map();
            for (const cq of charQuestsList) {
                const idKey = cq.id || cq.quest_id || cq.questId || cq.key;
                if (idKey != null) statusMap.set(idKey, cq);
                if (cq.key) statusMap.set(cq.key, cq);
            }

            const rawQuests = Array.isArray(quests)
                ? quests
                : (quests && Array.isArray(quests.quests) ? quests.quests : []);

            this.allQuests = rawQuests.map((q) => {
                const cq = statusMap.get(q.id) || statusMap.get(q.key);
                // progress_count / target_count come from the character's rows;
                // the shared catalog has neither, so dropping them left every
                // quest at 0/N and the Complete button never appeared.
                return {
                    ...q,
                    status: (cq && cq.status) ? cq.status : (q.status || 'available'),
                    progress_count: cq && cq.progress_count != null ? cq.progress_count : (q.progress_count || 0),
                    target_count: (cq && cq.target_count) || q.target_count || 1,
                    objective: (cq && cq.objective) || q.objective,
                    progress: cq ? cq.progress : (q.progress || {}),
                    // Per-character quest state added by the expansion (class/standing gates, timers, daily board, pick choices).
                    ...(cq ? {
                        required_class: cq.required_class ?? q.required_class ?? null,
                        required_reputation: cq.required_reputation ?? q.required_reputation ?? 0,
                        reputation_reward: cq.reputation_reward ?? q.reputation_reward ?? 0,
                        time_limit_sec: cq.time_limit_sec ?? q.time_limit_sec ?? null,
                        time_left_sec: cq.time_left_sec ?? null,
                        locked_reason: cq.locked_reason ?? null,
                        pool_group: cq.pool_group ?? q.pool_group ?? null,
                        choices: cq.choices ?? q.choices ?? null,
                        repeat_kind: cq.repeat_kind ?? q.repeat_kind ?? 'none',
                        objective_type: cq.objective_type ?? q.objective_type,
                    } : {}),
                    _fetchedAt: fetchedAt,
                };
            });

            if (!this.activeQuestKey && this.allQuests.length > 0) {
                const activeQ = this.allQuests.find((q) => q.status === 'active') || this.allQuests[0];
                this.activeQuestKey = activeQ.key;
            }
            this._refreshQuestMarkers();
            this._refreshQuestRoute();
        } catch (err) {
            if (!silent) this.showToast(t('Quest Log: {msg}', { msg: t(err.message) }));
        }
    }

    // "?" over a quest giver when one of ITS village's quests can be turned in, else
    // "!" when one is open to take at the current level.
    _refreshQuestMarkers() {
        const all = this.allQuests || [];
        const level = (this.progression && this.progression.level) || 1;
        const markerFor = (quests) => questMarkerFor(quests, level);
        for (const qg of (this.questGivers || [])) {
            // A giver speaks for the quests of its own village; when none are
            // authored for it (a village the quest catalogue does not name) it
            // falls back to the whole list rather than going silent.
            const mine = qg.villageKey ? all.filter((q) => q.village_key === qg.villageKey) : [];
            qg.marker = markerFor(mine.length ? mine : all);
        }
    }

    // Ask the server how far the tracked quest's destination is (summed over
    // every map on the way). Re-asked only when something that changes the answer
    // changes (quest, its state, the world), never per frame; the HUD keeps the
    // live total itself from the player's position.
    _refreshQuestRoute(force = false) {
        const quests = this.allQuests || [];
        const q = quests.find((x) => x.key === this.trackedQuestKey)
            || quests.find((x) => x.status === 'active');
        const setRoute = (route) => {
            this.questRoute = route;
            if (this.renderSystem) this.renderSystem.questRoute = route;
        };
        if (!q || !this.characterId || !this.worldId || !this.player) {
            this._questRouteSig = null;
            setRoute(null);
            return;
        }
        const met = (q.progress_count || 0) >= (q.target_count || 1);
        const sig = `${q.key}|${q.status}|${met}|${this.worldId}`;
        if (!force && sig === this._questRouteSig) return;
        this._questRouteSig = sig;
        const cx = (this.player.x || 0) + (this.player.width || 0) / 2;
        const cy = (this.player.y || 0) + (this.player.height || 0) / 2;
        fetchQuestRoute(this.characterId, q.key, this.worldId, cx, cy).then((route) => {
            if (this._questRouteSig !== sig) return; // superseded while in flight
            setRoute(route && route.ok !== false ? { ...route, questKey: q.key } : null);
        });
    }

    // The server accepted a use of a quest node: dim it so the player can see
    // it is spent (the progress toast arrives as a separate questProgress).
    _applyQuestNode(msg) {
        const node = (this.questNodes || []).find((n) => n.key === (msg && msg.key));
        if (node) node.done = true;
    }

    // The server counted a kill toward one or more active quests. Patch the
    // cached list in place (so an open log moves live) and tell the player
    // when an objective is met, which is the moment they can turn it in.
    _applyQuestProgress(msg) {
        const updates = (msg && Array.isArray(msg.updates)) ? msg.updates : [];
        for (const u of updates) {
            const q = (this.allQuests || []).find((x) => x.key === u.key);
            if (q) q.progress_count = u.progress;
            this._refreshQuestMarkers();
            // Hunting grounds drift as creatures die: re-ask every 5 kills, and when done.
            this._refreshQuestRoute(u.progress % 5 === 0 || u.progress >= u.target);
            if (u.progress >= u.target) {
                this.showToast(t('✔ Objective complete: {title} — turn it in (J)', { title: t(u.title) }), 4000);
            } else if (u.progress === 1 || u.progress % 5 === 0) {
                this.showToast(`${t(u.title)}: ${u.progress}/${u.target}`, 1800);
            }
        }
    }

    openQuestLog() {
        if (this._otherPanelOpen('questLog')) return;
        this.closeAllPanels('questLog');
        this.questLogOpen = true;
        // A daily's XP is shown from the current level's cost.
        if (this._refreshProgressionBundle) this._refreshProgressionBundle();
        return this.loadQuests();
    }

    closeQuestLog() {
        this.questLogOpen = false;
    }

    // ---- Build Guide ---------------------------------------------------------
    // The game's suggested build for this character's class (null if the class has
    // none). Pure data: core/buildGuides.data.js.
    getBuildGuide() { return lookupBuildGuide(this.className, undefined, this.buildVariantId); }

    // Every build of this character's class (the main one first), for the switcher in the window.
    getBuildGuideList() { return getBuildGuides(this.className); }

    // Show another build of the class. The choice is saved per character; the window starts at the top of it.
    // "Follow this build" stays as it was and simply follows the build now shown: the Passive Tree marks ITS
    // route (the plan is cached per guide, so nothing else needs resetting).
    selectBuildVariant(id) {
        const list = this.getBuildGuideList();
        const hit = list.find((b) => b.id === id);
        if (!hit || hit.id === (this.getBuildGuideEntryId())) return;
        this.buildVariantId = hit.id;
        saveBuildVariant(this.characterId, hit.id);
        this.buildGuideScroll = 0;
        this.buildGuideTab = 'overview';
        this._showToast(this.buildFollowing
            ? t('Following build: {name}. Open the Passive Tree (P) to see the next steps.', { name: t(hit.guide.name) })
            : t('Build selected: {name}.', { name: t(hit.guide.name) }));
    }

    // The id of the build currently shown (an unknown saved id shows the main one).
    getBuildGuideEntryId() {
        const list = this.getBuildGuideList();
        const hit = list.find((b) => b.id === this.buildVariantId);
        return (hit || list[0] || { id: MAIN_BUILD_ID }).id;
    }

    // The passive tree is fetched lazily by the tree window; the guide needs it to
    // match the route against real nodes, so either window can start the fetch.
    _ensurePassiveTree() {
        if (this.passiveTree || this._passiveTreeLoading) return;
        this._passiveTreeLoading = true;
        fetchPassiveTree()
            .then((tree) => {
                this.passiveTree = tree;
                this.passiveIndex = buildTreeIndex(tree);
            })
            .catch((err) => this._showToast(t(err.message)))
            .finally(() => { this._passiveTreeLoading = false; });
    }

    // Where the player is on the guide's route, or null (no guide, tree not loaded).
    // The key -> id resolution is cached per tree; the progress pass is a few
    // hundred set lookups, cheap enough to redo per frame while a window shows it.
    _buildProgress() {
        const guide = this.getBuildGuide();
        if (!guide || !this.passiveIndex) return null;
        const c = this._buildPlanCache;
        let plan;
        if (c && c.index === this.passiveIndex && c.guide === guide) plan = c.plan;
        else {
            plan = resolvePlan(guide, this.passiveIndex);
            this._buildPlanCache = { index: this.passiveIndex, guide, plan };
        }
        const allocated = (this.progression && this.progression.allocatedNodeIds) || [];
        return buildProgress(plan, this.passiveIndex, allocated, this._passiveStartNodeId());
    }

    // What the Passive Tree window needs to mark the route (see layoutPassiveTree).
    _passiveBuildState() {
        const guide = this.getBuildGuide();
        if (!guide) return null;
        return {
            guide, following: this.buildFollowing,
            progress: this.buildFollowing ? this._buildProgress() : null,
        };
    }

    // What the Build Guide window needs to draw.
    _buildGuideState() {
        const guide = this.getBuildGuide();
        const allocated = (this.progression && this.progression.allocatedNodeIds) || [];
        return {
            guide, tab: this.buildGuideTab, scroll: this.buildGuideScroll || 0,
            following: this.buildFollowing,
            variants: this._buildVariantTabs(),
            treeLoaded: Boolean(this.passiveIndex),
            progress: guide ? this._buildProgress() : null,
            hotbar: guide ? hotbarStatus(guide, this.unlockedSkills) : [],
            allocatedCount: allocated.length,
        };
    }

    // The switcher row: one entry per build of the class. Empty when the class has only one.
    _buildVariantTabs() {
        const list = this.getBuildGuideList();
        if (list.length < 2) return [];
        const current = this.getBuildGuideEntryId();
        return list.map((b) => ({ id: b.id, name: b.guide.name, selected: b.id === current }));
    }

    openBuildGuide() {
        // Opening from the Passive Tree is fine (its card advertises the hotkey) and
        // simply swaps windows; a shop-like window blocks it as it blocks the others.
        if (this.shopOpen || this.bankOpen || this.gemShopOpen || this.forgeOpen || this.tradeOpen) return;
        this.closeAllPanels('buildGuide');
        this.buildGuideOpen = true;
        this.buildGuideScroll = 0;
        this._ensurePassiveTree();
    }

    closeBuildGuide() {
        this.buildGuideOpen = false;
    }

    // The "follow this build" switch. Persisted per character; turning it on makes
    // the Passive Tree mark the next steps of the route.
    toggleBuildFollowing(force) {
        const guide = this.getBuildGuide();
        if (!guide) { this._showToast(t('No suggested build for this class yet.')); return; }
        this.buildFollowing = typeof force === 'boolean' ? force : !this.buildFollowing;
        saveFollowing(this.characterId, this.buildFollowing);
        if (this.buildFollowing) this._ensurePassiveTree();
        this._showToast(this.buildFollowing
            ? t('Following build: {name}. Open the Passive Tree (P) to see the next steps.', { name: t(guide.name) })
            : t('Build tracking off.'));
    }

    // A ground-item snapshot; items never seen before may sound (the loot filter decides).
    _onGroundItems(items) {
        this.groundItems.applySnapshot(items);
        const types = this.inventory && this.inventory.types;
        const sound = this.dropSounds.take(this.groundItems.all(), this.lootFilterState,
            (id) => (types ? types.get(id) || null : null), performance.now());
        if (sound) this.previewDropSound(sound);
    }

    // Synthesised on the SFX bus, so the SFX / master volume and mute apply.
    previewDropSound(sound) {
        if (sound && this.audio) this.audio.playCue(dropCueName(sound));
    }

    // Apply a loot filter config from the server (joined frame, or the echo of a save). Bumping
    // `version` makes every ground item re-evaluate on its next draw.
    _setLootFilter(config, affixes) {
        const st = this.lootFilterState;
        // The server's echo of a save is the config as of THAT save. If the player has edited since,
        // applying it would undo those edits mid-click, so a stale echo is dropped; the next send
        // brings its own echo.
        const stale = this._lfEditSeq !== this._lfSentSeq;
        // The last config the server accepted: what a refused save falls back to.
        if (config && Array.isArray(config.presets) && config.presets.length) st.saved = config;
        if (!stale && config && typeof config === 'object' && Array.isArray(config.presets) && config.presets.length) {
            st.config = config;
            st.version += 1;
            if (this.lootUi) lootFilterEnsure(this);
        }
        if (Array.isArray(affixes)) st.affixes = affixes;
    }

    // The editor's save: applied locally at once (the world redraws as you click) and sent; the
    // server's echo replaces it with the normalised copy, a refusal toasts the reason.
    saveLootFilter(config) {
        const st = this.lootFilterState;
        st.config = config;
        st.version += 1;
        this._lfEditSeq += 1;
        // A burst of clicks (font size, level steppers) becomes ONE send shortly after the last.
        if (this._lfTimer) clearTimeout(this._lfTimer);
        this._lfTimer = setTimeout(() => this._flushLootFilter(), 400);
    }

    _flushLootFilter() {
        if (this._lfTimer) { clearTimeout(this._lfTimer); this._lfTimer = null; }
        if (this._lfEditSeq === this._lfSentSeq) return;
        if (this.authorityClient && typeof this.authorityClient.sendLootFilter === 'function') {
            // A dead socket drops the frame: the edit stays pending and goes out
            // after the next join.
            if (this.authorityClient.sendLootFilter(this.lootFilterState.config) !== false) {
                this._lfSentSeq = this._lfEditSeq;
            }
        }
    }

    _onLootFilterRejected(msg) {
        const message = (msg && msg.message) || 'Could not save the filter';
        this._showToast(t(message));
        // A newer edit is still waiting to be sent: it gets its own answer.
        if (this._lfEditSeq !== this._lfSentSeq) return;
        // The server's own failure, not a bad config: keep the edit and resend later.
        if (message === 'Could not save the filter') {
            this._lfSentSeq = this._lfEditSeq - 1;
            return;
        }
        // This config can never be saved: go back to the last one the server took.
        const st = this.lootFilterState;
        if (!st.saved) return;
        st.config = st.saved;
        st.version += 1;
        if (this.lootUi) lootFilterEnsure(this);
    }

    // True while a text field drawn on the canvas owns the keyboard (Minimap reads it).
    isTextEntryFocused() {
        return !!((this.lootFilterOpen && this.lootUi && this.lootUi.focus)
            || (this.passiveTreeOpen && this.passiveSearchFocused)
            || (this.tradeOpen && this.tradeGoldField && this.tradeGoldField.focused));
    }

    // Close enough to a quest giver for the server to let a quest be taken or handed in?
    _nearQuestGiver() {
        if (!this.player) return false;
        return nearQuestGiver(this.questGivers,
            this.player.x + (this.player.width || 64) / 2,
            this.player.y + (this.player.height || 64) / 2);
    }

    openLootFilter() {
        if (this._otherPanelOpen('lootFilter')) return;
        this.closeAllPanels('lootFilter');
        this.lootUi = newLootUi();
        lootFilterEnsure(this);
        this.lootFilterOpen = true;
    }

    closeLootFilter() {
        if (!this.lootFilterOpen) return;
        this.lootFilterOpen = false;
        if (this.lootUi) { this.lootUi.focus = null; this.lootUi.picker = null; }
        this._flushLootFilter();
    }

    // Is the "show all loot" key held right now? It is a HOLD (like Shift for sprint): the keys map
    // is cleared on blur, so a tab-away cannot leave it stuck on.
    _lootShowAllHeld() {
        const binds = this.keybinds || DEFAULT_KEYBINDS;
        const bound = String((binds.showLoot !== undefined ? binds.showLoot : DEFAULT_KEYBINDS.showLoot) || '').toLowerCase().trim();
        // Settings store "space"; keydown records the key itself, ' '.
        const raw = String(binds.showLoot || '').toLowerCase();
        if (raw === ' ' || bound === 'space' || bound === 'spacebar') return !!this.keys[' '];
        return bound !== '' && !!this.keys[bound];
    }

    openAchievements() {
        if (this._otherPanelOpen('achievements')) return;
        this.closeAllPanels('achievements');
        this.achievementsOpen = true;
        this.achievementsScroll = 0;
        return this.loadAchievements();
    }

    closeAchievements() {
        this.achievementsOpen = false;
    }

    // Fetch the journal; an unlock push marks it stale so the next open refetches.
    loadAchievements() {
        if (!this.characterId) return Promise.resolve();
        if (this.achievementsData && !this.achievementsStale) return Promise.resolve();
        this.achievementsStale = false;
        return fetchAchievements(this.characterId).then((data) => {
            this.achievementsData = data;
        }).catch((err) => {
            this.achievementsStale = true;
            this.showToast(`❌ ${t(err.message)}`);
        });
    }

    // WebSocket 'achievement' push: toast it and refetch on the next open
    // (or right now when the journal is showing).
    _applyAchievement(msg) {
        if (!msg) return;
        const title = msg.title ? t(' — title: {title}', { title: t(msg.title) }) : '';
        this.showToast(t('🏆 Achievement: {name}', { name: t(msg.name || msg.key) }) + title, 4500);
        this.achievementsStale = true;
        if (this.achievementsOpen) this.loadAchievements();
    }

    openSkills() {
        if (this._otherPanelOpen('skills')) return;
        this.closeAllPanels('skills');
        this.skillsOpen = true;
        if (!this.className && !this.passiveStartClass) {
            fetchStartClass().then((name) => { if (name) { this.className = name; this.passiveStartClass = name; } }).catch(() => {});
        }
    }

    // Completed quests + titles for the gem story gates. null until the quest
    // list has loaded, so a slow fetch never locks every gated gem by mistake.
    _gemQuestCtx() {
        const quests = this.allQuests;
        if (!Array.isArray(quests) || quests.length === 0) return null;
        const completedQuests = new Set();
        const questTitles = {};
        for (const q of quests) {
            questTitles[q.key] = q.title;
            if (q.status === 'completed') completedQuests.add(q.key);
        }
        return { completedQuests, questTitles };
    }

    openGemShop() {
        if (this._otherPanelOpen('gemShop')) return;
        this.closeAllPanels('gemShop');
        this._showGemShop();
    }

    // Opens the gem shop on the CURRENT character's class: a mage sees mage gems, not every class's.
    // Done on every open (not just the first), so the shop always starts on whoever is playing now --
    // the player can still pick another class tab, or "All", and that lasts until the shop is closed.
    _showGemShop() {
        const own = this.className || (this.player && this.player.className) || null;
        const known = ['Warrior', 'Archer', 'Mage', 'Monk', 'Cultist', 'Druid'];
        this.gemShopClassFilter = known.includes(own) ? own : 'all';
        this.gemShopColorFilter = 'all';
        this.gemShopPage = 0;
        this.gemShopOpen = true;
    }

    openShop(msg = null) {
        if (this._otherPanelOpen('shop')) return;
        // Only on a real open. A refresh frame arrives after every buy or sell,
        // and closeAllPanels would end the drag or selection in progress.
        if (!this.shopOpen) {
            this.closeAllPanels('shop');
            this.shopView = { tab: 'catalog', page: 0 };
            this._showInventoryItems();
        }
        if (msg) {
            this.shop = {
                villageId: msg.villageId, catalog: msg.catalog || [], buyback: msg.buyback || [],
                lockedCatalog: msg.lockedCatalog || [], reputation: msg.reputation || null,
                sellQuotes: msg.sellQuotes || {},
            };
        }
        this.shopOpen = true;
    }

    openBank(msg = null) {
        if (this._otherPanelOpen('bank')) return;
        // Only on a real open, for the same reason as openShop.
        if (!this.bankOpen) {
            this.closeAllPanels('bank');
            this._showInventoryItems();
        }
        if (msg) {
            this.bank = {
                villageId: msg.villageId,
                items: Array.isArray(msg.items) ? msg.items : [],
                capacity: Number(msg.capacity) || 0,
            };
        }
        this.bankOpen = true;
    }

    // A real open shows the items, whatever tab the inventory was last left on:
    // the whole point of the window beside it is moving them.
    _showInventoryItems() {
        this.inventoryTab = 'inventory';
        this.inventoryPage = 0;
    }

    // The player asks for a window. It opens when the answer arrives, not here.
    _requestShop() {
        if (!this.authorityClient || this.tradeOpen) return;
        this._shopRequestedAt = performance.now();
        this.authorityClient.sendInteract();
    }

    _requestBank() {
        if (!this.authorityClient || this.tradeOpen) return;
        this._bankRequestedAt = performance.now();
        this.authorityClient.sendOpenBank();
    }

    _openRequestLive(requestedAt) {
        return requestedAt !== null && requestedAt !== undefined
            && performance.now() - requestedAt <= OPEN_REQUEST_TTL_MS;
    }

    // A `shop` or `bank` frame refreshes an open window, and opens a closed one
    // only if it answers a request. Every move also produces such a frame, so one
    // can land after the player has closed the window; it must stay closed. One
    // answer spends the request, whether or not openShop then refuses it because
    // another window is open.
    _onShopFrame(msg) {
        const requested = this._openRequestLive(this._shopRequestedAt);
        this._shopRequestedAt = null;
        if (this.shopOpen || requested) this.openShop(msg);
    }

    _onBankFrame(msg) {
        const requested = this._openRequestLive(this._bankRequestedAt);
        this._bankRequestedAt = null;
        if (this.bankOpen || requested) this.openBank(msg);
    }

    // Re-reads the stock a trade just changed. Not a request: it answers an open
    // window, and a window closed meanwhile ignores the frame.
    _refreshShop() {
        if (this.shopOpen && this.authorityClient) this.authorityClient.sendInteract();
    }

    _closeShop() {
        this.shopOpen = false;
        this._shopRequestedAt = null;
    }

    _closeBank() {
        this.bankOpen = false;
        this._bankRequestedAt = null;
    }

    // A press inside the open tree. Either it lands on a chrome control (the
    // [X], the respec button) and is consumed here, or it ARMS a pan -- and
    // whether that was a pan or a click on a node is decided on mouseup by
    // `moved`, exactly as the inventory drag decides between a drag and a click.
    _handlePassivePress(x, y, isRightClick = false, shiftKey = false) {
        const layout = this.renderSystem && this.renderSystem._passiveLayout;
        if (layout) {
            if (isRightClick) {
                const node = hitNodeAt(layout, x, y);
                if (node && node.state === 'allocated' && node.kind !== 'start') {
                    unallocatePassive(node.id).catch((err) => this._showToast(t(err.message)));
                }
                return;
            }

            const hit = layout.hitAreas.find(
                (a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h,
            );
            if (hit && hit.kind === 'passiveclose') { this.closePassiveTree(); return; }
            if (hit && hit.kind === 'passivebuild') { this.toggleBuildFollowing(); return; }
            if (hit && hit.kind === 'passivesearch') { this.passiveSearchFocused = true; return; }
            if (hit && hit.kind === 'passivesearchclear') { this.passiveSearchText = ""; return; }
            if (hit && hit.kind === 'passiverespec') {
                this.passiveRespecBusy = true;
                respecPassives()
                    .then(({ gold }) => {
                        if (Number.isFinite(gold)) this.gold = gold;
                        return this._refreshRespecQuote();
                    })
                    .catch((err) => this._showToast(t(err.message)))
                    .finally(() => { this.passiveRespecBusy = false; });
                return;
            }
        }
        if (this.passiveSearchFocused) this.passiveSearchFocused = false;
        // shiftKey rides on the drag record: the click is only resolved on mouseup,
        // and a press that ignored it left the panel's advertised Shift+click
        // auto-path with no way to ever reach _handlePassiveClick(..., true).
        this.passiveDrag = { startX: x, startY: y, lastX: x, lastY: y, moved: false, shiftKey: Boolean(shiftKey) };
    }

    _handlePassiveClick(x, y, shiftKey = false) {
        const layout = this.renderSystem && this.renderSystem._passiveLayout;
        if (!layout) return;
        const node = hitNodeAt(layout, x, y);

        if (shiftKey && node && layout.hover && layout.hover.id === node.id && layout.hover.path && layout.hover.path.length > 0) {
            allocatePassive(layout.hover.path[0]).catch((err) => this._showToast(t(err.message)));
            return;
        }

        if (!node || node.state !== 'allocatable') return;
        allocatePassive(node.id).catch((err) => this._showToast(t(err.message)));
    }

    // The client's copy of the server's class -> start-node lookup, used ONLY
    // to decide which nodes to DRAW as reachable. passiveTreeStore's
    // startNodeIdFor resolves it again on every allocate and is the only thing
    // that authorizes one. A class with no start node returns null and nothing
    // is drawn allocatable, rather than defaulting into another class's sector.
    _passiveStartNodeId() {
        if (!this.passiveTree || !this.passiveStartClass) return null;
        const start = this.passiveTree.nodes.find((n) => n.start_class === this.passiveStartClass);
        return start ? start.id : null;
    }

    // Hit-test the slot/item rects RenderSystem recorded while drawing the
    // open panel (canvas-px space, same as _cursorX/_cursorY). Clicking an
    // item selects it (click again to deselect); clicking a slot equips the
    // selected item there (if legal client-side) or unequips an occupied
    // slot when nothing is selected. Legality is re-checked server-side.
    _handleInventoryClick(cx, cy) {
        const hitAreas = (this.renderSystem && this.renderSystem._invHitAreas) || [];
        const hit = hitAreas.find((a) => cx >= a.x && cx <= a.x + a.w && cy >= a.y && cy <= a.y + a.h);
        if (!hit) return;

        if (hit.kind === 'item') {
            // A second click on the same item within a moment is a double-click: it uses a loot map
            // or sockets a stone into the weapon in hand (taking a stone OUT is never a
            // double-click: that one has a confirming step of its own).
            const now = performance.now();
            const again = this._lastItemClick && this._lastItemClick.id === hit.id
                && now - this._lastItemClick.at <= DOUBLE_CLICK_MS;
            this._lastItemClick = { id: hit.id, at: now };
            if (again) {
                const a = itemActionFor(this.inventory, hit.id);
                if (a && (a.act === 'use' || a.act === 'socket')) {
                    this._lastItemClick = null;
                    this.inventorySelectedItemId = hit.id;
                    this._runItemAction(a.act, a.itemId);
                    return;
                }
            }
            this.inventorySelectedItemId = (this.inventorySelectedItemId === hit.id) ? null : hit.id;
            return;
        }

        if (hit.kind === 'itemaction') { this._runItemAction(hit.act, hit.id); return; }

        // A trade freezes equipping and dropping: the server would only refuse.
        if (this.tradeOpen && (hit.kind === 'slot' || hit.kind === 'drop')) return;

        if (hit.kind === 'slot') {
            const slot = hit.id;
            if (this.inventorySelectedItemId != null) {
                if (canEquipClient(this.inventory, this.inventorySelectedItemId, slot)) {
                    this.authorityClient.sendEquip(this.inventorySelectedItemId, slot);
                }
                this.inventorySelectedItemId = null;
            } else if (this.inventory.equipment[slot]) {
                this.authorityClient.sendUnequip(slot);
            }
            return;
        }

        if (hit.kind === 'invclose') { this._closePairedWindows(); return; }
        if (hit.kind === 'invtab') {
            // Page resets with the tab: page 3 of All is very likely past the
            // end of Stones, and the layout would clamp it to 0 anyway — doing
            // it here keeps the state and the render agreeing. The Character
            // tab's own modifier page resets for the same reason.
            this.inventoryTab = hit.id;
            this.inventoryPage = 0;
            this.characterModPage = 0;
            if (hit.id === 'character') this._refreshProgressionBundle();
            return;
        }
        if (hit.kind === 'invpage') { this.inventoryPage = hit.id; return; }
        if (hit.kind === 'charmodpage') { this.characterModPage = hit.id; return; }

        if (hit.kind === 'drop') {
            if (this.authorityClient) this.authorityClient.sendDrop(hit.id);
            return;
        }

    }

    // ---- using items and magic stones ----------------------------------------------
    // The rules for what is offered live in systems/itemActions.js; the server re-checks all of it.

    // The host whose "take the stone out" has been clicked once and waits for the second click.
    _unsocketArmedId() {
        const a = this._unsocketArmed;
        return a && performance.now() <= a.until ? a.hostId : null;
    }

    _runItemAction(act, itemId) {
        const client = this.authorityClient;
        if (!client || itemId == null) return;
        // A trade freezes everything that changes items; the server would only refuse.
        if (this.tradeOpen) return;
        const item = this.inventory.items.find((i) => i.id === itemId);
        if (!item) return;
        if (act === 'use') {
            client.sendUse(itemId);
        } else if (act === 'socket') {
            const host = defaultHostFor(this.inventory, item);
            if (!host) {
                // Say WHY: no weapon in hand, or none that takes this stone, or already full.
                const wielded = ['main_hand', 'off_hand'].map((s) => this.inventory.equipment[s])
                    .map((id) => this.inventory.items.find((i) => i.id === id)).find(Boolean);
                const why = wielded ? canSocket(this.inventory, item, wielded).reason : 'Equip a weapon first, or drag the stone onto one';
                if (this.showToast) this.showToast(t(why));
                return;
            }
            client.sendSocket(itemId, host.id);
        } else if (act === 'unsocket') {
            // itemId is the stone or the item holding it (stoneIdForUnsocket tells them apart); the
            // server wants the stone. Taking a stone out can destroy it, so
            // the first click only arms: the second, within a few seconds, sends.
            if (this._unsocketArmedId() !== itemId) {
                this._unsocketArmed = { hostId: itemId, until: performance.now() + CONFIRM_WINDOW_MS };
                if (this.showToast) this.showToast(t('Taking a stone out can destroy it (10%). Click again to confirm.'));
                return;
            }
            this._unsocketArmed = null;
            const stoneId = stoneIdForUnsocket(this.inventory, item);
            if (stoneId != null) client.sendUnsocket(stoneId);
        }
    }

    // `used`: the server consumed the item (a loot map) and put a guarded chest somewhere in this
    // world; the reply says where, and the toast says which way to walk.
    _onItemUsed(msg) {
        if (msg && msg.itemId != null) {
            removeItem(this.inventory, msg.itemId);
            if (this.inventorySelectedItemId === msg.itemId) this.inventorySelectedItemId = null;
        }
        const here = this.player ? { x: this.player.x, y: this.player.y } : null;
        if (here && Number.isFinite(msg && msg.x) && Number.isFinite(msg && msg.y)) {
            const w = describeWhere(here, { x: msg.x, y: msg.y });
            if (w.tiles > 0 && this.showToast) {
                this.showToast(t('A guarded chest appeared: {tiles} tiles to the {dir}', { tiles: w.tiles, dir: t(w.direction) }));
                return;
            }
        }
        if (this.showToast) this.showToast(t('A guarded chest appeared nearby'));
    }

    _onSocketed(msg) {
        const stone = this.inventory.items.find((i) => i.id === msg.stoneId);
        const host = this.inventory.items.find((i) => i.id === msg.hostId);
        if (host && stone) {
            host.socketedStoneTypeId = stone.typeId;
            host.socketedStoneItemId = stone.id;
        }
        const stoneType = stone ? this.inventory.types.get(stone.typeId) : null;
        const hostType = host ? this.inventory.types.get(host.typeId) : null;
        if (this.showToast) {
            this.showToast(t('Socketed {stone} into {host}', {
                stone: stoneType ? t(stoneType.name) : '?', host: hostType ? t(hostType.name) : '?',
            }));
        }
    }

    _onUnsocketed(msg) {
        const host = hostOfStone(this.inventory, { id: msg.stoneId });
        if (host) {
            delete host.socketedStoneTypeId;
            delete host.socketedStoneItemId;
        }
        this._unsocketArmed = null;
        if (msg.destroyed) {
            removeItem(this.inventory, msg.stoneId);
            if (this.inventorySelectedItemId === msg.stoneId) this.inventorySelectedItemId = null;
        }
        if (this.showToast) {
            this.showToast(msg.destroyed ? t('The stone shattered as it came out') : t('The stone is back in your bag'));
        }
    }

    // ---- the blacksmith's menu ----------------------------------------------------

    // Opens the enchanting menu. Windows do not stack, so it refuses while another is open.
    openForge() {
        if (this._otherPanelOpen('forge')) return;
        this.closeAllPanels('forge');
        this.forgeOpen = true;
        this.forgePage = 0;
        this._enchantArmed = null;
        // Start on the weapon in hand, or the best one carried.
        const weapons = forgeWeapons(this.inventory);
        const keep = weapons.find((w) => w.item.id === this.forgeSelectedId);
        this.forgeSelectedId = keep ? keep.item.id : (weapons[0] ? weapons[0].item.id : null);
    }

    // Everything the panel draws, built fresh each frame (it is cheap and never stale).
    _forgeState() {
        const armed = this._enchantArmed && performance.now() <= this._enchantArmed.until ? this._enchantArmed.itemId : null;
        return {
            inventory: this.inventory, enchantCfg: this.enchantCfg, gold: this.gold || 0,
            selectedItemId: this.forgeSelectedId, page: this.forgePage, armedItemId: armed,
            result: this.forgeResult, blessed: this.forgeBlessed,
        };
    }

    _onForgeHit(hit) {
        if (hit.kind === 'forge_close') { this.forgeOpen = false; return; }
        if (hit.kind === 'forge_weapon') {
            if (this.forgeSelectedId !== hit.id) this._enchantArmed = null;   // a new weapon needs its own confirmation
            this.forgeSelectedId = hit.id;
            return;
        }
        if (hit.kind === 'forge_blessed') { this.forgeBlessed = !this.forgeBlessed; this._enchantArmed = null; return; }
        if (hit.kind === 'forge_page') { this.forgePage = Math.max(0, this.forgePage + hit.delta); return; }
        if (hit.kind === 'forge_enchant') { this._onEnchantClick(hit.id); return; }
        if (hit.kind === 'forge_buy') { this._onBuyScrollsClick(hit.quantity, hit.scroll); return; }
    }

    // The Buy button. Refused locally when the purse is short; the server checks again.
    _onBuyScrollsClick(quantity, kind = 'standard') {
        const cfg = this.enchantCfg;
        if (!cfg) return;
        const unit = Number(kind === 'blessed' ? cfg.blessedScrollPrice : cfg.scrollPrice) || 0;
        const cost = quantity * unit;
        if ((this.gold || 0) < cost) {
            if (this.showToast) this.showToast(t('🪙 Not enough gold! {what} cost {cost}g (you have {have}g)', { what: kind === 'blessed' ? tn(quantity, ['{n} blessed scroll', '{n} blessed scrolls']) : tn(quantity, ['{n} scroll', '{n} scrolls']), cost: cost.toLocaleString(), have: (this.gold || 0).toLocaleString() }));
            return;
        }
        if (!this.authorityClient) return;
        const now = performance.now();
        if (now - this._lastBuyScrollsAt < 400) return;    // a double-click must not buy twice
        this._lastBuyScrollsAt = now;
        this.authorityClient.sendBuyScrolls(quantity, kind === 'blessed' ? 'blessed' : 'standard');
    }

    // The server sold scrolls: it sends the whole stack, so this REPLACES rather than adds.
    _onScrollsBought(msg) {
        if (Number.isFinite(Number(msg.gold))) this.gold = Number(msg.gold);
        const item = msg.item;
        if (item && item.id != null && this.inventory && Array.isArray(this.inventory.items)) {
            const have = this.inventory.items.find((i) => i.id === item.id);
            if (have) have.quantity = Number(item.quantity) || have.quantity;
            else addItem(this.inventory, item);
        }
        if (this.showToast) this.showToast(t('📜 +{what} (-{price}g)', { what: tn(msg.added, ['{n} enchant scroll', '{n} enchant scrolls']), price: Number(msg.price).toLocaleString() }));
    }

    // The Enchant button. A SAFE level (+1..+3) goes straight to the server; a level
    // that can burn the weapon needs a second click within ENCHANT_CONFIRM_MS, so a
    // stray click cannot cost a +14 sword. The server re-checks everything and owns
    // the dice; this only decides whether to ask.
    _onEnchantClick(itemId) {
        const plan = enchantPlan(this.inventory, itemId, this.enchantCfg, { blessed: this.forgeBlessed });
        if (!plan.ok) {
            if (this.showToast && plan.reason) this.showToast(`🔒 ${t(plan.reason)}`);
            return;
        }
        if (!this.authorityClient) return;
        const now = performance.now();
        if (needsConfirm(plan)) {
            const armed = this._enchantArmed;
            if (!armed || armed.itemId !== itemId || now > armed.until) {
                this._enchantArmed = { itemId, until: now + ENCHANT_CONFIRM_MS };
                if (this.showToast) this.showToast(plan.blessed
                    ? t('⚠️ {pct}% to reach +{next}. On a miss the weapon falls back to +{safe}. Click again to confirm.', { pct: plan.chancePct, next: plan.nextLevel, safe: this.enchantCfg.safeMaxLevel })
                    : t('⚠️ {pct}% to reach +{next}. On a miss the weapon BURNS. Click again to confirm.', { pct: plan.chancePct, next: plan.nextLevel }));
                return;
            }
        }
        this._enchantArmed = null;
        // One request at a time: a double-click must not spend two scrolls.
        if (now - this._lastEnchantSentAt < 600) return;
        this._lastEnchantSentAt = now;
        this.authorityClient.sendEnchant(plan.scrollId, itemId);
    }

    _onEnchanted(msg) {
        const name = applyEnchantResult(this.inventory, msg);
        // The menu plays the result; a burnt weapon leaves the list, so move the selection off it.
        this.forgeResult = { outcome: msg.outcome, level: msg.level, at: performance.now() };
        if (msg.destroyed && this.forgeSelectedId === msg.itemId) {
            const rest = forgeWeapons(this.inventory);
            this.forgeSelectedId = rest[0] ? rest[0].item.id : null;
        }
        this._enchantArmed = null;
        if (msg.destroyed && this.inventorySelectedItemId === msg.itemId) this.inventorySelectedItemId = null;
        const text = enchantResultMessage(msg, name);
        if (text && this.showToast) this.showToast(text);
        const px = (this.player && this.player.x) || 0;
        const py = (this.player && this.player.y) || 0;
        const element = msg.outcome === 'success' ? 'holy' : (msg.destroyed ? 'fire' : 'physical');
        addBlasts(this.blasts, [{ x: px, y: py, radius: msg.destroyed ? 80 : 60, element }], performance.now());
    }

    // The Upgrade button on a skill. Refused locally (no message sent) when the skill is
    // at the cap or the wallet is short; the server checks both again.
    _onSkillUpgradeClick(skillId) {
        const skill = getSkillById(skillId);
        const plan = skillUpgradePlan(this.skillLevels, skillId, this.gold, this.skillLevelingCfg, skill && skill.tier);
        if (plan.maxed) { if (this.showToast) this.showToast(t('⭐ Already at the maximum level ({max})', { max: plan.max })); return; }
        if (!plan.canAfford) {
            if (this.showToast) this.showToast(t('🪙 Not enough gold! Needs {cost}g (you have {have}g)', { cost: plan.cost.toLocaleString(), have: (this.gold || 0).toLocaleString() }));
            return;
        }
        if (!this.authorityClient) return;
        const now = performance.now();
        if (now - this._lastUpgradeSentAt < 400) return;   // a double-click must not buy two levels
        this._lastUpgradeSentAt = now;
        this.authorityClient.sendUpgradeSkill(skillId);
    }

    // Rebuild what the client believes it owns from the server's list, and drop hotbar
    // entries the character never bought (a hotbar saved in this browser can outlive a
    // gem the server does not know). Held back until the legacy import has been answered,
    // so a character about to claim its old gems does not lose its bar in the meantime.
    _reconcileGems() {
        const owned = this.unlockedSkills instanceof Set ? this.unlockedSkills : new Set();
        this.ownedGems = new Map();
        for (const id of owned) {
            const gem = getSkillById(id);
            if (gem) this.ownedGems.set(id, gem);
        }
        if (!this._gemsSettled || !this.hotbarSkills) return;
        let changed = false;
        for (const [slot, gem] of [...this.hotbarSkills.entries()]) {
            if (gem && !owned.has(gem.id)) { this.hotbarSkills.delete(slot); changed = true; }
        }
        if (changed && this.saveHotbar) this.saveHotbar();
    }

    // The server confirmed a purchase: gold and ownership have already changed there.
    _onGemBought(msg) {
        const gem = getSkillById(msg.skillId);
        if (!gem) return;
        if (Number.isFinite(Number(msg.gold))) this.gold = Number(msg.gold);
        this.unlockedSkills = new Set([...(this.unlockedSkills || []), gem.id]);
        this._reconcileGems();

        // No item is put in the bag for the gem: the server owns it as a row of its own (ownedGems) and the Skills
        // panel lists it from there. A made-up bag item used to be added here (typeId 9000, which no item catalogue
        // knows), which drew as a bare "?" cell and vanished at the next inventory sync.

        // Socket it into the first free hotbar slot (slot 1 if all are taken).
        let targetSlot = 1;
        for (let i = 1; i <= 9; i++) {
            if (!this.hotbarSkills.has(i)) { targetSlot = i; break; }
        }
        this.hotbarSkills.set(targetSlot, gem);
        this.saveHotbar();
        if (this.showToast) {
            this.showToast(t('💎 Acquired {name} & socketed into Slot {slot} (🪙 -{price}g)!', { name: t(gem.nameEn || gem.nameUk), slot: targetSlot, price: Number(msg.price).toLocaleString() }));
        }
    }

    // The answer to the one-time claim of the gems this browser used to keep.
    _onGemsImported(msg) {
        const granted = Array.isArray(msg.granted) ? msg.granted : [];
        this.unlockedSkills = new Set([...(this.unlockedSkills || []), ...granted]);
        this._gemsSettled = true;
        this._legacyGemIds = [];
        this._reconcileGems();
        if (granted.length > 0 && this.showToast) {
            this.showToast(t('💎 Restored {what} to your character', { what: tn(granted.length, ['{n} skill gem', '{n} skill gems']) }));
        }
    }

    _onSkillUpgraded(msg) {
        this.skillLevels = { ...this.skillLevels, [msg.skillId]: Number(msg.level) || 0 };
        if (Number.isFinite(Number(msg.gold))) this.gold = Number(msg.gold);
        if (this.showToast) this.showToast(t('⭐ Skill upgraded to level {level} (-{cost}g)', { level: msg.level, cost: Number(msg.cost).toLocaleString() }));
        const px = (this.player && this.player.x) || 0;
        const py = (this.player && this.player.y) || 0;
        addBlasts(this.blasts, [{ x: px, y: py, radius: 50, element: 'holy' }], performance.now());
    }

    // Either X, on the window or on the inventory beside it, closes the pair.
    _closePairedWindows() {
        this._closeShop();
        this._closeBank();
        // The X of a trade window, or of the inventory beside it, cancels the trade.
        this._abortTrade();
        this.closeInventory();
    }

    // ---- player-to-player trade -------------------------------------------------

    // Forget everything about a session: it ended, or the socket carrying it did.
    _resetTrade() {
        this.trade = null;
        this.tradeOpen = false;
        this.tradeInvite = null;
        this.tradeGoldField = { focused: false, text: '' };
        this._tradeDismissed = false;
        this._tradeTheirFlashUntil = 0;
        this._tradeTypes = new Map();
    }

    // A world change ends any session on the server (tradeEnded arrives first);
    // if that frame was lost, the window must not outlive the world.
    _onTransitionFrame(msg) {
        // Sent just before the state frame that names the death: this.player still
        // stands where they fell.
        if (msg && msg.death && this.player && this._startDeathView(
            this.player.x + (this.player.width || 64) / 2, this.player.y + (this.player.height || 64) / 2,
        )) {
            this._deathTransition = msg;
            return;
        }
        this.teleportCast = null;
        this.teleportPending = null;
        this._resetTrade();
        if (this.onTransition) this.onTransition(msg);
    }

    // The trade-key action (R by default; T is teleport). Does nothing while a panel is open or a
    // trade runs; the server checks range, world, liveness and rate on its own.
    _startTradeInvite() {
        if (this.state !== 'playing' || !this.chunked || !this.authorityClient || !this.player) return;
        if (this._otherPanelOpen() || this.tradeOpen) return;
        const target = pickTradeTarget({
            me: this.player,
            remotePlayers: this.remotePlayers,
            hoverKey: hoverPlayerKey({
                remotePlayers: this.remotePlayers, cursorX: this._cursorX, cursorY: this._cursorY, camera: this.camera,
            }),
        });
        if (target == null) { this._showToast(t('No player nearby')); return; }
        this.authorityClient.sendTradeInvite(target);
    }

    _pressInviteCard(x, y) {
        if (!this.tradeInvite) return false;
        this._expireTradeInvite();
        const areas = (this.renderSystem && this.renderSystem._inviteHitAreas) || [];
        const hit = areas.find((a) => x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
        if (!hit || !this.tradeInvite) return false;
        this._respondTradeInvite(hit.kind === 'tradeInviteAccept');
        return true;
    }

    _respondTradeInvite(accept) {
        if (!this.tradeInvite || !this.authorityClient) return;
        this.tradeInvite = null;
        this.authorityClient.sendTradeRespond(accept === true);
    }

    // The card has no timer of its own: it ends here at expiresAtMs. Silent, because
    // the server's `tradeEnded` ("invite expired") is the one message for an expiry.
    _expireTradeInvite(now = performance.now()) {
        const inv = this.tradeInvite;
        if (inv && !(Number.isFinite(inv.expiresAtMs) && now < inv.expiresAtMs)) this.tradeInvite = null;
    }

    // Y / N while a card is live; any other time they belong to their normal binding.
    // Returns true when the key was spent.
    _inviteKey(e, isKey) {
        if (!this.tradeInvite || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return false;
        this._expireTradeInvite();
        if (!this.tradeInvite) return false;
        const accept = isKey('y');
        if (!accept && !isKey('n')) return false;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        this._respondTradeInvite(accept);
        return true;
    }

    _onTradeInvited(msg) {
        const now = performance.now();
        const ms = Number(msg && msg.expiresInMs);
        this.tradeInvite = {
            fromName: msg && msg.fromName != null ? String(msg.fromName) : '',
            expiresInMs: Number.isFinite(ms) ? ms : 0,
            receivedAtMs: now,
            expiresAtMs: now + (Number.isFinite(ms) ? ms : 0),
        };
    }

    _learnTradeTypes(msg) {
        for (const side of [msg && msg.mine, msg && msg.theirs]) {
            for (const it of (side && Array.isArray(side.items) ? side.items : [])) {
                if (it && it.type && it.typeId != null) this._tradeTypes.set(it.typeId, it.type);
            }
        }
    }

    // The whole session view. Opens the window on the first frame of a session
    // (the server starts it; nothing was requested here) unless the player already
    // closed it: only tradeEnded ends that dismissal.
    _onTradeState(msg) {
        if (!msg) return;
        this._learnTradeTypes(msg);
        if (this._tradeDismissed) return;
        const now = performance.now();
        if (!this.tradeOpen) {
            this.closeAllPanels('trade');
            this._showInventoryItems();
            this.tradeGoldField = { focused: false, text: '' };
            this._tradeTheirFlashUntil = 0;
            this.tradeOpen = true;
            // A running teleport cast would end in a waypoint list the server then freezes.
            if (this.teleportCast || this.teleportPending) this.cancelTeleportCast();
            if (this.onTradeOpen) this.onTradeOpen();
        } else if (this.trade) {
            const before = this.trade.theirs || {};
            const after = msg.theirs || {};
            const ids = (side) => (Array.isArray(side.items) ? side.items : []).map((i) => i && i.id).join(',');
            if (ids(before) !== ids(after) || before.gold !== after.gold) this._tradeTheirFlashUntil = now + 1000;
        }
        this.tradeInvite = null;
        this.trade = { ...msg, receivedAtMs: now };
        // A locked side can no longer be edited: typed text would only mislead.
        if (msg.mine && msg.mine.locked) this.tradeGoldField = { focused: false, text: '' };
    }

    // The session is over, completed or not. The inventory mirror is corrected even
    // when the window is closed (the player may have dismissed it); a rejoin during
    // settling can deliver this before `joined`, with empty lists.
    _onTradeEnded(msg) {
        if (!msg) return;
        if (msg.completed === true) {
            for (const id of (Array.isArray(msg.removedItemIds) ? msg.removedItemIds : [])) {
                removeItem(this.inventory, id);
                if (this.inventorySelectedItemId === id) this.inventorySelectedItemId = null;
            }
            for (const item of (Array.isArray(msg.addedItems) ? msg.addedItems : [])) {
                // The item is mine now, so its type may join the catalogue; the
                // frame leaves it out and only the session's frames knew it.
                const type = this._tradeTypes.get(item.typeId);
                if (type && this.inventory.types && !this.inventory.types.has(item.typeId)) this.inventory.types.set(item.typeId, type);
                addItem(this.inventory, item);
            }
            if (msg.gold != null && Number.isFinite(Number(msg.gold))) this.gold = Number(msg.gold);
        }
        // An invite outcome ends no window: an unrelated drag must survive it.
        if (this.tradeOpen || this._tradeDismissed) this.inventoryDrag = null;
        this._resetTrade();
        if (msg.completed === true) { this._showToast(t('Trade complete'), 3000, 'success'); return; }
        const text = tradeReasonText(msg.reason);
        if (text) this._showToast(text);
    }

    // Close the window and tell the server. A dismissed session ignores further
    // frames until tradeEnded. No-op when no window is open.
    _abortTrade() {
        if (!this.tradeOpen) return;
        // Settling is already committed on the server, which refuses an abort: the
        // window closes with the tradeEnded that is on its way.
        if (this.trade && this.trade.phase === 'settling') return;
        this.tradeOpen = false;
        this._tradeDismissed = true;
        this.tradeGoldField = { focused: false, text: '' };
        this.inventoryDrag = null;
        if (this.authorityClient) this.authorityClient.sendTradeAbort();
    }

    // Sends the typed amount if it differs from what the frame says is mine.
    // Returns whether an amount was sent.
    _commitTradeGold() {
        const field = this.tradeGoldField;
        if (!field.focused) return false;
        const amount = goldFromText(field.text);
        this.tradeGoldField = { focused: false, text: '' };
        const mine = this.trade && this.trade.mine;
        if (!this.authorityClient || !mine || mine.locked) return false;
        if (amount === mine.gold) return false;
        this.authorityClient.sendTradeGold(amount);
        return true;
    }

    // A key while the gold field has focus: the field owns the keyboard, so a digit
    // never reaches a hotbar slot and Esc only leaves the field. Returns true when spent.
    _tradeFieldKey(e) {
        if (!this.tradeOpen || !this.tradeGoldField.focused) return false;
        // Chords and function keys belong to the browser (copy, reload, devtools) and
        // never reach a game hotkey; everything else is the field's.
        if (e.ctrlKey || e.metaKey || e.altKey || /^F\d{1,2}$/.test(String(e.key))) return true;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const r = reduceGoldField(this.tradeGoldField.text, e.key);
        if (r.commit !== null) {
            this.tradeGoldField = { focused: true, text: r.text };
            this._commitTradeGold();
        } else if (r.blur) {
            this.tradeGoldField = { focused: false, text: '' };
        } else {
            this.tradeGoldField = { focused: true, text: r.text };
        }
        return true;
    }

    _tradeButton() {
        const trade = this.trade;
        if (!this.authorityClient || !trade) return;
        if (trade.phase === 'open') this.authorityClient.sendTradeLock();
        else if (trade.phase === 'both_locked') this.authorityClient.sendTradeConfirm();
    }

    // A press on the inventory. On a cell or a slot it is a drag CANDIDATE: it
    // arms only once the pointer travels, and if it never does, mouseup issues
    // the click it would otherwise have been.
    _handleInventoryPress(x, y, quick = false) {
        const areas = (this.renderSystem && this.renderSystem._invHitAreas) || [];
        const hit = areas.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
        if (hit && (hit.kind === 'item' || hit.kind === 'slot')) {
            const itemId = hit.kind === 'item' ? hit.id : (this.inventory.equipment[hit.id] ?? null);
            const held = this.inventory.items.find((i) => i.id === itemId);
            const drag = {
                itemId, typeId: held ? held.typeId : null, price: null,
                from: { kind: hit.kind, id: hit.id },
                x, y, startX: x, startY: y, armed: false,
                pairedWith: this._pairedKind(),
            };
            // Ctrl+click on a bag item with a chest, merchant or trade window open: send it across at once.
            if (quick && drag.pairedWith !== null && hit.kind === 'item' && this._quickTransfer(drag)) {
                this.inventoryDrag = null;
                return;
            }
            this.inventoryDrag = drag;
            return;
        }
        this._handleInventoryClick(x, y);
    }

    // A press while the chest or merchant window is open. Every press is spent
    // here: the world behind the windows is not clicked. Items only ever leave
    // a window by being dragged out (see _resolvePairedRelease); tabs and pages
    // are view state and send nothing.
    _handlePairedPress(x, y, quick = false) {
        // A press starts a new gesture. A drag whose release never reached the
        // canvas must not resolve on the release of this one.
        this.inventoryDrag = null;
        const pairedWith = this._pairedKind();
        // Open, but the frame carrying its contents has not arrived: nothing to hit.
        if (pairedWith === null) return;
        const areas = (this.renderSystem && this.renderSystem._winHitAreas) || [];
        const hit = areas.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
        // Any press elsewhere leaves the gold field, which commits what was typed.
        // An OK press that commits a changed amount does only that: the server may
        // refuse the amount, and a lock in the same press would lock the OLD one.
        let committedGold = false;
        if (pairedWith === 'trade' && this.tradeGoldField.focused && !(hit && hit.kind === 'tradegold')) committedGold = this._commitTradeGold();
        if (!hit) { this._handleInventoryPress(x, y, quick); return; }
        if (hit.kind === 'winclose') { this._closePairedWindows(); return; }
        if (hit.kind === 'tradeabort') { this._abortTrade(); return; }
        if (hit.kind === 'tradeok') { if (hit.enabled && !committedGold) this._tradeButton(); return; }
        if (hit.kind === 'tradegold') {
            // Only the transition to focused sets the text: a second click keeps what was typed.
            if (!this.tradeGoldField.focused) {
                const gold = this.trade && this.trade.mine ? this.trade.mine.gold : 0;
                this.tradeGoldField = { focused: true, text: gold > 0 ? String(gold) : '' };
            }
            return;
        }
        if (hit.kind === 'tradeitem') {
            this.inventoryDrag = {
                itemId: null, typeId: hit.typeId ?? null, price: null,
                from: { kind: 'tradeitem', id: hit.id },
                x, y, startX: x, startY: y, armed: false,
                pairedWith,
            };
            if (quick && this._quickTransfer(this.inventoryDrag)) this.inventoryDrag = null;
            return;
        }
        // `shoppage` carries the absolute page the rendered strip offered, never
        // a delta, so the selection cannot walk out of range.
        if (hit.kind === 'shoptab') { this.shopView = { tab: hit.id, page: 0 }; return; }
        if (hit.kind === 'shoppage') { this.shopView = { tab: this.shopView.tab, page: hit.id }; return; }
        if (hit.kind === 'lockedware') {
            // Not buyable: explain what is missing, send nothing.
            this._showToast(lockedToastText(hit.row, this.shop && this.shop.reputation));
            return;
        }
        if (hit.kind === 'chestitem' || hit.kind === 'stockitem') {
            this.inventoryDrag = {
                itemId: null, typeId: hit.typeId ?? null, price: hit.price ?? null,
                from: { kind: hit.kind, id: hit.id },
                x, y, startX: x, startY: y, armed: false,
                pairedWith,
            };
            // Ctrl+click: take it from the chest / buy it from the merchant without dragging.
            if (quick && this._quickTransfer(this.inventoryDrag)) this.inventoryDrag = null;
        }
    }

    // Ctrl+click: moves the item to the OTHER side of an open chest / merchant / trade window without a drag.
    // It does not decide anything itself: it asks the drag-and-drop resolver (resolvePairedDrop) what dropping
    // this item on the opposite window would do, so every rule -- worn gear refused, full chest or bag, a locked
    // trade -- is applied in exactly one place, and the server re-checks it all as it does for a drag.
    //   bag item  -> the window (store / sell / offer)         window item -> the bag (take / buy / unoffer)
    // Returns true when it handled the click (even when the answer is "refused"), false when it did nothing.
    _quickTransfer(drag) {
        const rs = this.renderSystem;
        const win = rs && rs._winLayout;
        const inv = rs && rs._invLayout;
        if (!drag || !drag.from || !win || !win.panel || !inv || !inv.panel) return false;
        const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
        let point;
        if (drag.from.kind === 'item') point = centre(win.panel);
        else if (drag.from.kind === 'chestitem' || drag.from.kind === 'stockitem' || drag.from.kind === 'tradeitem') {
            // Any bag cell: the resolver only wants "somewhere on the inventory that is not an equipment slot".
            const cell = (inv.cells && inv.cells[0]) || null;
            point = cell ? centre(cell) : centre(inv.panel);
        } else return false;
        this._resolvePairedRelease(drag, point);
        return true;
    }

    // Turns a finished drag into a wire message. This only expresses intent:
    // the server re-checks proximity, ownership, gold and capacity, and the
    // lists change only when its frames arrive.
    _resolvePairedRelease(drag, point) {
        const client = this.authorityClient;
        if (!client) return;
        const rs = this.renderSystem;
        const r = resolvePairedDrop({
            drag, point,
            winLayout: rs && rs._winLayout, invLayout: rs && rs._invLayout,
            inventory: this.inventory, sellQuotes: this.shop && this.shop.sellQuotes, gold: this.gold,
        });
        if (r.action === 'store') client.sendDeposit(r.id);
        else if (r.action === 'take') client.sendWithdraw(r.id);
        else if (r.action === 'buy') client.sendBuy(r.id);
        else if (r.action === 'sell') client.sendSell(r.id);
        else if (r.action === 'offer') client.sendTradeItem(r.id, true);
        else if (r.action === 'unoffer') client.sendTradeItem(r.id, false);
        else if (r.action === 'equip') {
            client.sendEquip(r.itemId, r.slot);
            this.inventorySelectedItemId = null;
        } else if (r.action === 'unequip') client.sendUnequip(r.slot);
        else if (r.action === 'refuse') this._showToast(t(r.message));
    }

    saveHotbar() {
        if (this.characterId != null) {
            saveHotbarForCharacter(this.characterId, this.hotbarSkills);
        }
    }

    loadHotbar(characterId, className) {
        this.characterId = characterId;
        this.hotbarSkills = loadHotbarForCharacter(characterId, className || this.className || 'Warrior');
        if (!this.ownedGems) this.ownedGems = new Map();
        if (this.hotbarSkills) {
            for (const [, gem] of this.hotbarSkills.entries()) {
                if (gem) this.ownedGems.set(gem.id, gem);
            }
        }
        // Ownership is the SERVER's (joined.gems). What this browser remembers is only the
        // legacy list from before that, kept to be offered once for import.
        this.unlockedSkills = new Set();
        this._legacyGemIds = [...loadUnlockedSkillsForCharacter(characterId)];
    }

    getInventoryGems() {
        const list = [];
        const seen = new Set();

        // 1. From physical inventory items
        if (this.inventory && Array.isArray(this.inventory.items)) {
            for (const it of this.inventory.items) {
                if (it && (it.gem || it.kind === 'skill_gem' || it.isGem || it.category === 'stone')) {
                    const g = it.gem || getSkillById(it.skillId);
                    if (g && !seen.has(g.id)) {
                        list.push(g);
                        seen.add(g.id);
                    }
                }
            }
        }

        // 2. From ownedGems tracker
        if (this.ownedGems && this.ownedGems instanceof Map) {
            for (const [, g] of this.ownedGems.entries()) {
                if (g && !seen.has(g.id)) {
                    list.push(g);
                    seen.add(g.id);
                }
            }
        }

        // 3. From hotbar skills
        if (this.hotbarSkills && this.hotbarSkills instanceof Map) {
            for (const [, g] of this.hotbarSkills.entries()) {
                if (g && !seen.has(g.id)) {
                    list.push(g);
                    seen.add(g.id);
                }
            }
        }

        return list;
    }

    // ---- Party ---------------------------------------------------------------
    // The roster, vitals and buffs arrive from the server (`party` frame, 4 Hz);
    // the client keeps no party rules of its own -- every action below is a plain
    // send and the server answers with a fresh frame or a partyError.
    _setParty(party) {
        const hadParty = !!this.party;
        this.party = party || null;
        if (this.party) this.partyInvite = null; // joined: any pending prompt is moot
        if (hadParty && !this.party) this._showToast(t('You are no longer in a party'));
        if (this._onPartyChange) this._onPartyChange(this.party, this.partyInvite || null);
    }

    _setPartyInvite(msg) {
        this.partyInvite = msg ? { fromId: msg.fromId, fromName: msg.fromName || t('Player') } : null;
        if (this.partyInvite) {
            this._showToast(t('{name} invites you to a party', { name: this.partyInvite.fromName }), 6000);
        }
        if (this._onPartyChange) this._onPartyChange(this.party || null, this.partyInvite);
    }

    _onPartyError(msg) {
        const reasons = {
            not_found: 'Player not found nearby',
            party_full: 'The party is full',
            already_in_party: 'That player is already in a party',
            not_leader: 'Only the party leader can do that',
            invite_pending: 'That player already has a pending invite',
            no_invite: 'The invite has expired',
            not_member: 'That player is not in your party',
            self: 'You cannot do that to yourself',
        };
        const key = reasons[msg && msg.reason];
        if (key) this._showToast(t(key));
    }

    getParty() { return this.party || null; }
    getPartyInvite() { return this.partyInvite || null; }
    setOnPartyChange(fn) { this._onPartyChange = fn; }

    // The nearest other player within `range` px, by the positions we already
    // hold. Presentation helper for "invite who I'm standing next to".
    nearestRemotePlayerId(range = 600) {
        if (!this.player || !this.remotePlayers) return null;
        let best = null, bestD = range;
        for (const [id, rp] of this.remotePlayers) {
            const d = Math.hypot(rp.x - this.player.x, rp.y - this.player.y);
            if (d <= bestD) { bestD = d; best = id; }
        }
        return best;
    }

    invitePartyNearest() {
        const id = this.nearestRemotePlayerId();
        if (id == null) { this._showToast(t('Player not found nearby')); return; }
        if (this.authorityClient) this.authorityClient.sendPartyInvite(id);
    }

    // MulticastCastSkill, receiving end: draw other players' casts locally. The
    // server already filtered to casts that start or land in our area of interest
    // and left out our own; we only decide how it LOOKS, via the same method the
    // local cast uses. Capped so a crowded fight cannot flood the effect list.
    _playRemoteCasts(casts) {
        const nowMs = performance.now();
        const limit = Math.min(casts.length, 8);
        for (let i = 0; i < limit; i++) {
            const c = casts[i];
            if (!c || String(c.by) === String(this.localUserId)) continue;
            if (![c.x, c.y, c.tx, c.ty, c.nx, c.ny].every(Number.isFinite)) continue;
            const skill = getSkillById(c.s);
            if (!skill) continue; // a skill this client's catalog does not know: draw nothing
            this._spawnSkillFx(skill, c.x, c.y, c.tx, c.ty, Math.atan2(c.ny, c.nx), 0, nowMs);
        }
    }

    // The wind behind every sprinter on screen (the local player and any remote player
    // whose frame says `sp`). Presentation only: core/sprintWind.js keeps the particles.
    _tickSprintWind(dt) {
        const entries = [];
        const pl = this.player;
        if (pl) {
            entries.push({
                id: 'me', x: pl.x + (pl.width || 64) / 2, y: pl.y + (pl.height || 64) * 0.8, sprinting: !!this._sprintActive,
            });
        }
        if (this.remotePlayers) {
            for (const [id, rp] of this.remotePlayers) {
                entries.push({ id: 'p:' + id, x: rp.x + 32, y: rp.y + 52, sprinting: !!rp.sp });
            }
        }
        if (!this._windLast) this._windLast = new Map();
        const emitters = sprintEmitters(entries, this._windLast);
        // Nothing sprinting and nothing left to fade: skip the allocation entirely.
        if (emitters.length === 0 && (!this.sprintWind || this.sprintWind.particles.length === 0)) return;
        this.sprintWind = stepSprintWind(this.sprintWind, dt, emitters);
    }

    // The look of one skill cast: the Attack Effects (vfx_effects) visual, the
    // impact burst and the ground blast. ONE implementation for both the local
    // cast (input -> here) and a remote caster's cast (a `casts` event from the
    // server -> here), so a party-mate's fireball is the fireball you would see
    // yourself cast, not a second drifting copy of it. Pure presentation: no
    // network, no cooldowns, no resource accounting.
    _spawnSkillFx(s, px, py, targetX, targetY, aimAngle, channelStack, nowMs) {
        const visual = createSkillVisual(s, px, py, targetX, targetY, aimAngle, nowMs);
        const elem = s.element || (s.class === 'Mage' ? 'fire' : (s.class === 'Druid' ? 'lightning' : (s.class === 'Cultist' ? 'shadow' : 'physical')));
        const nx = Math.cos(aimAngle);
        const ny = Math.sin(aimAngle);
        const vfxName = resolveSkillVfx(s);
        const isSpin = s.channeled && (s.id.includes('whirlwind') || s.id.includes('spin') || s.id.includes('crane') || s.id.includes('cyclone'));
        const reachScale = (s.channeled && channelStack > 0) ? (1 + channelStack * 0.04) : 1;
        const reach = (isSpin ? 120 : (s.type === 'melee' ? (Number(s.range) || 90) : (Number(s.radius) || 80) * 1.5)) * reachScale;
        const arc = isSpin ? Math.PI * 2 : (s.type === 'melee' ? Math.PI * 0.75 : Math.PI * 2);

        const vfxDef = this.vfxDefs ? this.vfxDefs[vfxName] : null;
        let beamByVisual = false;
        if (visual) {
            const list = Array.isArray(visual) ? visual : [visual];
            for (const vis of list) if (beamDrawnByVisual(vis, vfxDef)) beamByVisual = true;
            if (!this.skillVisuals) this.skillVisuals = [];
            for (const vis of list) {
                vis.vfxName = vfxName;
                vis.aimNx = nx;
                vis.aimNy = ny;
                vis.reach = reach;
                this.skillVisuals.push(vis);
            }
        }

        // If the visual is a flying projectile, the blast & impact explosion will trigger upon impact/arrival!
        // For non-projectile skills (melee, holy pillar, point-blank nova, self-buffs), trigger immediately.
        const firstVis = Array.isArray(visual) ? visual[0] : visual;
        const isFlyingProjectile = firstVis && firstVis.kind === 'projectile';
        if (!isFlyingProjectile) {
            addEffects(this.vfx, [{
                v: vfxName,
                x: s.type === 'melee' ? px : (isSpin ? px : targetX),
                y: s.type === 'melee' ? py : (isSpin ? py : targetY),
                nx, ny,
                reach,
                arc,
                el: elem,
                hit: true,
                beamByVisual,
            }], nowMs, this.vfxDefs);
            this.vfx = capParticles(this.vfx);

            // Blasts for ground impacts
            if (s.type === 'melee') {
                addBlasts(this.blasts, [{ x: isSpin ? px : targetX, y: isSpin ? py : targetY, radius: isSpin ? 110 : 70, element: elem }], nowMs);
            } else if (s.type === 'buff') {
                addBlasts(this.blasts, [{ x: px, y: py, radius: 75, element: 'holy' }], nowMs);
            } else if (s.type === 'debuff') {
                addBlasts(this.blasts, [{ x: targetX, y: targetY, radius: 85, element: 'shadow' }], nowMs);
            } else {
                addBlasts(this.blasts, [{ x: isSpin ? px : targetX, y: isSpin ? py : targetY, radius: isSpin ? 110 : 95, element: elem }], nowMs);
            }
        }
    }

    _activateHotbarSkill(slotNum, isContinuous = false) {
        if (this._deathView) return;
        const s = this.hotbarSkills.get(slotNum);
        if (!s) {
            if (!this.className && !this.passiveStartClass) {
                fetchStartClass().then((name) => { if (name) { this.className = name; this.passiveStartClass = name; } }).catch(() => {});
            }
            if (!this._otherPanelOpen("skills")) this.skillsOpen = true;
            if (this.showToast) this.showToast(t('Slot {slot} is empty — select a skill', { slot: slotNum }));
            return;
        }

        // Sealed in amber: never cast. A fresh press may break the seal; the
        // repeats of a held slot (isContinuous) are not a fresh input.
        if (this.amber) {
            if (!isContinuous) this._amberInput('skill');
            return;
        }

        const unlocked = (this.unlockedSkills && this.unlockedSkills.has(s.id))
            || this.hotbarSkills.has(slotNum)
            || (this.ownedGems && this.ownedGems.has(s.id))
            || (this.getInventoryGems && this.getInventoryGems().some(g => g.id === s.id));
        if (!unlocked) {
            const price = getSkillPrice(s);
            if (this.showToast) this.showToast(t('🔒 {name} is not learned! Buy from Skill Trainer ({price}g)', { name: t(s.nameEn || s.nameUk), price: price.toLocaleString() }));
            return;
        }

        const nowMs = performance.now();
        this.hotbarFlashSlot = slotNum;
        this.hotbarFlashUntil = nowMs + 250;

        const playerClass = this.className || this.passiveStartClass || (this.player && this.player.className) || "Druid";

        // 0. PoE Skill Gem Requirements (Weapon, Level, Attributes)
        const equippedWeapon = this._resolveEquippedWeapon();
        const playerStats = this.characterView() || this.progression || null;
        const gemReq = checkGemRequirements(s, playerStats, equippedWeapon, this._gemQuestCtx());
        if (!gemReq.ok) {
            const firstErr = gemReq.message || gemReq.errors[0] || "Недостатньо характеристик або непідходяща зброя";
            if (this.showToast) {
                this.showToast(`❌ ${t(s.nameUk || s.nameEn)}: ${t(firstErr)}`);
            }
            return;
        }

        // 1. Check Druid exclusivity for transformations and form-dependent skills
        if (isDruidExclusiveSkill(s) && playerClass !== "Druid") {
            if (this.showToast) this.showToast(t('Cannot cast {name}: Exclusive to Druid class! 🌿', { name: t(s.nameEn) }));
            return;
        }

        // 2. Check if skill is a transformation
        const px = (this.player && this.player.x) || 0;
        const py = (this.player && this.player.y) || 0;

        const transformForm = isTransformationSkill(s);
        if (transformForm) {
            // The server owns shapes now (their bonuses are real there), so a shape
            // change obeys the same cooldown and mana it enforces.
            const formReadyAt = this.skillCooldowns.get(s.id) || 0;
            if (nowMs < formReadyAt) return;
            const formCost = s.cost || 0;
            if (formCost > 0 && (this.localMana != null ? this.localMana : 100) < formCost) {
                if (this.showToast) this.showToast(t('⚠️ Not enough Mana! (Need {cost} MP)', { cost: formCost }));
                return;
            }
            const formCast = beginCast(this, s.id);
            if (formCost > 0) this.localMana = Math.max(0, (this.localMana != null ? this.localMana : 100) - formCost);
            this.skillCooldowns.set(s.id, nowMs + (s.cooldown || 1) * 1000);
            if (this.authorityClient) this.authorityClient.sendCastSkill(s.id, px, py, 0, 1);
            if (this.activeForm === transformForm) {
                this.activeForm = null;
                addBlasts(this.blasts, [{ x: px, y: py, radius: 50, element: 'physical' }], nowMs);
                if (this.showToast) this.showToast(t('Exited {form} Form (Returned to Normal Form)', { form: t(transformForm.toUpperCase()) }));
            } else {
                this.activeForm = transformForm;
                const emoji = transformForm === 'bear' ? '🐻' : (transformForm === 'hawk' ? '🦅' : '🐺');
                // Mirrors BUFFS in backend/src/authority/skillBalance.js (the server decides the numbers).
                const perks = transformForm === 'bear' ? t('+60% Max HP, -50% Damage Taken') : (transformForm === 'hawk' ? t('+45% Move Speed, +35% Evasion') : t('+35% Attack Speed, +25% Crit'));
                
                // Transformation VFX
                const elem = transformForm === 'bear' ? 'fire' : (transformForm === 'hawk' ? 'ice' : 'shadow');
                addBlasts(this.blasts, [{ x: px, y: py, radius: 95, element: elem }], nowMs);
                addEffects(this.vfx, [
                    { shape: 'burst', x: px, y: py, reach: 95, element: elem },
                    { shape: 'ring', x: px, y: py, reach: 65, element: elem }
                ], nowMs);

                if (this.showToast) this.showToast(t('Transformed into {form} Form! {emoji} ({perks})', { form: t(transformForm.toUpperCase()), emoji, perks }));
            }
            noteCastSent(this, formCast);
            return;
        }

        // 3. Form requirement: not checked here. The server shifts a Druid into the form a skill
        // needs inside the same cast (and refuses it if the form gem is not owned).

        // 4. Check cooldown (applies to standard skills and channeled post-release cooldown)
        const readyAt = this.skillCooldowns.get(s.id) || 0;
        if (nowMs < readyAt) {
            const remaining = ((readyAt - nowMs) / 1000).toFixed(1);
            if (!isContinuous && this.showToast) this.showToast(t('⏳ {name} on cooldown ({sec}s)', { name: t(s.nameEn || s.nameUk), sec: remaining }));
            if (s.channeled && isContinuous) {
                this._stopChanneledSkill(s.id);
            }
            return;
        }

        // 5. Check and deduct resource cost
        // An HP cost is a percent of max life (costPct) -- same rule as the server.
        const baseCost = s.costType === 'hp' && s.costPct
            ? ((s.cost || 0) > 0 ? Math.max(1, Math.round(((this.player && this.player.maxHp != null) ? this.player.maxHp : 100) * s.cost / 100)) : 0)
            : (s.cost || 0);
        const channelStack = s.channeled ? Math.min(8, Math.floor((this._channelTicks || 0) / 2)) : 0;

        let maxPool = 100;
        if (s.costType === 'mana') maxPool = this.localMaxMana != null ? this.localMaxMana : 100;
        else if (s.costType === 'stamina') maxPool = this.localStamina != null ? this.localStamina : 100;
        else if (s.costType === 'hp') maxPool = (this.player && this.player.maxHp != null) ? this.player.maxHp : 100;

        let cost = baseCost;
        if (s.channeled && channelStack > 0) {
            const costMult = 1 + channelStack * 0.35;
            const poolDrain = (maxPool * (channelStack * 0.0125)) / 4;
            cost = Math.max(1, Math.round(baseCost * costMult + poolDrain));
        }

        // What a refusal from the server would have to put back.
        const pendingCast = beginCast(this, s.id);

        if (s.costType === 'mana' && cost > 0) {
            const currentMana = this.localMana != null ? this.localMana : 100;
            if (currentMana < cost) {
                if (!isContinuous && this.showToast) this.showToast(t('⚠️ Not enough Mana! (Need {cost} MP, have {have})', { cost, have: Math.round(currentMana) }));
                if (s.channeled) {
                    this._stopChanneledSkill(s.id);
                }
                return;
            }
            this.localMana = Math.max(0, currentMana - cost);
        } else if (s.costType === 'stamina' && cost > 0) {
            const currentStamina = this.localStamina != null ? this.localStamina : 100;
            if (currentStamina < cost) {
                if (!isContinuous && this.showToast) this.showToast(t('⚠️ Not enough Stamina! (Need {cost} SP, have {have})', { cost, have: Math.round(currentStamina) }));
                if (s.channeled) {
                    this._stopChanneledSkill(s.id);
                }
                return;
            }
            this.localStamina = Math.max(0, currentStamina - cost);
        } else if (s.costType === 'hp' && cost > 0) {
            const currentHp = (this.player && this.player.hp != null) ? this.player.hp : 100;
            if (currentHp <= cost) {
                if (!isContinuous && this.showToast) this.showToast(t('⚠️ Not enough Life!'));
                if (s.channeled) {
                    this._stopChanneledSkill(s.id);
                }
                return;
            }
            // HP belongs to the server. This used to subtract the cost locally, but
            // the next state frame was built before the server saw the cast, so it
            // still carried the old HP and read as a phantom "+N HP" heal. The orb
            // follows the server's frame instead; the drop it brings is expected
            // (see _expectSelfHpDropUntil) so it is not drawn as damage taken.
            this._expectSelfHpDropUntil = performance.now() + 800;
        }

        // All checks passed — activate channeling if this is a channeled skill
        if (s.channeled && !isContinuous) {
            this._channeledSlot = slotNum;
            this._channeledSkillId = s.id;
            this._lastChannelTick = nowMs;
            this._channelTicks = 0;
        }

        // 6. Target resolution & Max Range enforcement (prevents casting across the whole screen)
        const canW = (this.canvas && this.canvas.width) || 800;
        const canH = (this.canvas && this.canvas.height) || 600;
        let aimNx = 1, aimNy = 0;
        if (this.player && this.player.facing) {
            const f = String(this.player.facing).toLowerCase();
            if (f === 'n' || f === 'up') { aimNx = 0; aimNy = -1; }
            else if (f === 's' || f === 'down') { aimNx = 0; aimNy = 1; }
            else if (f === 'w' || f === 'left') { aimNx = -1; aimNy = 0; }
            else if (f === 'e' || f === 'right') { aimNx = 1; aimNy = 0; }
            else if (f === 'ne' || f === 'up-right' || f === 'up_right') { aimNx = Math.SQRT1_2; aimNy = -Math.SQRT1_2; }
            else if (f === 'nw' || f === 'up-left' || f === 'up_left') { aimNx = -Math.SQRT1_2; aimNy = -Math.SQRT1_2; }
            else if (f === 'se' || f === 'down-right' || f === 'down_right') { aimNx = Math.SQRT1_2; aimNy = Math.SQRT1_2; }
            else if (f === 'sw' || f === 'down-left' || f === 'down_left') { aimNx = -Math.SQRT1_2; aimNy = Math.SQRT1_2; }
        }

        let aimAngle = Math.atan2(aimNy, aimNx);
        let targetX = px + aimNx * 55, targetY = py + aimNy * 55;

        // If mouse cursor is on the game viewport (not directly over bottom HUD bar), aim towards cursor
        const isCursorOnHud = this._cursorY != null && this._cursorY > canH - 85;
        if (this.camera && !isCursorOnHud) {
            try {
                const w = cursorToWorld(this._cursorX ?? canW / 2, this._cursorY ?? canH / 2, this.camera);
                if (w && Number.isFinite(w.x) && Number.isFinite(w.y)) {
                    targetX = w.x;
                    targetY = w.y;
                    const aim = aimVector(this._cursorX ?? canW / 2, this._cursorY ?? canH / 2, this.camera, px, py);
                    if (aim && (aim.nx !== 0 || aim.ny !== 0)) {
                        aimNx = aim.nx;
                        aimNy = aim.ny;
                        aimAngle = Math.atan2(aim.ny, aim.nx);
                    }
                }
            } catch (_) { /* malformed optional target; retain cursor aim */ }
        }

        const maxRange = Number(s.range) || (s.type === 'melee' ? 55 : (s.type === 'buff' ? 0 : 220));
        if (maxRange > 0) {
            const dx = targetX - px;
            const dy = targetY - py;
            const dist = Math.hypot(dx, dy);
            if (dist > maxRange) {
                const ratio = maxRange / dist;
                targetX = px + dx * ratio;
                targetY = py + dy * ratio;
            }
        }

        // 6. Set cooldown
        if (!s.channeled) {
            const cdSec = this._skillCooldownSec(s);
            this.skillCooldowns.set(s.id, nowMs + cdSec * 1000);
        }

        // 7. Trigger distinct skill visual effects through the Attack Effects (vfx_effects) library
        this._spawnSkillFx(s, px, py, targetX, targetY, aimAngle, channelStack, nowMs);
        const nx = Math.cos(aimAngle);
        const ny = Math.sin(aimAngle);

        // Special: Blink / Teleport movement
        if (s.id.includes('blink') || s.id.includes('teleport') || s.id.includes('shadow_step')) {
            const blinkDist = Math.min(260, Number(s.range) || 240);
            const targetBlinkX = px + nx * blinkDist;
            const targetBlinkY = py + ny * blinkDist;
            if (this.player) {
                this.player.x = targetBlinkX;
                this.player.y = targetBlinkY;
                if (this.camera) {
                    this.camera.x = targetBlinkX;
                    this.camera.y = targetBlinkY;
                }
            }
            // Flash blast at origin and destination
            addBlasts(this.blasts, [
                { x: px, y: py, radius: 45, element: 'holy' },
                { x: targetBlinkX, y: targetBlinkY, radius: 65, element: 'holy' }
            ], nowMs);
        }

        // Apply local buff effects (healing, mana restoration, stats, buff panel registration)
        if (s.type === 'buff') {
            // The ORIGINAL flavour text (lore): the generated description is for the player,
            // this guess at restore amounts was written against the old wording.
            const desc = (s.loreUk || s.descUk || '') + ' ' + (s.loreEn || s.descEn || '');
            // No local heal here (the server applies it; the state frame brings the new
            // HP and the floating "+N HP"). A guessed +25% applied locally was compared
            // against the server's still-old HP and drawn as damage taken, with a
            // self-hit animation, at the moment of healing -- and a refused cast still
            // showed a heal.

            const isManaRestore = s.id.includes('mana') || s.id.includes('evocation') || desc.includes('мана') || desc.includes('ману');
            if (isManaRestore) {
                let manaPct = 0.40;
                const pctMatch = desc.match(/(\d+)%/);
                if (pctMatch) {
                    manaPct = parseInt(pctMatch[1], 10) / 100;
                }
                const flatMatch = desc.match(/(\d+)\s*(?:MP|mana|мани)/i);
                const maxMana = this.localMaxMana || (this.player && this.player.maxMana) || 100;
                let manaAmt = Math.max(35, Math.round(maxMana * manaPct));
                if (flatMatch && !pctMatch) {
                    manaAmt = parseInt(flatMatch[1], 10);
                }
                const curMana = this.localMana != null ? this.localMana : 0;
                this.localMana = Math.min(maxMana, curMana + manaAmt);
                if (this.player) this.player.mana = this.localMana;
                this.spawnFloatingText(px, py - 25, t('+{n} MP', { n: manaAmt }), '#38bdf8', { size: 16, bold: true });
            }

            const isStaminaRestore = s.id.includes('stamina') || s.id.includes('adrenaline') || desc.toLowerCase().includes('stamina') || desc.includes('витривал');
            if (isStaminaRestore) {
                this.localStamina = Math.min(this.localMaxStamina, this.localStamina + 30);
                this.spawnFloatingText(px, py - 25, t('+30 SP'), '#fbbf24', { size: 15, bold: true });
            }

            // The buff panel is NOT filled in here. This used to invent an entry with a
            // guessed 8-45 s duration (no skill carries a `duration`), so a 30-minute
            // Mark of the Wild icon vanished after 45 s while the buff was live, and a
            // cast the server refused still showed a buff. The panel is rebuilt from the
            // server's own list every state frame -- see _syncBuffsFromServer.
        }

        if (s.channeled && channelStack > 0) {
            if (!this.activeBuffs) this.activeBuffs = new Map();
            const dmgBonusPct = Math.round(channelStack * 15);
            this.activeBuffs.set('channel_focus', {
                id: 'channel_focus',
                nameUk: `Фокус (${channelStack}/8): +${dmgBonusPct}% шкоди`,
                nameEn: t('Focus ({stack}/8): +{pct}% Damage', { stack: channelStack, pct: dmgBonusPct }),
                icon: '⚡',
                iconColor: '#38bdf8',
                startedAt: nowMs,
                durationMs: 1200,
                expiresAt: nowMs + 1200,
            });
        }

        // 8. Dispatch real skill cast to server so creatures take real damage and server deducts resources / applies buffs
        if (this.authorityClient && (s.type === 'melee' || s.type === 'magic' || s.type === 'debuff' || s.type === 'buff')) {
            this.authorityClient.sendCastSkill(s.id, targetX, targetY, nx, ny);
            noteCastSent(this, pendingCast);
            if (this.entityAnim) this.entityAnim.noteAttack('self', performance.now(), true);
        }

        // Skill cast toast
        if (!isContinuous && this.showToast) {
            this.showToast(t(s.channeled ? 'Channelling: {name} {icon} (-{cost} {type})' : 'Cast: {name} {icon} (-{cost} {type})', { name: t(s.nameEn || s.nameUk), icon: s.icon || '✨', cost, type: t(s.costType.toUpperCase()) }));
        }
    }

    setupInput(){
        if (this._inputAttached) return;
        this._inputAttached = true;

        const CODE_TO_KEY = {
            KeyW: 'w', KeyA: 'a', KeyS: 's', KeyD: 'd',
            KeyI: 'i', KeyE: 'e', KeyB: 'b', KeyG: 'g',
            KeyF: 'f', KeyM: 'm', KeyT: 't', KeyC: 'c',
            KeyR: 'r', KeyQ: 'q', KeyP: 'p', KeyK: 'k', KeyJ: 'j', Space: ' ',
            ArrowUp: 'arrowup', ArrowDown: 'arrowdown', ArrowLeft: 'arrowleft', ArrowRight: 'arrowright',
            Escape: 'escape',
        };

        const CYRILLIC_TO_KEY = {
            'й': 'q', 'ц': 'w', 'у': 'e', 'к': 'r', 'е': 't', 'н': 'y', 'г': 'u', 'ш': 'i', 'щ': 'o', 'з': 'p',
            'ф': 'a', 'і': 's', 'ы': 's', 'в': 'd', 'а': 'f', 'п': 'g', 'р': 'h', 'о': 'j', 'л': 'k', 'д': 'l',
            'я': 'z', 'ч': 'x', 'с': 'c', 'м': 'v', 'и': 'b', 'т': 'n', 'ь': 'm',
        };

        this._keydownHandler = (e) => {
            // A resumed/reconnected session can reach here with an AudioContext
            // that started suspended because initChunked ran without a fresh
            // gesture; any key is a valid user-activation to resume it.
            if (this.audio) this.audio.unlock();
            if (isEditableTarget(e.target)) return;
            // The trade window's gold field owns the keyboard while focused.
            if (this._tradeFieldKey(e)) return;
            // First: if passive search is focused, intercept all keys and do NOT register movement or trigger hotkeys
            if (this.passiveTreeOpen && this.passiveSearchFocused) {
                if (e.key === 'Escape' || e.key === 'Enter') {
                    this.passiveSearchFocused = false;
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    return;
                }
                if (e.key === 'Backspace') {
                    this.passiveSearchText = (this.passiveSearchText || '').slice(0, -1);
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    return;
                }
                if (e.key && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    this.passiveSearchText = (this.passiveSearchText || '') + e.key;
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    return;
                }
                if (typeof e.preventDefault === 'function') e.preventDefault();
                return;
            }

            // The Loot Filter window's text fields (rename, search) own the keyboard while focused.
            if (this.lootFilterOpen && this.lootUi && this.lootUi.focus) {
                if (lootFilterKey(this, e) && typeof e.preventDefault === 'function') e.preventDefault();
                return;
            }

            const key = (e.key || '').toLowerCase();
            const cyrillicMapped = CYRILLIC_TO_KEY[key];
            const codeKey = CODE_TO_KEY[e.code] || cyrillicMapped || key;
            this.keys[key] = true;
            if (cyrillicMapped) this.keys[cyrillicMapped] = true;
            if (codeKey) this.keys[codeKey] = true;
            if (this.amber && !this._deathView) {
                const v = inputVector({ [key]: true, [codeKey]: true });
                if (v.dx !== 0 || v.dy !== 0) {
                    // Auto-repeat means the key was held from before (a page that
                    // only now hears it); a new key beside a held one is a fresh press.
                    if (e.repeat) this._amberMoveLatched = true;
                    else if (this._amberMoveLatched && movementKeys(this) === this.keys) this._amberInput('move');
                }
            }
            // Alt would otherwise move focus to the browser's menu bar on release.
            if (key === 'alt' && typeof e.preventDefault === 'function') e.preventDefault();

            const isKey = (target) => {
                if (!target) return false;
                const t = String(target).toLowerCase();
                if (t === ' ' || t === 'space' || t === 'spacebar') {
                    return key === ' ' || codeKey === ' ' || e.code === 'Space';
                }
                return key === t || codeKey === t || cyrillicMapped === t || (e.code && e.code.toLowerCase() === `key${t}`);
            };

            const binds = this.keybinds || DEFAULT_KEYBINDS;
            const matchesBind = (actionKey, fallback) => {
                const bound = (binds && binds[actionKey] !== undefined) ? binds[actionKey] : (DEFAULT_KEYBINDS[actionKey] || fallback);
                return isKey(bound);
            };

            if (this._inviteKey(e, isKey)) return;

            // Hotkey registry audit claims: isKey('i') isKey('c') isKey('p') isKey('k') isKey('e') isKey('b') isKey('f') isKey('g')

            // Inventory / paper-doll toggle
            if (matchesBind('inventory', 'i') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.inventoryOpen) {
                    this.closeInventory();
                } else {
                    this.openInventory('inventory');
                }
            }

            // Character sheet (SOMET-483): C opens the inventory panel on its Character tab.
            if (matchesBind('character', 'c') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.inventoryOpen && this.inventoryTab === 'character') {
                    this.closeInventory();
                } else {
                    this.openInventory('character');
                }
            }

            // Passive tree (SOMET-476)
            if (matchesBind('passiveTree', 'p') && this.state === 'playing' && this.chunked && !e.repeat && !this.inventoryOpen && !this.shopOpen && !this.bankOpen) {
                if (this.passiveTreeOpen) { this.closePassiveTree(); return; }
                this.openPassiveTree();
                return;
            }

            // Skills panel ('k')
            if (matchesBind('skills', 'k') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.skillsOpen) { this.skillsOpen = false; }
                else { this.openSkills(); }
            }

            // Loot Filter ('l')
            if (matchesBind('lootFilter', 'l') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.lootFilterOpen) this.closeLootFilter();
                else this.openLootFilter();
            }

            // Quest Log panel ('j')
            if (matchesBind('questLog', 'j') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.questLogOpen) this.closeQuestLog();
                else this.openQuestLog();
            }

            // Build Guide ('u'): also reachable from inside the Passive Tree.
            if (matchesBind('buildGuide', 'u') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen) {
                if (this.buildGuideOpen) this.closeBuildGuide();
                else this.openBuildGuide();
                return;
            }

            // Achievements journal ('h')
            if (matchesBind('achievements', 'h') && this.state === 'playing' && this.chunked && !e.repeat && !this.shopOpen && !this.bankOpen && !this.passiveTreeOpen) {
                if (this.achievementsOpen) this.closeAchievements();
                else this.openAchievements();
            }

            // Hotbar keys (slot1..slot9)
            if (this.state === 'playing' && this.chunked && !e.repeat) {
                for (let s = 1; s <= 9; s++) {
                    if (matchesBind(`slot${s}`, `${s}`)) {
                        if (!this.skillsOpen && !this.shopOpen && !this.bankOpen && !this.tradeOpen && !this.passiveTreeOpen && !this.questLogOpen && !this.achievementsOpen && !this.buildGuideOpen && !this.lootFilterOpen) {
                            this._activateHotbarSkill(s);
                            if (typeof e.preventDefault === 'function') e.preventDefault();
                            return;
                        }
                    }
                }
            }

            if (isKey('escape')) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                console.log("Escape pressed, current state:", this.state);
                if (this.forgeOpen) {
                    this.forgeOpen = false;
                } else if (this.gemShopOpen) {
                    this.gemShopOpen = false;
                } else if (this.buildGuideOpen) {
                    this.closeBuildGuide();
                } else if (this.achievementsOpen) {
                    this.closeAchievements();
                } else if (this.lootFilterOpen) {
                    if (this.lootUi && this.lootUi.picker) { this.lootUi.picker = null; this.lootUi.focus = null; }
                    else this.closeLootFilter();
                } else if (this.questLogOpen) {
                    this.closeQuestLog();
                } else if (this.skillsOpen) {
                    this.skillsOpen = false;
                } else if (this.shopOpen) {
                    this._closeShop();
                } else if (this.bankOpen) {
                    this._closeBank();
                } else if (this.tradeOpen) {
                    this._abortTrade();
                } else if (this.passiveTreeOpen) {
                    this.closePassiveTree();
                } else if (this.inventoryOpen) {
                    this.closeInventory();
                }
            }

            // Merchant shop / Gem Merchant / Skill Trainer ('e')
            if (matchesBind('interact', 'e') && this.state === 'playing' && this.chunked && !e.repeat) {
                if (this.forgeOpen) { this.forgeOpen = false; return; }
                if (this.gemShopOpen) { this.gemShopOpen = false; return; }
                if (this.shopOpen) { this._closeShop(); return; }
                if (this.skillsOpen) { this.skillsOpen = false; return; }

                const pcx = this.player ? this.player.x + (this.player.width || 64) / 2 : 0;
                const pcy = this.player ? this.player.y + (this.player.height || 64) / 2 : 0;

                const nearQuestGiver = (Array.isArray(this.questGivers) ? this.questGivers : [])
                    .some((qg) => Math.hypot(qg.x - pcx, qg.y - pcy) <= 140);
                if (nearQuestGiver) {
                    this.openQuestLog();
                    return;
                }
                const nearSmith = (Array.isArray(this.blacksmiths) ? this.blacksmiths : [])
                    .some((bs) => Math.hypot(bs.x - pcx, bs.y - pcy) <= 140);
                if (nearSmith) {
                    this.openForge();
                    return;
                }
                const nearSkillMerchant = (Array.isArray(this.skillMerchants) ? this.skillMerchants : [])
                    .some((sm) => Math.hypot(sm.x - pcx, sm.y - pcy) <= 140);
                const nearGm = Array.isArray(this.gemMerchants) && this.gemMerchants.find(gm => Math.hypot(gm.x - pcx, gm.y - pcy) <= 140);
                if (nearSkillMerchant || nearGm) {
                    this.openGemShop();
                    return;
                }
                this._requestShop();
                return;
            }

            // Account chest (SOMET-310) ('b')
            if (matchesBind('bank', 'b') && this.state === 'playing' && this.chunked && !e.repeat) {
                if (this.bankOpen) { this._closeBank(); return; }
                if (this._otherPanelOpen('bank')) return;
                this.closeAllPanels('bank');
                this._requestBank();
                return;
            }

            // World chest (SOMET-372) ('f')
            if (matchesBind('openChest', 'f') && this.state === 'playing' && this.chunked && !e.repeat
                && !this.inventoryOpen && !this.shopOpen && !this.bankOpen && !this.tradeOpen) {
                if (this.authorityClient) this.authorityClient.sendOpenChest();
                return;
            }

            // Teleport cast. T starts it; ANY other (non-modifier) key interrupts it,
            // movement keys included. The server enforces the same rules on its
            // own (movement, damage, 2.5s clock) -- this is just the immediate
            // half of "pressing other keys cancels".
            const isModifierKey = key === 'shift' || key === 'control' || key === 'alt' || key === 'meta';
            const isTeleportKey = matchesBind('teleport', 't');
            if (this.teleportCast && !isModifierKey && !isTeleportKey) this.cancelTeleportCast();
            if (isTeleportKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat
                && this.state === 'playing' && this.chunked) {
                this.startTeleportCast();
                return;
            }

            if (matchesBind('trade', 'r') && !isTeleportKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) {
                this._startTradeInvite();
                return;
            }

            if (matchesBind('pickup', 'g') && this.state === 'playing' && this.chunked) {
                if (!e.repeat && this.authorityClient && !this.inventoryOpen && !this.bankOpen && !this.shopOpen && !this.tradeOpen) this.authorityClient.sendPickup();
            }

            // Dev: cycle the global render-mode override (none -> rect -> static -> animated).
            // Moved to Shift+M so plain M can toggle the minimap HUD (handled in Minimap.jsx).
            if (isKey('m') && e.shiftKey && this.state === 'playing' && !e.repeat) {
                const mode = this.renderSystem.cycleRenderModeOverride();
                console.log(`Render-mode override: ${mode ?? 'off (per-entity)'}`);
            }

            // Dev: toggle tile textures on/off (falls back to flat color).
            // Moved to Shift+T so plain T can open the waypoint travel popup
            if (isKey('t') && e.shiftKey && this.renderSystem && this.chunked && !e.repeat) {
                const on = this.renderSystem.toggleTileTextures();
                this._showToast(on ? t('Tile textures on') : t('Tile textures off'));
            }
        };

        this._keyupHandler = (e) => {
            const key = (e.key || '').toLowerCase();
            const cyrillicMapped = CYRILLIC_TO_KEY[key];
            const codeKey = CODE_TO_KEY[e.code] || cyrillicMapped || key;
            this.keys[key] = false;
            if (cyrillicMapped) this.keys[cyrillicMapped] = false;
            if (codeKey) this.keys[codeKey] = false;
            if (e.code) this.keys[e.code.toLowerCase()] = false;

            if (this._channeledSlot != null) {
                const binds = this.keybinds || DEFAULT_KEYBINDS;
                const bind = String(binds[`slot${this._channeledSlot}`] || `${this._channeledSlot}`).toLowerCase().trim();
                if (key === bind || codeKey === bind || cyrillicMapped === bind || key === `${this._channeledSlot}` || codeKey === `${this._channeledSlot}`) {
                    this._stopChanneledSkill();
                }
            }
        };

        // Both of these also drop a held attack (SOMET-494). A right-click or a
        // tab-away never produces the mouseup that would otherwise end the
        // hold, and a stuck auto-attack is not something a player can undo
        // without reloading -- the same reason both already clear this.keys.
        this._contextMenuHandler = (e) => {
            if (typeof e?.preventDefault === 'function') e.preventDefault();
            const mouseNames = ['mouse1', 'mouse2', 'mouse3', 'mouse4', 'mouse5', 'lmb', 'rmb', 'mmb', 'left', 'right', 'middle', 'back', 'forward'];
            for (const mn of mouseNames) {
                this.keys[mn] = false;
            }
            this._attackHeld = false;
            this._stopChanneledSkill();
            if (this.passiveTreeOpen) {
                this._handlePassivePress(this._cursorX ?? 0, this._cursorY ?? 0, true);
            }
        };

        this._blurHandler = () => {
            this.keys = {};
            this._attackHeld = false;
            this._stopChanneledSkill();
            // The release may happen where we never hear it. A drag left alive
            // would buy, sell or ground-drop on some later release.
            if (this.inventoryDrag) this.inventoryDrag = null;
            // Leaving the page leaves the gold field, which commits what was typed.
            this._commitTradeGold();
        };

        // Mouse aim (Slice 3b): track cursor canvas-px position, and on
        // left-click compute the aim vector toward it and send an attack.
        this._mouseMoveHandler = (e) => {
            const rect = this.canvas.getBoundingClientRect();
            this._cursorX = (e.clientX - rect.left) * (this.canvas.width / rect.width);
            this._cursorY = (e.clientY - rect.top) * (this.canvas.height / rect.height);
            if (this.skillDrag) {
                this.skillDrag.x = this._cursorX;
                this.skillDrag.y = this._cursorY;
                const dx = this._cursorX - this.skillDrag.startX;
                const dy = this._cursorY - this.skillDrag.startY;
                if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) this.skillDrag.armed = true;

                const slotAreas = (this.renderSystem && this.renderSystem._skillSlotHitAreas) || [];
                const slotHit = slotAreas.find((a) => this._cursorX >= a.box.x && this._cursorX <= a.box.x + a.box.w && this._cursorY >= a.box.y && this._cursorY <= a.box.y + a.box.h);
                this.skillDrag.targetSlot = slotHit ? slotHit.slot : null;
                this.skillHoverSlot = slotHit ? slotHit.slot : null;
            } else {
                const slotAreas = (this.renderSystem && this.renderSystem._skillSlotHitAreas) || [];
                const slotHit = slotAreas.find((a) => this._cursorX >= a.box.x && this._cursorX <= a.box.x + a.box.w && this._cursorY >= a.box.y && this._cursorY <= a.box.y + a.box.h);
                this.skillHoverSlot = slotHit ? slotHit.slot : null;
            }
            // Same reason as _blurHandler. `buttons` is checked because a synthetic
            // event may not carry it, and that says nothing about the button.
            if (this.inventoryDrag
                && typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
                this.inventoryDrag = null;
            }
            if (this.inventoryDrag) {
                this.inventoryDrag.x = this._cursorX;
                this.inventoryDrag.y = this._cursorY;
                const dx = this._cursorX - this.inventoryDrag.startX;
                const dy = this._cursorY - this.inventoryDrag.startY;
                if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) this.inventoryDrag.armed = true;
            }
            if (this.passiveDrag) {
                // Pan by the DELTA since the last move, not from the press
                // origin: accumulating from the origin re-applies the whole
                // offset every frame and the tree shoots off screen.
                this.passiveView = {
                    ...this.passiveView,
                    panX: this.passiveView.panX + (this._cursorX - this.passiveDrag.lastX),
                    panY: this.passiveView.panY + (this._cursorY - this.passiveDrag.lastY),
                };
                this.passiveDrag.lastX = this._cursorX;
                this.passiveDrag.lastY = this._cursorY;
                const dx = this._cursorX - this.passiveDrag.startX;
                const dy = this._cursorY - this.passiveDrag.startY;
                if (Math.hypot(dx, dy) > DRAG_THRESHOLD_PX) this.passiveDrag.moved = true;
            }
        };
        this._mouseDownHandler = (e) => {
            // See the same call in _keydownHandler: a click is also a valid
            // user-activation to resume a still-suspended AudioContext.
            if (this.audio) this.audio.unlock();
            // Any click (attack, skill, UI) interrupts a teleport cast.
            if (this.teleportCast) this.cancelTeleportCast();
            if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
            if (this.state !== 'playing' || !this.chunked || !this.authorityClient) return;
            // Locate the press by its own event and keep the tracked cursor in
            // step, so every path below (panel hit-tests and the attack aim)
            // reads the same point.
            const pt = this._canvasPoint(e);
            this._cursorX = pt.x;
            this._cursorY = pt.y;

            // The invite card's buttons take their own click; anywhere else the click is the game's.
            if (e.button === 0 && this._pressInviteCard(pt.x, pt.y)) return;

            if (this.passiveTreeOpen) {
                if (e.button === 2) {
                    if (typeof e.preventDefault === 'function') e.preventDefault();
                    this._handlePassivePress(this._cursorX ?? 0, this._cursorY ?? 0, true);
                    return;
                }
                this._handlePassivePress(this._cursorX ?? 0, this._cursorY ?? 0, false, e.shiftKey);
                return;
            }

            // The blacksmith's menu. Every click on it is spent here: the world behind it is not clicked.
            if (this.forgeOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._forgeHitAreas) || [];
                const hit = areas.find((a) => x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
                if (hit) this._onForgeHit(hit);
                return;
            }

            // Gem Shop Panel Hit Areas
            if (this.gemShopOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._gemShopHitAreas) || [];
                const hit = areas.find((a) => x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
                if (hit) {
                    if (hit.kind === 'gem_shop_close') {
                        this.gemShopOpen = false;
                        return;
                    }
                    if (hit.kind === 'gem_shop_color_filter') {
                        this.gemShopColorFilter = hit.key;
                        this.gemShopPage = 0;
                        return;
                    }
                    if (hit.kind === 'gem_shop_class_filter') {
                        this.gemShopClassFilter = hit.key;
                        this.gemShopPage = 0;
                        return;
                    }
                    if (hit.kind === 'gem_shop_page_prev') {
                        this.gemShopPage = Math.max(0, this.gemShopPage - 1);
                        return;
                    }
                    if (hit.kind === 'gem_shop_page_next') {
                        this.gemShopPage = this.gemShopPage + 1;
                        return;
                    }
                    if (hit.kind === 'gem_shop_item') {
                        this.gemShopSelectedGemId = hit.gemId;
                        return;
                    }
                    if (hit.kind === 'gem_shop_buy') {
                        // Locked / owned gems cannot be bought; say exactly what is missing.
                        if (hit.state === 'unlocked') {
                            if (this.showToast) this.showToast(t('💎 You already own {name}.', { name: t(hit.gem.nameEn || hit.gem.nameUk) }));
                            return;
                        }
                        if (hit.state === 'locked') {
                            if (this.showToast) this.showToast(`🔒 ${t(hit.gem.nameEn || hit.gem.nameUk)}: ${t(hit.message || 'requirements not met')}`);
                            return;
                        }
                        const price = hit.price || 35;
                        if ((this.gold || 0) < price) {
                            if (this.showToast) this.showToast(t('⚠️ Not enough Gold! Need 🪙 {price}', { price }));
                            return;
                        }
                        // The SERVER owns the purchase: it re-checks the merchant, the requirements
                        // and the wallet, and charges gold and records ownership in one transaction.
                        // Nothing changes here until it answers (see _onGemBought).
                        if (this.authorityClient) this.authorityClient.sendBuyGem(hit.gem.id);
                        return;
                    }
                }
                return;
            }

            // Build Guide ('U'): close, tabs, follow switch. Clicks inside never fall through.
            if (this.buildGuideOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._bgHitAreas) || [];
                const hit = areas.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
                if (hit) {
                    if (hit.kind === 'bgclose') this.closeBuildGuide();
                    else if (hit.kind === 'bgtab') { this.buildGuideTab = hit.tab; this.buildGuideScroll = 0; }
                    else if (hit.kind === 'bgvariant') this.selectBuildVariant(hit.id);
                    else if (hit.kind === 'bgfollow') this.toggleBuildFollowing();
                }
                return;
            }

            // Achievements journal ('H'): close, tabs, title selection. Clicks inside never fall through.
            if (this.achievementsOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._achHitAreas) || [];
                const hit = areas.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
                if (hit) {
                    if (hit.kind === 'achclose') {
                        this.closeAchievements();
                    } else if (hit.kind === 'achtab') {
                        this.achievementsTab = hit.tab;
                        this.achievementsScroll = 0;
                    } else if (hit.kind === 'achtitle') {
                        setActiveTitle(this.characterId, hit.title).then((active) => {
                            if (this.achievementsData) this.achievementsData = { ...this.achievementsData, activeTitle: active };
                            this.activeTitle = active;
                            this.showToast(active ? t('🏷️ Title: {title}', { title: t(active) }) : t('Title cleared'));
                        }).catch((err) => this.showToast(`❌ ${t(err.message)}`));
                    }
                }
                return;
            }

            // Loot Filter ('L'): every click inside is the window's; none falls through to the world.
            if (this.lootFilterOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._lfHitAreas) || [];
                // The LAST matching area wins: the picker's items sit over the editor fields beneath.
                let hit = null;
                for (const a of areas) if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h) hit = a;
                if (hit) lootFilterApplyHit(this, hit);
                else lootFilterBlur(this);
                return;
            }

            // Quest Log Panel ('J')
            if (this.questLogOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._questHitAreas) || [];
                const hit = areas.find((a) => x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h);
                if (hit) {
                    if (hit.kind === 'questclose') {
                        this.closeQuestLog();
                        return;
                    }
                    if (hit.kind === 'quest_toggle_track') {
                        this.trackedQuestKey = hit.questKey;
                        this._refreshQuestRoute(true);
                        this.showToast(t('📌 Tracking: {title}', { title: t(((this.allQuests || []).find((q) => q.key === hit.questKey) || {}).title || hit.questKey) }));
                        return;
                    }
                    if (hit.kind === 'quest_pick_choice') {
                        this.questPickChoices = { ...(this.questPickChoices || {}), [hit.questKey]: hit.choiceKey };
                        return;
                    }
                    if (hit.kind === 'questtab') {
                        this.questTab = hit.tab;
                        this.questLogScrollY = 0;
                        return;
                    }
                    if (hit.kind === 'selectquest') {
                        this.activeQuestKey = hit.key;
                        return;
                    }
                    if (hit.kind === 'quest_accept') {
                        const targetId = hit.questId || hit.questKey;
                        startQuest(this.characterId, targetId).then(() => {
                            this.openQuestLog();
                            if (this.showToast) this.showToast(t('⚔️ Quest accepted! Objective updated.'));
                        }).catch((err) => {
                            if (this.showToast) this.showToast(`❌ ${t(err.message)}`);
                        });
                        return;
                    }
                    if (hit.kind === 'quest_abandon') {
                        abandonQuest(this.characterId, hit.questId || hit.questKey).then(() => {
                            this.openQuestLog();
                            this.showToast(t('Quest abandoned.'));
                        }).catch((err) => this.showToast(`❌ ${t(err.message)}`));
                        return;
                    }
                    if (hit.kind === 'quest_complete') {
                        const targetId = hit.questId || hit.questKey;
                        completeQuest(this.characterId, targetId, null, hit.choiceKey || null).then((res) => {
                            if (res && res.rewards) {
                                const r = res.rewards;
                                if (r.gold != null && this.gold != null) this.gold += r.gold;
                                if (this.progression) {
                                    if (r.exp != null) this.progression.experience = (this.progression.experience || 0) + r.exp;
                                    if (r.passive_points != null) this.progression.passivePoints = (this.progression.passivePoints || 0) + r.passive_points;
                                    if (r.newLevel != null) this.progression.level = r.newLevel;
                                }
                                let rewardMsg = t('🎉 Quest completed!');
                                if (r.gold) rewardMsg += ' ' + t('+{n}g', { n: r.gold });
                                if (r.exp) rewardMsg += ' ' + t('+{n} EXP', { n: r.exp });
                                if (r.passive_points) rewardMsg += ' ' + t('+{n} Pt', { n: r.passive_points });
                                if (r.reputation && r.reputation.points) rewardMsg += ' ' + t('+{n} standing', { n: r.reputation.points });
                                if (res.itemDelivered === false && r.item) rewardMsg += ' ' + t('(item {item}: delivered at next join)', { item: t(r.item) });
                                else if (r.item) rewardMsg += ` +${t(r.item)}`;
                                if (this.showToast) this.showToast(rewardMsg);
                            } else {
                                if (this.showToast) this.showToast(t('🎉 Quest completed! Rewards collected!'));
                            }
                            // The server paid XP / passive points straight to the
                            // database; re-read the bundle so the HUD and sheet agree.
                            this._refreshProgressionBundle();
                            this.openQuestLog();
                        }).catch((err) => {
                            if (this.showToast) this.showToast(`❌ ${t(err.message)}`);
                        });
                        return;
                    }
                    if (hit.kind === 'quest_choice_city' || hit.kind === 'quest_choice_surge') {
                        const choice = hit.kind === 'quest_choice_city' ? 'city_restoration' : 'elemental_surge';
                        const targetId = hit.questId || hit.questKey;
                        completeQuest(this.characterId, targetId, choice).then((res) => {
                            if (res && res.rewards) {
                                const r = res.rewards;
                                if (r.gold != null && this.gold != null) this.gold += r.gold;
                                if (this.progression) {
                                    if (r.exp != null) this.progression.experience = (this.progression.experience || 0) + r.exp;
                                    if (r.passive_points != null) this.progression.passivePoints = (this.progression.passivePoints || 0) + r.passive_points;
                                    if (r.newLevel != null) this.progression.level = r.newLevel;
                                }
                            }
                            this.legacyChoice = choice;
                            if (this.progression) this.progression.legacyChoice = choice;
                            this.openQuestLog();
                            const desc = choice === 'city_restoration' ? t('🏛️ City Restoration (-15% prices)') : t('⚡ Elemental Surge (+15% MF / +20% Gold)');
                            if (this.showToast) this.showToast(t('👑 Permanent Legacy Chosen: {desc}!', { desc }));
                        }).catch((err) => {
                            if (this.showToast) this.showToast(`❌ ${t(err.message)}`);
                        });
                        return;
                    }
                }
                return;
            }

            // Skills Panel (Skill Gem Sockets 1-9 & Inventory Gems Board)
            if (this.skillsOpen) {
                const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
                const areas = (this.renderSystem && this.renderSystem._skillsHitAreas) || [];

                // 0. Level-up button on a skill
                const upgradeHit = areas.find((a) => a.kind === 'skills_upgrade' && x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
                if (upgradeHit) { this._onSkillUpgradeClick(upgradeHit.skillId); return; }

                const hit = areas.find((a) => x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
                if (hit) {
                    if (hit.kind === 'skills_close') {
                        this.skillsOpen = false;
                        return;
                    }
                    if (hit.kind === 'skills_tab') {
                        this.skillsTab = hit.key;
                        this.skillsPage = 0;
                        return;
                    }
                    if (hit.kind === 'skills_unsocket') {
                        this.hotbarSkills.delete(hit.slot);
                        this.saveHotbar();
                        if (this.showToast) this.showToast(t('💎 Unsocketed Gem from Slot {slot}', { slot: hit.slot }));
                        return;
                    }
                    if (hit.kind === 'skills_quick_socket') {
                        this.hotbarSkills.set(hit.slot, hit.gem);
                        this.saveHotbar();
                        if (this.showToast) this.showToast(t('💎 Socketed: {name} -> Slot {slot}', { name: t(hit.gem.nameEn || hit.gem.nameUk), slot: hit.slot }));
                        return;
                    }
                    if (hit.kind === 'skills_socket_target') {
                        if (this.selectedSkillId) {
                            const gem = getSkillById(this.selectedSkillId) || (this.ownedGems && this.ownedGems.get(this.selectedSkillId));
                            if (gem) {
                                this.hotbarSkills.set(hit.slot, gem);
                                this.saveHotbar();
                                if (this.showToast) this.showToast(t('💎 Socketed: {name} -> Slot {slot}', { name: t(gem.nameEn || gem.nameUk), slot: hit.slot }));
                            }
                        }
                        return;
                    }
                    if (hit.kind === 'skills_page_prev') {
                        this.skillsPage = Math.max(0, this.skillsPage - 1);
                        return;
                    }
                    if (hit.kind === 'skills_page_next') {
                        this.skillsPage = this.skillsPage + 1;
                        return;
                    }
                    if (hit.kind === 'skills_item') {
                        if (hit.isOwned === false) {
                            if (this.showToast) this.showToast(t('⚠️ You do not own this Skill Gem! Buy it from the Gem Merchant in town (🪙 35g).'));
                            return;
                        }
                        this.selectedSkillId = hit.skillId;
                        const unlocked = (this.unlockedSkills && this.unlockedSkills.has(hit.skillId));
                        if (!unlocked) {
                            const price = getSkillPrice(hit.skill);
                            if (this.showToast) this.showToast(t('🔒 Buy this skill from the Skill Trainer first for {price}g!', { price: price.toLocaleString() }));
                            return;
                        }
                        this.skillDrag = {
                            skillId: hit.skillId,
                            skill: hit.skill,
                            x, y, startX: x, startY: y,
                            armed: false,
                        };
                        return;
                    }
                }
            }

            // Hotbar Slot Hit Areas
            const slotAreas = (this.renderSystem && this.renderSystem._skillSlotHitAreas) || [];
            const x = this._cursorX ?? 0, y = this._cursorY ?? 0;
            const slotHit = slotAreas.find((a) => x >= a.box.x && x <= a.box.x + a.box.w && y >= a.box.y && y <= a.box.y + a.box.h);
            if (slotHit) {
                if (e.button === 2) {
                    this.hotbarSkills.delete(slotHit.slot);
                    this.saveHotbar();
                    if (this.showToast) this.showToast(t('Slot {slot} cleared', { slot: slotHit.slot }));
                    return;
                }
                if (!this.skillsOpen) {
                    this._activateHotbarSkill(slotHit.slot);
                }
                return;
            }

            const mouseNames = getMouseKeyNames(e.button);
            if (e.button !== 0) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof e.stopPropagation === 'function') e.stopPropagation();
            }
            for (const mn of mouseNames) {
                this.keys[mn] = true;
            }

            const binds = this.keybinds || DEFAULT_KEYBINDS;
            const matchesThisMouse = (actionKey, fallback) => {
                const bound = (binds && binds[actionKey] !== undefined) ? binds[actionKey] : (DEFAULT_KEYBINDS[actionKey] || fallback);
                return matchesMouseKey(bound, e.button);
            };

            // 1. Check hotbar slot mouse bindings (slots 1..9)
            // LMB (e.button === 0) is dedicated to standard weapon attack / world interaction.
            // RMB / MMB / Extra mouse buttons (buttons 1..5) trigger assigned hotbar skills.
            if (e.button !== 0) {
                for (let slot = 1; slot <= 9; slot++) {
                    if (matchesThisMouse(`slot${slot}`, `${slot}`)) {
                        if (!this.skillsOpen && !this.shopOpen && !this.bankOpen && !this.tradeOpen && !this.passiveTreeOpen && !this.inventoryOpen && !this.gemShopOpen && !this.lootFilterOpen) {
                            if (typeof e.preventDefault === 'function') e.preventDefault();
                            this._activateHotbarSkill(slot);
                            return;
                        }
                    }
                }
            }

            // 2. Check UI/Action mouse bindings
            if (matchesThisMouse('inventory', 'i')) {
                if (this.inventoryOpen && this.inventoryTab === 'inventory') this.closeInventory();
                else this.openInventory('inventory');
                return;
            }
            if (matchesThisMouse('character', 'c')) {
                if (this.inventoryOpen && this.inventoryTab === 'character') {
                    this.closeInventory();
                } else {
                    this.openInventory('character');
                }
                return;
            }
            if (matchesThisMouse('passiveTree', 'p')) {
                if (this.passiveTreeOpen) this.closePassiveTree();
                else this.openPassiveTree();
                return;
            }
            if (matchesThisMouse('skills', 'k')) {
                if (this.skillsOpen) this.skillsOpen = false;
                else this.openSkills();
                return;
            }
            if (matchesThisMouse('questLog', 'j')) {
                if (this.questLogOpen) this.closeQuestLog();
                else this.openQuestLog();
                return;
            }
            if (matchesThisMouse('interact', 'e')) {
                if (this.gemShopOpen) { this.gemShopOpen = false; return; }
                if (this.shopOpen) { this._closeShop(); return; }
                if (this.skillsOpen) { this.skillsOpen = false; return; }
                const pcx = this.player ? this.player.x + (this.player.width || 64) / 2 : 0;
                const pcy = this.player ? this.player.y + (this.player.height || 64) / 2 : 0;
                const nearSkillMerchant = (Array.isArray(this.skillMerchants) ? this.skillMerchants : []).some((sm) => Math.hypot(sm.x - pcx, sm.y - pcy) <= 140);
                const nearGm = Array.isArray(this.gemMerchants) && this.gemMerchants.find(gm => Math.hypot(gm.x - pcx, gm.y - pcy) <= 140);
                if (nearSkillMerchant || nearGm) {
                    this.openGemShop();
                    return;
                }
                this._requestShop();
                return;
            }
            if (matchesThisMouse('bank', 'b')) {
                if (this.bankOpen) { this._closeBank(); return; }
                if (this._otherPanelOpen('bank')) return;
                this.closeAllPanels('bank');
                this._requestBank();
                return;
            }
            if (matchesThisMouse('openChest', 'f') && !this.inventoryOpen && !this.shopOpen && !this.bankOpen && !this.tradeOpen) {
                if (this.authorityClient) this.authorityClient.sendOpenChest();
                return;
            }
            if (matchesThisMouse('trade', 'r')) {
                this._startTradeInvite();
                return;
            }
            if (matchesThisMouse('pickup', 'g') && !this.inventoryOpen && !this.bankOpen && !this.shopOpen && !this.tradeOpen) {
                if (this.authorityClient) this.authorityClient.sendPickup();
                return;
            }

            if (e.button !== 0) return;

            // While a panel is open, clicks hit-test it and must NOT also
            // fire an attack. Checked on the flags, not _pairedKind(): a window
            // still waiting for its frame eats the click too.
            const quick = Boolean(e.ctrlKey || e.metaKey);
            if (this.shopOpen || this.bankOpen || this.tradeOpen) {
                this._handlePairedPress(x, y, quick);
                return;
            }
            if (this.inventoryOpen) {
                this._handleInventoryPress(x, y, quick);
                return;
            }
            // SOMET-493 -- clicking an entity PINS its inspect card, so the
            // card can be read without holding the mouse perfectly still. This
            // is deliberately additive and never consumes the click: the same
            // press still opens a merchant or swings the weapon below. It sits
            // after the panel branches above (which all return) because a
            // click on an open panel is not a click on the world.
            //
            // `_inspectHoverKey` is what the LAST rendered frame decided was
            // under the cursor, not a fresh hit-test: re-testing here would
            // need its own copy of the drawables list and could disagree with
            // what the player actually saw.
            if (this.inspectEnabled) {
                const key = this.renderSystem ? this.renderSystem._inspectHoverKey : null;
                // Clicking empty ground clears the pin -- that is how a player
                // dismisses a card without waiting it out.
                this._inspectPinnedKey = key;
                this._inspectPinnedUntil = key ? performance.now() + INSPECT_PIN_MS : 0;
            }

            const pcx = this.player.x + this.player.width / 2;
            const pcy = this.player.y + this.player.height / 2;
            const w = this.camera ? cursorToWorld(this._cursorX ?? this.canvas.width / 2, this._cursorY ?? this.canvas.height / 2, this.camera) : { x: pcx, y: pcy };

            // Left-click interact with markers (Slice 4b) -- highest priority
            // after open panels: if a click lands on a merchant or bank marker
            // within the interaction radius, open it and do not also swing.
            if (this.authorityClient) {
                const MARKER_CLICK_R = 50;
                const INTERACT_CLICK_R = 110;
                const pointedAt = (t) => Math.hypot(t.x - w.x, t.y - w.y) <= MARKER_CLICK_R
                    && Math.hypot(t.x - pcx, t.y - pcy) <= INTERACT_CLICK_R;
                for (const qg of (Array.isArray(this.questGivers) ? this.questGivers : [])) {
                    if (pointedAt(qg)) { this.openQuestLog(); return; }
                }
                for (const sm of (Array.isArray(this.skillMerchants) ? this.skillMerchants : [])) {
                    if (pointedAt(sm)) { this._showGemShop(); this.skillsOpen = false; return; }
                }
                for (const bs of (Array.isArray(this.blacksmiths) ? this.blacksmiths : [])) {
                    if (pointedAt(bs)) { this.openForge(); return; }
                }
                for (const gm of (Array.isArray(this.gemMerchants) ? this.gemMerchants : [])) {
                    if (pointedAt(gm)) { this._showGemShop(); this.skillsOpen = false; return; }
                }
                for (const m of (Array.isArray(this.merchants) ? this.merchants : [])) {
                    if (pointedAt(m)) { this._requestShop(); return; }
                }
                for (const b of (Array.isArray(this.banks) ? this.banks : [])) {
                    if (pointedAt(b)) { this._requestBank(); return; }
                }
                for (const c of (Array.isArray(this.worldChests) ? this.worldChests : [])) {
                    if (pointedAt(c)) { this.authorityClient.sendOpenChest(); return; }
                }
            }

            // SOMET-494: reaching here means the press was NOT spent on a
            // panel, a merchant, a bank or a chest -- every one of those
            // returned above. So this is the one place a press becomes an
            // attack, and therefore the one place a hold may start.
            this._attackHeld = true;
            this._sendAttackAtCursor();
        };

        // SOMET-494. Releasing over the HUD, the sidebar or outside the window
        // never fires the canvas's own mouseup, so the hold would survive a
        // release the player has already made. Registered on `window` for that
        // reason and kept deliberately separate from _mouseUpHandler below,
        // which owns inventory-drag resolution and must stay canvas-scoped.
        this._windowMouseUpHandler = (e) => {
            if (e.button === 0) this._attackHeld = false;
            // Runs after the canvas handler. A drag still alive here was
            // released off the canvas, which sends nothing: end it, or a later
            // release on the canvas would resolve it as a sale, a purchase or a drop.
            if (e.button === 0 && this.inventoryDrag) this.inventoryDrag = null;
            const mouseNames = getMouseKeyNames(e.button);
            for (const mn of mouseNames) {
                this.keys[mn] = false;
            }
            if (this._channeledSlot != null) {
                const binds = this.keybinds || DEFAULT_KEYBINDS;
                const bound = String(binds[`slot${this._channeledSlot}`] || `${this._channeledSlot}`).toLowerCase().trim();
                if (matchesMouseKey(bound, e.button)) {
                    this._stopChanneledSkill();
                }
            }
        };

        this._mouseUpHandler = (e) => {
            const mouseNames = getMouseKeyNames(e.button);
            for (const mn of mouseNames) {
                this.keys[mn] = false;
            }
            if (this._channeledSlot != null) {
                const binds = this.keybinds || DEFAULT_KEYBINDS;
                const bound = String(binds[`slot${this._channeledSlot}`] || `${this._channeledSlot}`).toLowerCase().trim();
                if (matchesMouseKey(bound, e.button)) {
                    this._stopChanneledSkill();
                }
            }
            if (e.button !== 0) return;
            if (this.skillDrag) {
                const sDrag = this.skillDrag;
                this.skillDrag = null;
                const pt = this._canvasPoint(e);

                const slotAreas = (this.renderSystem && this.renderSystem._skillSlotHitAreas) || [];
                const hit = slotAreas.find((a) => pt.x >= a.box.x && pt.x <= a.box.x + a.box.w && pt.y >= a.box.y && pt.y <= a.box.y + a.box.h);

                const skillAreas = (this.renderSystem && this.renderSystem._skillsHitAreas) || [];
                const socketHit = skillAreas.find((a) => a.kind === 'skills_socket_target' && pt.x >= a.box.x && pt.x <= a.box.x + a.box.w && pt.y >= a.box.y && pt.y <= a.box.y + a.box.h);

                const targetSlot = sDrag.targetSlot || (socketHit ? socketHit.slot : (hit ? hit.slot : null));
                if (targetSlot) {
                    const s = sDrag.skill || getSkillById(sDrag.skillId) || (this.ownedGems && this.ownedGems.get(sDrag.skillId));
                    if (s) {
                        const unlocked = (this.unlockedSkills && this.unlockedSkills.has(s.id));
                        if (!unlocked) {
                            if (this.showToast) this.showToast(t('🔒 Skill is locked! Buy it from Skill Trainer first.'));
                            return;
                        }
                        this.hotbarSkills.set(targetSlot, s);
                        this.saveHotbar();
                        if (this.showToast) this.showToast(t('💎 Socketed: {name} -> Slot {slot}', { name: t(s.nameEn || s.nameUk), slot: targetSlot }));
                    }
                }
                return;
            }
            if (this.passiveDrag) {
                const pan = this.passiveDrag;
                this.passiveDrag = null;
                // It travelled: that was a pan, not a click on a node.
                if (pan.moved) return;
                // The panel closed while the button was down (Escape, a world
                // change): there is no layout left to resolve against.
                if (!this.passiveTreeOpen) return;
                this._handlePassiveClick(pan.startX, pan.startY, Boolean(pan.shiftKey || (e && e.shiftKey)));
                return;
            }
            const drag = this.inventoryDrag;
            if (!drag) return;
            this.inventoryDrag = null;
            // The panel closed while the button was down (Escape, a world
            // change), or a different window now sits where the gesture began:
            // there is nothing on screen it can honestly resolve against, so
            // it is simply dropped.
            if (!this._inventoryVisible()) return;
            const pairedWith = this._pairedKind();
            if (drag.pairedWith !== pairedWith) return;
            const { x, y } = this._canvasPoint(e);

            if (!drag.armed) {
                // Never travelled: on the inventory this was a click all along;
                // a window item only ever moves by being dragged.
                if (drag.from.kind === 'item' || drag.from.kind === 'slot') {
                    this._handleInventoryClick(drag.startX, drag.startY);
                }
                return;
            }
            if (pairedWith !== null) {
                this._resolvePairedRelease(drag, { x, y });
                return;
            }
            const layout = this.renderSystem && this.renderSystem._invLayout;
            if (!layout || !this.authorityClient) return;
            const r = resolveDrop(layout, drag, { x, y }, this.inventory);
            if (r.action === 'equip') {
                this.authorityClient.sendEquip(r.itemId, r.slot);
                this.inventorySelectedItemId = null;
            } else if (r.action === 'unequip') {
                this.authorityClient.sendUnequip(r.slot);
            } else if (r.action === 'drop') {
                this.authorityClient.sendDrop(r.itemId);
                this.inventorySelectedItemId = null;
            } else if (r.action === 'socket') {
                if (!this.tradeOpen) this.authorityClient.sendSocket(r.stoneId, r.hostId);
            } else if (r.action === 'none' && r.reason) {
                if (this.showToast) this.showToast(t(r.reason));
            }
        };

        this._handleKeyDown = (e) => this._keydownHandler(e);
        this._handleMouseDown = (e) => this._mouseDownHandler(e);
        this._handleMouseUp = (e) => this._mouseUpHandler(e);

        // SOMET-476. `passive: false` because the handler calls
        // preventDefault -- without it the browser scrolls the page behind the
        // canvas while the player is zooming the tree.
        this._wheelHandler = (e) => {
            if (this.passiveTreeOpen) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                const pt = this._canvasPoint(e);
                const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
                this.passiveView = zoomAbout(
                    this.passiveView, pt.x, pt.y, clampZoom(this.passiveView.zoom * factor),
                );
                return;
            }
            if (this.buildGuideOpen) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                const delta = e.deltaY < 0 ? -51 : 51;
                const maxScroll = (this.renderSystem && this.renderSystem._bgLayout && this.renderSystem._bgLayout.maxScroll) || 0;
                this.buildGuideScroll = Math.max(0, Math.min(maxScroll, (this.buildGuideScroll || 0) + delta));
                return;
            }
            if (this.lootFilterOpen) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                lootFilterWheel(this, this.renderSystem && this.renderSystem._lfLayout, this._cursorX ?? 0, this._cursorY ?? 0, e.deltaY);
                return;
            }
            if (this.achievementsOpen) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                const delta = e.deltaY < 0 ? -40 : 40;
                const maxScroll = (this.renderSystem && this.renderSystem._achLayout && this.renderSystem._achLayout.maxScroll) || 0;
                this.achievementsScroll = Math.max(0, Math.min(maxScroll, (this.achievementsScroll || 0) + delta));
                return;
            }
            if (this.questLogOpen) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                const delta = e.deltaY < 0 ? -40 : 40;
                this.questLogScrollY = Math.max(0, (this.questLogScrollY || 0) + delta);
                return;
            }
        };

        this._auxClickHandler = (e) => {
            if (this.state === 'playing' && this.chunked) {
                if (typeof e.preventDefault === 'function') e.preventDefault();
                if (typeof e.stopPropagation === 'function') e.stopPropagation();
            }
        };

        if (typeof window !== 'undefined') {
            window.addEventListener('keydown', this._keydownHandler);
            window.addEventListener('keyup', this._keyupHandler);
            window.addEventListener('contextmenu', this._contextMenuHandler);
            window.addEventListener('blur', this._blurHandler);
            window.addEventListener('mouseup', this._windowMouseUpHandler);
            window.addEventListener('auxclick', this._auxClickHandler);
        }
        if (this.canvas && typeof this.canvas.addEventListener === 'function') {
            this.canvas.addEventListener('mousemove', this._mouseMoveHandler);
            this.canvas.addEventListener('mousedown', this._mouseDownHandler);
            this.canvas.addEventListener('mouseup', this._mouseUpHandler);
            this.canvas.addEventListener('auxclick', this._auxClickHandler);
            this.canvas.addEventListener('wheel', this._wheelHandler, { passive: false });
        }
    }

    startGame(){
        this.setState('playing');
        this.player.reset();
        this.lastTime = performance.now();
    }

    pause(){
        this.setState('paused');
    }

    resume(){
        this.setState('playing');
    }

    returnToMenu(){
        this.setState('menu');
    }

    // The box the canvas has to fit inside. Its own parent element -- NOT the
    // window: the canvas is a child of GameShell's content area, which is the
    // window minus the sidebar and the header, and it clips what overflows.
    // See canvasFit.js for the failure this measurement is fixing (SOMET-489).
    _canvasContainerBox(){
        const parent = this.canvas ? this.canvas.parentElement : null;
        if (parent && typeof parent.getBoundingClientRect === 'function') {
            const rect = parent.getBoundingClientRect();
            // Returned even when it measures zero (a hidden container, or one
            // read before first layout). resizeCanvas() then leaves the last
            // good box alone -- falling back to the window HERE would restore
            // the very overflow this method exists to prevent, at exactly the
            // moment the container cannot contradict it.
            return { width: rect.width, height: rect.height };
        }
        // No parent at all: a detached canvas (unit tests, or a node not yet
        // inserted). The viewport is then the only box on offer.
        return { width: window.innerWidth, height: window.innerHeight };
    }

    // A window `resize` is not the only thing that changes the box: the
    // sidebar, the fullscreen transition and any panel around the canvas
    // resize the container while the window stands still. Observing the
    // container covers both, so this is the primary signal and the window
    // listener is only the fallback for browsers without ResizeObserver.
    // Re-attached from resizeCanvas() whenever the canvas is rebound to a new
    // node (bindGameCanvas), so the observer can never be left watching the
    // previous parent.
    _observeCanvasContainer(){
        const parent = this.canvas ? this.canvas.parentElement : null;
        if (parent === this._observedContainer) return;
        if (this._containerObserver) {
            this._containerObserver.disconnect();
            this._containerObserver = null;
        }
        this._observedContainer = parent || null;
        if (!parent || typeof ResizeObserver === 'undefined') return;
        this._containerObserver = new ResizeObserver(() => this.resizeCanvas());
        this._containerObserver.observe(parent);
    }

    _disconnectCanvasContainerObserver(){
        if (this._containerObserver) {
            this._containerObserver.disconnect();
            this._containerObserver = null;
        }
        this._observedContainer = null;
    }

    resizeCanvas(){
        if (!this.canvas) return;
        this._observeCanvasContainer();

        const box = this._canvasContainerBox();
        const fit = fitCanvasBox(box.width, box.height);
        // A container measured at zero (hidden, or pre-layout) would otherwise
        // collapse the element to 0x0 with nothing to resize it back.
        if (fit.width <= 0 || fit.height <= 0) return;

        // Guarded because assigning to width/height resets the backing store
        // AND the 2d context state, and this now runs on every container
        // resize rather than only on a window one.
        if (this.canvas.width !== GAME_WIDTH) this.canvas.width = GAME_WIDTH;
        if (this.canvas.height !== GAME_HEIGHT) this.canvas.height = GAME_HEIGHT;

        // Centred by absolute offsets inside the (position:relative) content
        // area rather than by a margin: a margin box is part of the flow the
        // container clips, which is what overflowed before.
        this.canvas.style.position = 'absolute';
        this.canvas.style.left = `${fit.left}px`;
        this.canvas.style.top = `${fit.top}px`;
        this.canvas.style.margin = '0';
        this.canvas.style.width = `${fit.width}px`;
        this.canvas.style.height = `${fit.height}px`;
    }

    getWorldBossStatus() {
        if (!this.worldBossStatus) return null;
        if (this.worldBossStatus.state === 'active' && this.creatures && this.creatures.all) {
            const bossCreature = findWorldBossCreature(this.creatures.all(), this.worldBossStatus);
            if (bossCreature) {
                const curHp = bossCreature.hp !== undefined ? bossCreature.hp : this.worldBossStatus.currentHp;
                if (curHp <= 0) {
                    return null;
                }
                return {
                    ...this.worldBossStatus,
                    currentHp: curHp,
                    maxHp: bossCreature.maxHp || this.worldBossStatus.maxHp,
                };
            }
        }
        if (this.worldBossStatus.state === 'active' && this.worldBossStatus.currentHp <= 0) {
            return null;
        }
        return worldBossCountdown(this.worldBossStatus, performance.now());
    }

    setOnWorldBossStatusChange(cb) {
        this._onWorldBossStatusChange = cb;
    }

    // The in-game admin menu: character grants (gold, level, xp, passive points, restore,
    // an item). Admin only on the server; the answer arrives through setOnAdminResult.
    debugAdmin(action, opts = {}) {
        if (this.authorityClient && this.authorityClient._send) {
            this.authorityClient._send({ type: 'debugAdmin', action, ...opts });
            return true;
        }
        return false;
    }

    setOnAdminResult(cb) {
        this._onAdminResult = cb;
    }

    // The admin menu's lock. op: 'status' | 'unlock' (with the code) | 'lock'. The answer is the
    // `adminGate` frame, kept in this.adminGate and handed to setOnAdminGate's callback.
    adminGateRequest(op = 'status', code = undefined) {
        if (this.authorityClient && this.authorityClient._send) {
            this.authorityClient._send({ type: 'adminGate', op, ...(code !== undefined ? { code } : {}) });
            return true;
        }
        return false;
    }

    // Several React panels listen (the admin menu's visibility, the Settings code box), so this is
    // a listener set, not one callback. Returns the unsubscribe; a known state is delivered at once.
    onAdminGateChange(cb) {
        if (typeof cb !== 'function') return () => {};
        if (!this._adminGateListeners) this._adminGateListeners = new Set();
        this._adminGateListeners.add(cb);
        if (this.adminGate) cb(this.adminGate);
        return () => this._adminGateListeners.delete(cb);
    }

    debugWorldBoss(action, opts = {}) {
        if (this.authorityClient && this.authorityClient._send) {
            this.authorityClient._send({
                type: 'debugWorldBoss',
                action,
                ...opts,
            });
        }
    }
}
