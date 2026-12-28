import { layoutInviteCard, drawInviteCard } from "./tradeInvite.js";
import { GAME_WIDTH, GAME_HEIGHT, ISO_TILE_H, ISO_TILE_W, MAP_TILE_SIZE } from "../core/constants.js";
import { worldToScreen, depthKey } from "../core/iso.js";
import { monumentHides, MONUMENT_REVEAL_ALPHA } from "./monumentReveal.js";
import { compareDrawables, drawWallDrawable, wallAlpha, wallNeighbours, wallRenderPlan, drawWallFloor, BLOCK_WALL_TILES } from "./wallRenderer.js";
import { drawLandmarks, landmarkColor } from "./landmarkRenderer.js";
import { pointArtDef, pointBodyRef, pointStateTreatment, planLandmarkBodies } from "./pointArt.js";
import { drawPlaceholder } from "./placeholderSprite.js";
import { frameRect, staticFrameKey, animatedFrameKey, facingToDir, tileFrameKey, resolveTileVisual, stateFrameKey } from "./spriteAtlas.js";
import { walkAnchorTable, walkAnchorFor } from "./walkAnchor.js";
import { TileDiamondCache, TILE_DIAMOND_PAD } from "./tileTexture.js";
import { createTextLabelCache, drawCachedLabel } from "./textLabelCache.js";
import { t, getLang } from "../i18n/i18n.js";
import { ALL_ANIMATIONS_ON } from "../core/animationPrefs.js";
// domCanvasFactory lives in minimapTerrainLayer because that is where the
// first offscreen-canvas cache needed it; it is a plain DOM helper with
// nothing minimap-specific about it, and duplicating it here to avoid the
// odd-looking import would be the worse trade.
import { domCanvasFactory } from "./minimapTerrainLayer.js";
import { chunkTileCells, tileCullBox, maxWallHeight } from "../core/chunkTiles.js";
import { layoutInventory, drawInventory } from "./inventoryPanel.js";
import { layoutTradeWindow, drawTradeWindow } from "./tradeWindow.js";
import { layoutChestWindow, layoutMerchantWindow, drawItemWindow, drawPairedOverlay, INVENTORY_X } from "./storageWindows.js";
import { resolvePairedDrop } from "./pairedDrop.js";
import { layoutPassiveTree, drawPassiveTree } from "./passiveTreePanel.js";
import { layoutBuildGuide, drawBuildGuide } from "./buildGuidePanel.js";
import { layoutSkillsPanel, drawSkillsPanel } from "./skillsPanel.js";
import { layoutGemShopPanel, drawGemShopPanel } from "./gemShopPanel.js";
import { layoutForgePanel, drawForgePanel } from "./forgePanel.js";
import { layoutQuestLog, drawQuestLog } from "./questLogPanel.js";
import { layoutAchievementsPanel, drawAchievementsPanel } from "./achievementsPanel.js";
import { layoutLootFilterPanel, drawLootFilterPanel } from "./lootFilterPanel.js";
import { drawQuestTracker } from "./questTracker.js";
import { drawDpsMeter } from "./dpsMeterPanel.js";
import { drawSynergyFlash } from "./synergyFlash.js";
import { synergyLines } from "./synergyText.js";
import { isTrainingDummy, drawTrainingDummy } from "./trainingDummyArt.js";
import { damageLine, scalesWithLine } from "./skillDamageLine.js";
import { drawWeaponGlow, handOffset } from "./weaponGlow.js";
import { chestView } from "../core/worldChests.js";
import { isTransformationSkill, getRequiredForm, resolveSkillDamage, skillDescription, checkGemRequirements, getWeaponRequirementName } from "../core/skillsData.js";
import {
  blastProgress, blastScreenRadiusX, elementColor, auraRingGeometry,
} from "../core/blasts.js";
import {
  effectProgress, effectAlpha, isoArcAngle, effectSeed, hash01,
  spriteKey, spriteFrameCount, spriteFrameAt, spriteSourceRect, spriteWorldSize, spriteLayout,
  spriteFrameAtTime, spriteStretches, skillVisualSuppressed,
} from "../core/vfx.js";
import { hazardsAt, markProgress } from "../core/worldHazards.js";
import { anchorY } from "../core/attackAnchor.js";
import { elementTint } from "../core/elements.js";
import { normalizeEffects, effectColor } from "../core/statusEffects.js";
import {
  amberSheetFor, countdownText, fadeAlpha, amberRemainingMs,
  orbitBuffer, orbitPoints, amberOrbitPhase,
} from "../core/amber.js";
import { needsUnspin, unspinAngle, drawUnspunCell } from "../core/unspin.js";
import {
  canvasToCameraPoint, pickDrawable, targetKey, describeTarget, layoutCard,
  drawableScreenRect, CARD,
} from "./inspect.js";
import { rarityGlowColor, rarityColor, withAlpha } from "../core/rarityColors.js";
import { verdictFor } from "../core/lootFilter.js";
import { appearanceDrawScale } from "../core/characterAppearance.js";
import { artIcon, drawIconFit } from "./gameArt.js";
import { swayShear, swayPhaseSeed, SWAY_AMPLITUDE } from "./sway.js";
import { boxDir, isBoxManifest, frameKeyFor, actionTimings, pickAction, DEFAULT_FPS } from "./sheetActions.js";
import { corpseAt } from "./corpses.js";
import { shineBand, shineGeometry, SHINE_ALPHA } from "./shine.js";
import { driftX, driftY } from "./drift.js";
import { TRAP_STYLE } from "../core/worldTraps.js";
import { bossDrawSize } from "../core/bossDrawSize.js";
import { windAlpha } from "../core/sprintWind.js";
import { visibleBuffs, mainBuffId, buffOpacity, groundRadius, bodyScale } from "../core/buffAuras.js";

// Read once from the layout module rather than restated, so the painter and
// the layout can never disagree about where the card's left edge is.
const CARD_PAD_X = CARD.padX;
const CARD_BAR_LABEL = CARD.barLabelSize;

// Mirrors PICKUP_RADIUS in backend/src/authority/groundItems.js — used here
// only to decide when a ground item's name label is shown (i.e. when the
// player is actually close enough to loot it). Keep the two in sync, or the
// label will appear at a different range than looting actually works.
const PICKUP_RADIUS = 80;

// SOMET-372: how close (world px) the player must be for a chest to show its
// "[f] open" hint. Approximates the authority's own INTERACT_RADIUS (120) and
// is deliberately a SEPARATE, slightly tighter number rather than an imported
// copy of it: this one decides whether a hint is drawn, the server one decides
// whether the chest opens. Being a little conservative here means the hint
// never appears for a press the server would refuse.
const WORLD_CHEST_PROMPT_R = 110;

// SOMET-445. The level tag's full visual identity, in one place: it is both
// what gets drawn and what the label cache keys on, so the two cannot drift.
// Stroke-then-fill because the tag sits over arbitrary terrain colours and
// plain white text vanishes on snow.
const LEVEL_TAG_STYLE = {
  font: "bold 12px monospace",
  fillStyle: "#ffd166",
  strokeStyle: "rgba(0,0,0,0.85)",
  lineWidth: 2,
};

const XP_BASE = 35;
const XP_EXPONENT = 1.45;
const MAX_LEVEL = 150;

function levelWorth(level) {
  const l = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Number(level) || 1)));
  return Math.round(XP_BASE * Math.pow(l, XP_EXPONENT));
}

const XP_FLOORS = (() => {
  const floors = new Array(MAX_LEVEL + 1);
  floors[1] = 0;
  for (let l = 2; l <= MAX_LEVEL; l++) floors[l] = floors[l - 1] + levelWorth(l - 1);
  return floors;
})();

function getXpFloor(level) {
  const l = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Number(level) || 1)));
  return XP_FLOORS[l];
}

function getXpToNext(level) {
  const l = Math.min(MAX_LEVEL, Math.max(1, Math.floor(Number(level) || 1)));
  return l >= MAX_LEVEL ? Infinity : levelWorth(l);
}

// SOMET-569. Where a sprite actually goes inside the box it was given.
//
// THE BUG THIS REPLACES. Every sprite was blitted with the five-argument
// drawImage(img, x, y, w, h), which STRETCHES the whole source canvas into the
// destination box. A subject therefore rendered with its true shape only when
// its canvas aspect happened to equal its box aspect -- an invisible coupling
// between an image file and a database column, with nothing anywhere asserting
// it. It was broken in both directions at once:
//
//   - all 301 creatures render into a hardcoded square 48x48 (CREATURE_SIZE in
//     authority/creatures.js; display_width/display_height are NULL for every
//     one of them and never consulted), so trimming their art to a tight
//     non-square crop squashed them -- a staff came out 7.04x too wide.
//   - pine_tree (64x104), dead_tree (56x92), Tree (64x96) and rose_bush (40x44)
//     carry SQUARE art in non-square boxes, and had been rendering distorted
//     0.61-0.67x for as long as they have existed.
//
// Fitting instead of stretching deletes the coupling rather than working around
// it: the canvas aspect stops mattering, so art can be trimmed as tightly as
// possible and still render true.
//
// BOTTOM-ALIGNED, NOT CENTRED, and this is the part that is easy to get wrong.
// The caller places the box so the actor's FEET sit on drawY + h -- the
// projection of the world-box centre that movement and collision resolve
// against (see the SOMET-319 note in drawCreature). Centring the fitted sprite
// vertically would lift those feet off the anchor by half the leftover space,
// so a short-and-wide creature would hover above the ground it is standing on.
// Horizontally there is no such constraint, so it centres.
//
// NOT FOR TILES OR WALLS. Ground is full-bleed by definition: a fitted tile
// would leave transparent gaps between diamonds. The tile path at line ~317
// deliberately still stretches.
//
// A forge sheet's cell also holds what sticks out of the body, such as a raised
// weapon. Its manifest gives `body` {top, bottom} in cell px (bottom = the feet):
// the body then fills the box height and the rest of the cell overflows the box.
export function fitSpriteRect(imgW, imgH, boxX, boxY, boxW, boxH, body = null) {
  // A width/height of 0 is what an Image reports before it has decoded, and
  // scaling by 0/0 yields NaN -- which Canvas 2D silently drops, so the sprite
  // would vanish with no error anywhere. Fall back to the box.
  if (!(imgW > 0) || !(imgH > 0)) {
    return { dx: boxX, dy: boxY, dw: boxW, dh: boxH };
  }
  if (usableBody(body, imgH)) {
    const k = boxH / (body.bottom - body.top);
    return { dx: boxX + (boxW - imgW * k) / 2, dy: boxY - body.top * k, dw: imgW * k, dh: imgH * k };
  }
  const scale = Math.min(boxW / imgW, boxH / imgH);
  const dw = imgW * scale;
  const dh = imgH * scale;
  return {
    dx: boxX + (boxW - dw) / 2,     // centred across
    dy: boxY + (boxH - dh),         // feet on the box's bottom edge
    dw,
    dh,
  };
}

function usableBody(body, imgH) {
  return Boolean(body) && body.top >= 0 && body.bottom > body.top && body.bottom <= imgH;
}

// Source texels a downscaled frame starts in by. See _drawSpriteFrame.
const SOURCE_NUDGE = 1 / 64;

// Character buff auras. The main buff of one snapshot buff list, memoised on the
// list itself: Game REPLACES each player's list on every server frame, so the
// sort in mainBuffId runs once per player per frame received, never per render.
// Reset when the library object changes (setBuffVisuals), since priorities live there.
let buffMainMemo = new WeakMap();
let buffMainMemoVisuals = null;
const HEX6 = /^#[0-9a-fA-F]{6}$/;
// The resolved sprite sheet of each buff visual row, so the per-frame passes
// allocate nothing: { key, img, w, h, frames, cellW, aspect }. Rechecked against
// the image imageManager returns, so a sheet that lands (or is replaced) later
// is picked up.
const buffSheetCache = new WeakMap();
const TWO_PI = Math.PI * 2;

// Amber Stance (core/amber.js). The code-drawn block every variant without an
// approved sheet falls back to, and the countdown label. Constant styles only:
// opacity rides globalAlpha so no colour string is built per frame.
const AMBER_FILL = "rgba(222,140,30,0.38)";
const AMBER_SHINE = "rgba(255,232,170,0.30)";
const AMBER_EDGE = "rgba(255,198,96,0.9)";
const AMBER_SMOKE = "#ddd5c4";
const AMBER_PUFFS = 4;
// The approved sheet (status_visuals, box "aura" framing): the crystal is only
// part of each square cell -- in frame 0 of the first approved strip its body
// runs from ~0.28 (top face) to ~0.72 (front base edge) of the cell height,
// with smoke and a ground ring around it. So the cell is drawn AMBER_SPRITE_CELL
// x the figure's height (crystal ≈ 0.44 x 2.55 ≈ 1.12 dh: feet to just above
// the head), with the crystal's base line AMBER_SPRITE_BASE down the cell
// placed on the feet line, and at AMBER_SPRITE_ALPHA so the sealed character
// reads through the (opaque) crystal art. Constants, not per-variant columns.
const AMBER_SPRITE_CELL = 2.55;
const AMBER_SPRITE_BASE = 0.72;
const AMBER_SPRITE_TOP = 0.28;
const AMBER_SPRITE_ALPHA = 0.6;
// The orbit (core/amber.js orbitPoints): glowing motes and a few smoke wisps
// circling the crystal's base on a flat 2:1 ground ellipse round the feet, one
// turn per AMBER_ORBIT_PERIOD_MS, so the stone reads as turning about the
// vertical axis while the block itself stays still. Radius in units of dh: the
// crystal's half-width (~0.46 dh for the fallback block) plus a bit. The far
// half is drawn before the crystal (it covers it), the near half after,
// brighter and larger. Buffers allocated once; constant colours; opacity rides
// globalAlpha.
const AMBER_ORBIT_MOTES = 5;
const AMBER_ORBIT_WISPS = 3;
const AMBER_ORBIT_RX = 0.58;
const AMBER_ORBIT_WISP_RX = 0.64;
const AMBER_ORBIT_WISP_LIFT = 0.06;
const AMBER_ORBIT_WISP_PHASE = Math.PI / 3;
const AMBER_MOTE_R = 0.035;
const AMBER_WISP_R = 0.1;
const AMBER_MOTE = "#ffd36b";
const AMBER_MOTE_GLOW = "#ff9d1f";
const AMBER_WISP = "#efe2c8";
// [far, near] per pass: size scale, mote core / glow / wisp opacity.
const AMBER_ORBIT_SIZE = [0.85, 1.15];
const AMBER_ORBIT_CORE_A = [0.5, 0.95];
const AMBER_ORBIT_GLOW_A = [0.16, 0.32];
const AMBER_ORBIT_WISP_A = [0.16, 0.3];
const amberMoteBuf = orbitBuffer(AMBER_ORBIT_MOTES);
const amberWispBuf = orbitBuffer(AMBER_ORBIT_WISPS);
const AMBER_COUNT_STYLE = {
  font: "bold 16px sans-serif",
  fillStyle: "#ffd27a",
  strokeStyle: "rgba(0,0,0,0.85)",
  lineWidth: 3,
};

// Rounded-rect path from plain path calls (no ctx.roundRect, which older
// canvases and the test doubles lack).
function roundedRectPath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

export class RenderSystem {
  constructor(canvas, imageManager) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { willReadFrequently: true });
    this.ctx.imageSmoothingEnabled = false;
    this.imageManager = imageManager;
    // SOMET-598: generated skill/passive/item icons (systems/gameArt.js), set
    // by Game after construction. null draws every icon's fallback.
    this.gameArt = null;
    // Global render-mode override (dev toggle). null = use each entity's own
    // renderMode; a mode string forces every entity to that mode.
    this.renderModeOverride = null;
    // SOMET-656: per-actor animation timing (systems/entityAnimState.js), set
    // by Game. null = box sheets show their static frame, as before.
    this.entityAnim = null;
    // SOMET-768: which sprite animations the player lets play (uiPrefs.animations,
    // set by Game). A key that is off takes that branch's pre-sprite fallback.
    this.animations = ALL_ANIMATIONS_ON;
    this.tileTexturesOff = false;
    this._tileCache = new TileDiamondCache();
    // SOMET-445: creature level tags, rasterised once per distinct string.
    // strokeText + fillText were the 3rd and 4th costliest entries in the
    // whole render trace -- together ~3x the entire minimap -- redrawing a
    // dozen identical strings once per creature per frame.
    this._labelCache = createTextLabelCache({ createCanvas: domCanvasFactory });
    // Props v2 'shine' (see _drawShine): offscreen canvases come from here
    // (tests swap in a recorder). Masks are cached per (image, size), the
    // compositing scratch per size bucket -- nothing is allocated per frame.
    this.createCanvas = domCanvasFactory;
    this._shineMasks = new WeakMap();
    this._shineScratch = new Map();
    // Hit-test rects for the inventory panel, recorded while drawing it and
    // read back by Game on click. Empty whenever the panel isn't open.
    this._invHitAreas = [];
    // ...and for the paired chest/merchant window (rebuilt every frame).
    this._winHitAreas = [];
    this._inviteHitAreas = [];
    this._inviteLayout = null;
    this._winLayout = null;
    // ...and for the passive-tree overlay (SOMET-476). `_passiveLayout` is
    // what Game hit-tests a click against, and it is the SAME object the frame
    // was drawn from -- re-laying it out on click could disagree with what the
    // player saw.
    this._passiveHitAreas = [];
    this._passiveLayout = null;
  }

  // Effective render mode for an entity: the global override wins, else the
  // entity type's own render_mode, else 'rect' (the safe default).
  static resolveRenderMode(entity, override = null) {
    return override || entity.renderMode || entity.render_mode || "rect";
  }

  // SOMET-603: the procedural boss colours, keyed on the catalog element --
  // never guessed from the name. Unknown/absent element = the fire palette.
  static bossPalette(element) {
    if (element === "ice") return { baseColor: "#70a1ff", glowColor: "#e0f2fe", darkColor: "#1e293b", eyeColor: "#67e8f9" };
    if (element === "arcane" || element === "void") return { baseColor: "#a55eea", glowColor: "#f3e8ff", darkColor: "#180a24", eyeColor: "#f472b6" };
    if (element === "lightning") return { baseColor: "#ffd166", glowColor: "#ffffff", darkColor: "#261e0b", eyeColor: "#67e8f9" };
    if (element === "physical") return { baseColor: "#d8d2c0", glowColor: "#f5f0e1", darkColor: "#2b2620", eyeColor: "#7dd3fc" };
    return { baseColor: "#ff4757", glowColor: "#ffa502", darkColor: "#2f3542", eyeColor: "#ffeaa7" };
  }

  // Dev cycle: none -> force rect -> force static -> force animated -> none.
  cycleRenderModeOverride() {
    const order = [null, "rect", "static", "animated"];
    const next = order[(order.indexOf(this.renderModeOverride) + 1) % order.length];
    this.renderModeOverride = next;
    return next;
  }

  // Dev toggle: textured tiles on/off (falls back to flat color when off).
  toggleTileTextures() {
    this.tileTexturesOff = !this.tileTexturesOff;
    return !this.tileTexturesOff;
  }

  // Pure, canvas-free: collect every world object into one list tagged with a
  // depth key, sorted back-to-front for the painter's algorithm.
  // SOMET-656: the EntityAnimState key of a drawable's actor, or null for
  // anything that does not play actions (decorations, props, point art).
  // "entity" drawables are the creature list (see render()).
  static animKeyFor(d) {
    if (d.kind === "player") return "self";
    if (d.kind === "remote") return d.userId != null ? `p:${d.userId}` : null;
    if (d.kind === "entity") return d.ref && d.ref.id != null ? `c:${d.ref.id}` : null;
    return null;
  }

  // SOMET-656: the anim state to play box-sheet actions with, or null. A
  // 'static' or 'rect' global override (the dev toggle) freezes playback.
  _playbackAnim() {
    const o = this.renderModeOverride;
    return o === "static" || o === "rect" ? null : this.entityAnim;
  }

  static buildDrawables(player, map, remotePlayers) {
    const out = [];
    const entities = (map && map.entities) || [];
    for (const e of entities) {
      out.push({ kind: "entity", ref: e, depth: depthKey(e.x, e.y) });
    }
    if (player) out.push({ kind: "player", ref: player, depth: depthKey(player.x, player.y) });
    if (remotePlayers) {
      for (const [userId, p] of remotePlayers) {
        out.push({ kind: "remote", ref: p, userId, depth: depthKey(p.x, p.y) });
      }
    }
    out.sort((a, b) => a.depth - b.depth);
    return out;
  }

  // Actor centres (world px) + iso depth, for the wall reveal check. Players
  // and creatures store TOP-LEFT x/y; add half-extents to reach the centre.
  static collectActors(player, remotePlayers, creatures = []) {
    const out = [];
    const push = (o) => {
      const cx = o.x + (o.width || 64) / 2, cy = o.y + (o.height || 64) / 2;
      // sx/sy: the same centre on screen, for the monument reveal (SOMET-781).
      const sc = worldToScreen(cx, cy);
      out.push({ x: cx, y: cy, depth: depthKey(cx, cy), sx: sc.x, sy: sc.y });
    };
    if (player) push(player);
    if (remotePlayers) for (const [, p] of remotePlayers) push(p);
    for (const c of creatures) push(c);
    return out;
  }

  // Decorations from every loaded chunk in view -> drawables. worldX/worldY are
  // the tile TOP-LEFT (drawEntity centers via +width/2), matching creatures.
  //
  // SOMET-667: culled to the viewport when a camera is given. Chunk streaming
  // keeps a neighbourhood loaded that is many screens wide, and without this
  // every decoration in it (~1,480 on the entry world) went through the full
  // drawEntity path each frame. The test is the rect drawEntity itself draws
  // (centered on the tile, bottom on the tile center, displayWidth x
  // displayHeight), widened sideways by the most wind sway can shear the top.
  // No camera (tests, tools) means no culling.
  // Top-left world point of a decoration's MAP_TILE_SIZE box (drawEntity
  // centres on it and stands the sprite's bottom on the centre). One tile:
  // the tile itself. A monument anchor (SOMET-776, on the footprint's FRONT
  // cell, monument = { w, h }): the point on the footprint centre's
  // screen-vertical axis (wx - wy fixed) whose depth (wx + wy) is the front
  // cell's -- centred over the footprint, sorted like an object standing on
  // the front cell. For a square footprint that is the front cell itself.
  static decorationOrigin(gCol, gRow, monument = null) {
    if (!monument) return { x: gCol * MAP_TILE_SIZE, y: gRow * MAP_TILE_SIZE };
    const cxW = (gCol - monument.w + 1 + monument.w / 2) * MAP_TILE_SIZE;
    const cyW = (gRow - monument.h + 1 + monument.h / 2) * MAP_TILE_SIZE;
    const d = ((gCol + gRow + 1) * MAP_TILE_SIZE - (cxW + cyW)) / 2;
    return { x: cxW + d - MAP_TILE_SIZE / 2, y: cyW + d - MAP_TILE_SIZE / 2 };
  }

  static collectDecorations(chunkedMap, camera, decoTypes) {
    const out = [];
    const N = chunkedMap.chunkSize;
    const halfW = camera ? (camera.width || GAME_WIDTH) / 2 : 0;
    const halfH = camera ? (camera.height || GAME_HEIGHT) / 2 : 0;
    for (const key of chunkedMap.loadedKeys()) {
      const [cx, cy] = key.split(",").map(Number);
      for (const d of chunkedMap.decorationsInChunk(cx, cy)) {
        // SOMET-776: a monument's other footprint cells only block; its sprite
        // is drawn once, from the anchor entry below.
        if (d.hidden) continue;
        const type = decoTypes && decoTypes.get(d.name);
        if (!type) continue; // type/sprite not loaded yet -> skip (no hole)
        const { x, y } = RenderSystem.decorationOrigin(cx * N + d.col, cy * N + d.row, d.monument);
        if (camera) {
          const w = type.displayWidth > 0 ? type.displayWidth : MAP_TILE_SIZE;
          const h = type.displayHeight > 0 ? type.displayHeight : MAP_TILE_SIZE;
          const s = worldToScreen(x + MAP_TILE_SIZE / 2, y + MAP_TILE_SIZE / 2);
          const relX = s.x - camera.screenX;
          const relY = s.y - camera.screenY;
          const reachX = w / 2 + SWAY_AMPLITUDE * h;
          if (relX + reachX < -halfW || relX - reachX > halfW || relY < -halfH || relY - h > halfH) continue;
        }
        // width/height = MAP_TILE_SIZE anchors drawEntity's centering math
        // (worldToScreen(e.x + (e.width||40)/2, ...)) on the tile CENTER.
        // Backend entity types only ever carry displayWidth/displayHeight
        // (see getEntityTypesMap) — never width/height — so without this,
        // drawEntity's `(e.width||40)/2` fallback anchors at x+20 instead of
        // the tile's true center (x+50 for a 100px tile), floating the
        // decoration ~19px above its tile. displayWidth/displayHeight (from
        // `type`, spread in first) still control the drawn sprite size.
        // Sort depth at the tile CENTER (matching walls/actors, e.g. line 67's
        // depthKey(e.x, e.y) where e.x/e.y are already center-anchored) even
        // though x/y above are top-left. Decorations are DRAWN centered (see
        // the width/height=MAP_TILE_SIZE comment above), so sorting at
        // top-left put a decoration's depth key one tile toward the back of
        // its actual drawn position — wrongly occluded by an actor/wall a
        // tile closer to the camera that should have been behind it.
        // `name` is spread in from `d`, not from `type`: getEntityTypesMap
        // keys the map BY name and does not repeat it inside the value, so a
        // decoration drawable carried no way to say what it was until the
        // inspect card needed one (SOMET-493).
        // SOMET-772: ground-layer cover (grass tufts, pebbles, leaves) lies flat
        // and never blocks, so it draws under every actor and wall (order -1).
        // A monument sorts a hair BEHIND its front cell's depth (SOMET-776
        // review): its POI chest and anyone standing beside the front cell
        // share that depth exactly, and a tie keeps push order -- which put
        // the sprite over them, since decorations are pushed last.
        const depth = depthKey(x + MAP_TILE_SIZE / 2, y + MAP_TILE_SIZE / 2) - (d.monument ? 1 : 0);
        const drawable = { kind: "decoration", ref: { ...type, name: d.name, x, y, width: MAP_TILE_SIZE, height: MAP_TILE_SIZE }, order: d.ground ? -1 : (type.place_order || 0), depth };
        // SOMET-781: a monument carries the screen rectangle its sprite covers
        // (bottom-centred on the anchor point, displayWidth x displayHeight) so
        // the draw loop can fade it while it hides an actor behind it.
        if (d.monument) {
          const a = worldToScreen(x + MAP_TILE_SIZE / 2, y + MAP_TILE_SIZE / 2);
          const w = type.displayWidth > 0 ? type.displayWidth : MAP_TILE_SIZE;
          const h = type.displayHeight > 0 ? type.displayHeight : MAP_TILE_SIZE;
          drawable.reveal = { left: a.x - w / 2, right: a.x + w / 2, top: a.y - h, bottom: a.y };
        }
        out.push(drawable);
      }
    }
    return out;
  }

  renderChunked({
    player, camera, chunkedMap, remotePlayers, localUserId,
    creatures = [], projectiles = [], mana = null, maxMana = null, showMana = true,
    // Client-only death animations (systems/corpses.js CorpseStore.live).
    corpses = [],
    // True while the view stays on the local player's body: they stand elsewhere, undrawn.
    hideSelf = false,
    stamina = null, maxStamina = null, sprinting = false,
    weaponName = null, inventory = null, inventoryOpen = false, selectedItemId = null, inventoryView = null,
    // The server's enchant config (thresholds for the weapon aura); null draws the defaults.
    enchantCfg = null,
    // Paid skill levels: { skillId: level } and the server's price list.
    skillLevels = null, skillLevelingCfg = null,
    groundItems = [], lootFilter = null, lootShowAll = false, lootFilterOpen = false, lootFilterUi = null, gold = null, toast = null, locationBanner = null, teleportCast = null, trackerWidth = 300,
    blasts = [], ammo = null, noAmmoFlash = false, effects = null, vfx = [],
    // SOMET-528. Lingering melee waves; defaults to empty so every existing
    // caller and test renders exactly as before.
    waves = [],
    // SOMET-608 (S6): active skill telegraphs -- resolved geometry +
    // remaining/total ms, same contract waves already carries.
    telegraphs = [],
    // Boss ground that stays (lava, a ring of fire, a frost field) and the delayed explosions on
    // players (core/worldHazards.js); `hazardsAt` is when the hazard list arrived, so a pool fades
    // on its own clock between frames.
    hazards = [], hazardsAt = 0, marks = [],
    // The world boss's arena ({x, y, r, name}) while it is alive in this world, else null.
    bossArena = null,
    // Archer traps lying on the ground (worldTraps.js).
    traps = [],
    skillVisuals = [],
    sprintWind = [],
    merchants = [], shop = null, shopOpen = false, shopView = null, decoTypes = null,
    // SOMET-584 — name-keyed entity-type catalog, needed to resolve a world
    // point's bound art name to a drawable def (same shape Game.entityDefs
    // already is; see pointArt.js).
    entityDefs = null,
    // Dedicated Skill Gem Merchant
    gemMerchants = [], gemShopOpen = false, gemShopColorFilter = "all", gemShopClassFilter = "all",
    gemShopPage = 0, gemShopSelectedGemId = null,
    gemQuestCtx = null, ownedGemIds = null, gemPlayerLevel = 1,
    // Skill Trainer / Merchant
    skillMerchants = [],
    // The village blacksmith (enchanting) and his menu: `forgeState` is the panel's whole input.
    blacksmiths = [], forgeOpen = false, forgeState = null,
    // Dedicated Quest Giver / Elder NPC
    questGivers = [],
    questNodes = [],
    // SOMET-310. Same join-frame fixed-world-point shape as `merchants`.
    banks = [], bank = null, bankOpen = false, pairedKind: pairedKindParam = null, tradeView = null,
    tradeInviteView = null,
    // SOMET-372 -- WORLD chests (guarded, lootable), not the account chest
    // `banks` marks. These arrive on a live AOI frame rather than the join
    // payload, so the list changes as the player walks; each entry is
    // {id, x, y, kind, state} in world-pixel space, x/y a real stored
    // position (not a derived centre), so it depth-sorts on the point.
    worldChests = [],
    // SOMET-297. Fixed world points from the join frame, exactly like
    // `merchants` above -- not entities, so they carry no stored top-left
    // corner and need no half-extent adjustment.
    landmarks = [],
    doorways = [],
    // Slice D: the effect LIBRARY, needed by the projectile trail. Effects in
    // `vfx` already carry their own resolved `def`; a projectile is a
    // persistent object that only carries a NAME, so the lookup happens here.
    // Passed per frame rather than stashed at construction because the library
    // arrives asynchronously, after the renderer exists.
    vfxDefs = null,
    // SOMET-607 (S5): the aura visual library, same "arrives async, passed
    // per frame" contract as vfxDefs -- auraDefs[name] gives a creature's
    // active aura its shape/color/radius/pulse.
    auraDefs = null,
    // Character buff auras: the library by skill id, the main/other opacities and
    // the skill catalog (tier/reqLvl/iconColor). Same per-frame contract as auraDefs.
    buffVisuals = null, buffVisualSettings = null, skillsById = null,
    // Amber Stance: status-visual rows by key, when this frame's amber ms were
    // received (for the local countdown tick), and the fades by player id.
    statusVisuals = null, amberFrameAt = 0, amberFades = null,
    progression = null,
    equippedWeapon = null, playerStats = null,
    // SOMET-493 — the inspect card. Shaped
    // { enabled, cursorX, cursorY, pinnedKey, entityDefs, localPlayer }.
    // Off by default, and `enabled: false` costs exactly one branch: the
    // hit-test runs over the drawables list only when the player asked for it.
    inspect = null,
    // SOMET-476 -- the passive-tree overlay. `passiveIndex` is the spatial
    // index Game built once when the graph arrived; the renderer never builds
    // one, so a 1806-node re-index can never land in a frame.
    passiveTreeOpen = false, passiveIndex = null, passiveView = null,
    allocatedNodeIds = [], passivePoints = 0, startNodeId = null,
    passiveRespecCost = null, passiveRespecBusy = false,
    passiveHoverX = null, passiveHoverY = null,
    passiveSearchText = "", passiveSearchFocused = false,
    // Skills panel & Hotbar
    skillsOpen = false, skillsTab = "inventory", skillsPage = 0, skillsClassFilter = "all",
    selectedSkillId = null, skillDrag = null, hotbarSkills = null, inventoryGems = [],
    skillHoverSlot = null, playerClass = null, activeForm = null, flashSlot = null,
    skillCooldowns = null, activeBuffs = [], unlockedSkills = null,
    dpsMeter = null, synergyFx = null, hoveredSkill = null, cursorX = null, cursorY = null, keybinds = null,
    // Floating Combat & Resource text (Damage numbers, heals, mana/stamina surge)
    floatingTexts = [],
    // Quest Log (hotkey 'J')
    achievementsOpen = false, achievementsData = null, achievementsTab = 'all', achievementsScroll = 0,
    buildGuideOpen = false, buildGuideState = null, passiveBuild = null,
    questLogOpen = false, quests = [], activeQuestKey = null, legacyChoice = null, questScroll = 0, trackedQuestKey = null, spireProgress = null,
    reputation = [], characterClass = null, pickChoices = {}, questTab = 'all', nearQuestGiver = true,
  }) {
    // SOMET-584. Set before anything below resolves art, including the
    // landmark body plan a few lines down.
    this.entityDefs = entityDefs;
    if (vfxDefs) this.vfxDefs = vfxDefs;
    if (auraDefs) this.auraDefs = auraDefs;
    if (buffVisuals) this.buffVisuals = buffVisuals;
    if (buffVisualSettings) this.buffVisualSettings = buffVisualSettings;
    if (skillsById) this.skillsById = skillsById;
    // While any full-screen panel is up the cursor is being used to click ITS
    // rows, so the inspect card must not follow it around over the top of the
    // panel — and, more importantly, must not hit-test the world hidden behind
    // one and let a click pin something the player cannot see.
    const panelOpen = (inventoryOpen && !!inventory) || (shopOpen && !!shop) || (bankOpen && !!bank)
      || (passiveTreeOpen && !!passiveIndex) || skillsOpen || gemShopOpen || forgeOpen || questLogOpen
      || achievementsOpen || lootFilterOpen || (buildGuideOpen && !!buildGuideState);
    this.ctx.fillStyle = "#0f3460";
    this.ctx.fillRect(0, 0, GAME_WIDTH, GAME_HEIGHT);
    // Timestamp for this frame; animated tile textures advance off it (unlike
    // render(), renderChunked never set this before, so tile animation had no
    // time source).
    this.nowMs = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    camera.apply(this.ctx);

    const halfW = ISO_TILE_W / 2;
    const halfH = ISO_TILE_H / 2;
    const mapTiles = chunkedMap.mapTiles;
    const wallDrawables = [];
    // SOMET-766: cull to the screen plus a tile (and the tallest wall below
    // it), not +/- a full camera width/height, which kept ~4x the view.
    if (this._wallMaxFor !== mapTiles) { this._wallMaxFor = mapTiles; this._wallMax = maxWallHeight(mapTiles); }
    const cull = tileCullBox(camera, this._wallMax);
    // SOMET-771 thin-wall helpers, built once per frame (not per wall cell).
    const wallTileAt = (x, y) => (chunkedMap.getTileAt ? chunkedMap.getTileAt(x, y) : null);
    const wallDefOf = (n) => (chunkedMap._tileDef ? chunkedMap._tileDef(n)
      : (mapTiles ? (mapTiles[n] || (Array.isArray(mapTiles) ? mapTiles.find(t => t.name === n || t.type === n) : null)) : null));
    const WALL_OFFS = { n: [0, -MAP_TILE_SIZE], e: [MAP_TILE_SIZE, 0], s: [0, MAP_TILE_SIZE], w: [-MAP_TILE_SIZE, 0] };
    const floorVisual = (n) => {
      const fd = wallDefOf(n);
      const fv = this.tileTexturesOff ? null
        : resolveTileVisual(n, fd, this.imageManager, this.nowMs, this._animOn("tiles") ? null : "image");
      return { visual: fv, def: fd };
    };
    const wallFloorOpts = { halfW, halfH, tileCache: this._tileCache };
    for (const cell of chunkTileCells(chunkedMap, cull)) {
      const s = worldToScreen(cell.worldX, cell.worldY);
      const relX = s.x - cull.screenX;
      const relY = s.y - cull.screenY;
      if (relX < -cull.width || relX > cull.width || relY < -cull.height || relY > cull.height) continue;
      const def = mapTiles ? (mapTiles[cell.tile] || (Array.isArray(mapTiles) ? mapTiles.find(t => t.name === cell.tile || t.type === cell.tile) : null)) : null;
      // SOMET-768: tile animation off -> the tile's still image, whatever its mode.
      const visual = this.tileTexturesOff ? null
        : resolveTileVisual(cell.tile, def, this.imageManager, this.nowMs, this._animOn("tiles") ? null : "image");
      const H = def ? (def.wall_height || 0) : 0;
      const order = def ? (def.place_order || 0) : 0;
      if (H > 0 || order !== 0) {
        // Wall (or manually-layered) tile: defer to the depth-sorted Pass B.
        // SOMET-771: built walls draw as thin connected segments; the arms
        // need to know which neighbours are walls too.
        let neighbours;
        if (H > 0) {
          neighbours = wallNeighbours(wallTileAt, wallDefOf, cell.worldX, cell.worldY);
          if (!BLOCK_WALL_TILES.has(cell.tile)) {
            // A thin wall leaves most of its diamond open: paint the floor of the
            // neighbouring ground under it here, in the flat pass, before the wall.
            // No open ground at all (map-border mass) -> keep the solid block.
            const floorAt = (dir) => {
              if (neighbours[dir]) return null;
              const t = wallTileAt(cell.worldX + WALL_OFFS[dir][0], cell.worldY + WALL_OFFS[dir][1]);
              return t && wallDefOf(t) ? t : null;
            };
            const plan = wallRenderPlan(neighbours, floorAt);
            if (plan.thin) drawWallFloor(this.ctx, s, plan.pieces, floorVisual, wallFloorOpts);
            else neighbours = undefined;
          }
        }
        wallDrawables.push({
          kind: "wall", s, def, visual, H, order, tile: cell.tile, neighbours,
          x: cell.worldX, y: cell.worldY, depth: depthKey(cell.worldX, cell.worldY),
        });
        continue;
      }
      // Pass A: flat floor tile (unchanged).
      if (visual) {
        const cv = this._tileCache.get(visual.cacheKey, visual.img, visual.crop);
        // Rounded, and shifted back by the diamond's pad. Fractional blits
        // resample the whole tile and put a soft edge on all four sides,
        // which is the same hairline the pad exists to remove -- so both are
        // needed, not either.
        this.ctx.drawImage(cv, Math.round(s.x - halfW) - TILE_DIAMOND_PAD,
          Math.round(s.y - halfH) - TILE_DIAMOND_PAD);
      } else {
        this.ctx.fillStyle = def ? def.color : "#123";
        this.ctx.beginPath();
        this.ctx.moveTo(s.x, s.y - halfH);
        this.ctx.lineTo(s.x + halfW, s.y);
        this.ctx.lineTo(s.x, s.y + halfH);
        this.ctx.lineTo(s.x - halfW, s.y);
        this.ctx.closePath();
        this.ctx.fill();
      }
    }

    // Landmark markers (SOMET-297) sit between the two passes on purpose: after
    // the flat floor so they are visible on it, before the depth-sorted pass so
    // a player or creature standing on the tile draws OVER the marker and stays
    // legible. The pulse phase is this frame's timestamp, set above -- the
    // renderer never reads a clock itself.
    const landmarkPlan = this._readyLandmarkPlan(landmarks);
    drawLandmarks(this.ctx, {
      landmarks, phase: this.nowMs, halfW, halfH, skipBody: landmarkPlan.skipBody, beamOverlay: landmarkPlan.beamOverlay,
    });
    this.drawDoorways(doorways, chunkedMap, player);

    // SOMET-523. The leech aura's ground ring, drawn BEFORE the depth-sorted
    // pass below so it sits under every actor -- including the creatures
    // standing in it, which is the whole point: the ring marks the ground
    // those creatures are feeding the player from. It deliberately does not
    // join the sort, because it is not a body with a depth of its own.
    this._drawAuraRings(player, remotePlayers);
    // Sprint wind: ground-level streaks and dust, under the actors like the aura rings.
    this._drawSprintWind(sprintWind);
    // SOMET-528. Lingering melee waves, on the same ground layer and for the
    // same reason: they mark AREA, so they belong under every actor including
    // the creatures standing in them.
    this._drawWaves(waves);
    // SOMET-608 (S6). A skill telegraph marks the ground that is ABOUT to
    // hurt, same layer and same reason as waves -- the caster itself (still
    // standing there, mid wind-up) must not occlude the warning.
    this._drawBossArena(bossArena);
    // Ground a boss left behind is drawn UNDER the new warnings, so a fresh telegraph on top of old
    // fire stays readable.
    this._drawHazards(hazards, hazardsAt);
    this._drawTelegraphs(telegraphs);
    this._drawMarks(marks, { player, remotePlayers, localUserId });
    this._drawTraps(traps);
    // Effect sprites: a creature aura with a loaded sheet lies on the ground under every
    // actor, like the rings above. _drawAuraEffects skips those names inside Pass B, so a
    // sprite aura draws exactly once.
    this._drawSpriteAuraGround(creatures);
    // Ground-placed character buff auras, under every actor like the creature auras.
    const self = hideSelf ? null : player;
    this._drawBuffGround(self, remotePlayers);

    // Players + creatures + ground items + walls, all depth-sorted together
    // (Pass B) — ground items must join the same sort rather than being
    // drawn in a later pass, or they would render on top of entities they
    // are actually behind; walls join it too so entities can occlude behind
    // them instead of always drawing on top.
    // The loot filter (core/lootFilter.js) and whether the show-all key is held, read by drawGroundItem.
    this._lootFilter = lootFilter;
    this._lootShowAll = lootShowAll === true;
    const drawables = RenderSystem.buildDrawables(self, { entities: creatures }, remotePlayers);
    for (const d of drawables) d.order = d.kind === "entity" ? (d.ref.place_order || 0) : 0;
    // A corpse sorts exactly as the living creature did (top-left depth, its
    // type's place_order). inspect.js has no rect for this kind, so it is
    // never hovered or pinned.
    for (const c of corpses) {
      drawables.push({ kind: "corpse", ref: c, order: c.place_order || 0, depth: depthKey(c.x, c.y) });
    }
    for (const gi of groundItems) {
      // Every other drawable's depth key is computed from its raw stored
      // x/y, which are TOP-LEFT corners (drawCreature/drawEntity add w/2,h/2
      // to reach the centre themselves). Ground items instead store their
      // x/y as the drop's CENTRE (see GroundItemManager), so to sort on the
      // same origin as everything else we have to subtract the half-extent
      // back out here. Do not "simplify" this to depthKey(gi.x, gi.y) —
      // that reintroduces up to a tile's worth of depth error against
      // players/creatures.
      drawables.push({ kind: "grounditem", ref: gi, order: 0, depth: depthKey(gi.x - gi.width / 2, gi.y - gi.height / 2) });
    }
    // Merchants are a fixed world point (village.merchantX/Y from the join
    // frame), not an entity with a stored top-left corner — depth-sort on
    // the point directly, the same origin ground items are adjusted back to
    // above.
    for (const m of merchants) {
      drawables.push({ kind: "merchant", ref: m, order: 0, depth: depthKey(m.x, m.y) });
    }
    // Dedicated Skill Gem Merchant posts
    for (const gm of gemMerchants) {
      drawables.push({ kind: "gem_merchant", ref: gm, order: 0, depth: depthKey(gm.x, gm.y) });
    }
    for (const sm of skillMerchants) {
      drawables.push({ kind: "skillMerchant", ref: sm, order: 0, depth: depthKey(sm.x, sm.y) });
    }
    for (const bs of blacksmiths) {
      drawables.push({ kind: "blacksmith", ref: bs, order: 0, depth: depthKey(bs.x, bs.y) });
    }
    for (const qg of questGivers) {
      drawables.push({ kind: "questGiver", ref: qg, order: 0, depth: depthKey(qg.x, qg.y) });
    }
    for (const qn of questNodes) {
      drawables.push({ kind: "questNode", ref: qn, order: 0, depth: depthKey(qn.x, qn.y) });
    }
    // Bank posts are the same kind of fixed world point as merchants, and go
    // through the same depth sort — a chest one tile behind the merchant must
    // draw behind them, which a separate later pass would get wrong.
    for (const b of banks) {
      drawables.push({ kind: "bank", ref: b, order: 0, depth: depthKey(b.x, b.y) });
    }
    // Same fixed-world-point treatment as merchants and bank posts above. A
    // world chest is a thing a player walks around and behind, so it belongs
    // in the sort rather than in a flat pass over the top of everything.
    for (const c of worldChests) {
      drawables.push({ kind: "worldchest", ref: c, order: 0, depth: depthKey(c.x, c.y) });
    }
    // Landmark art bodies (SOMET-584) join the sort so a player walks behind a
    // gate; the flat pass above kept only their beam and label.
    for (const b of landmarkPlan.bodies) {
      drawables.push({ kind: "pointart", ref: { def: b.def, x: b.landmark.x, y: b.landmark.y, treatment: b.treatment }, order: 0, depth: depthKey(b.landmark.x, b.landmark.y) });
    }
    for (const w of wallDrawables) drawables.push(w);
    for (const d of RenderSystem.collectDecorations(chunkedMap, camera, decoTypes)) drawables.push(d);
    drawables.sort(compareDrawables);
    // SOMET-781: who a monument might be hiding.
    const actors = RenderSystem.collectActors(player, remotePlayers, creatures);

    for (const d of drawables) {
      if (d.kind === "wall") {
        drawWallDrawable(this.ctx, d, { halfW, halfH, tileCache: this._tileCache, alpha: wallAlpha(d, actors) });
      } else if (d.kind === "player") this.drawCreature(d.ref, d.ref.imageKey || "player", 1, null, "self");
      else if (d.kind === "remote") this.drawCreature(d.ref, d.ref.imageKey || "player", 0.85, d.userId, RenderSystem.animKeyFor(d));
      else if (d.kind === "grounditem") this.drawGroundItem(d.ref, inventory, player);
      else if (d.kind === "merchant") this.drawMerchant(d.ref, player);
      else if (d.kind === "gem_merchant") this.drawGemMerchant(d.ref, player);
      else if (d.kind === "skillMerchant") this.drawSkillMerchant(d.ref, player);
      else if (d.kind === "blacksmith") this.drawBlacksmith(d.ref, player);
      else if (d.kind === "questGiver") this.drawQuestGiver(d.ref, player);
      else if (d.kind === "questNode") this.drawQuestNode(d.ref, player);
      else if (d.kind === "bank") this.drawBank(d.ref, player);
      else if (d.kind === "worldchest") this.drawWorldChest(d.ref, player);
      else if (d.kind === "pointart") this.drawPointBody(d.ref.def, d.ref.x, d.ref.y, d.ref.treatment);
      else if (d.kind === "decoration") {
        if (d.reveal && monumentHides(d.reveal, d.depth, actors)) {
          this.ctx.save();
          this.ctx.globalAlpha = MONUMENT_REVEAL_ALPHA;
          this.drawEntity(d.ref);
          this.ctx.restore();
        } else this.drawEntity(d.ref);
      }
      else if (d.kind === "corpse") this.drawCorpse(d.ref);
      else this.drawEntity(d.ref, RenderSystem.animKeyFor(d));
    }

    // Teleport cast bar above the local player's head (drawn after the sorted
    // pass so nothing in the world can cover it).
    if (teleportCast && player) this.drawTeleportCastBar(teleportCast, player);

    // The aura of an enchanted weapon (+4 and up), for the local player and everyone
    // in view. Additive, drawn after the sorted pass so no wall or creature dulls it.
    this._drawWeaponGlows(self, remotePlayers, enchantCfg);
    // Body-placed character buff auras: a shell over each figure, after the sorted
    // pass for the same reason as the weapon glow.
    this._drawBuffBodies(self, remotePlayers);
    // Amber Stance: the block over each sealed figure (or fading one), then its
    // countdown above the head -- after the sorted pass so nothing covers it.
    this._drawAmber(self, remotePlayers, localUserId, statusVisuals, amberFrameAt, amberFades);

    // SOMET-584 review round 2 (T9 finding A). The pre-sort drawLandmarks call
    // above (line ~402) drew NOTHING for a `skipBody` landmark -- its art body
    // just painted, in the loop above, as a `pointart` drawable. Now that the
    // body is down, draw ONLY that landmark's beam + label on top of it, or a
    // tall body (a portal arch) permanently hides its own destination pill
    // behind itself. Same `phase: this.nowMs` as the first call -- the pulse
    // must read as one marker, not two out of sync.
    drawLandmarks(this.ctx, {
      landmarks, phase: this.nowMs, halfW, halfH, skipBody: landmarkPlan.skipBody,
      beamOverlay: landmarkPlan.beamOverlay, overlayOnly: true,
    });

    // SOMET-493. Resolved against the SAME `drawables` list that was just
    // painted, in the same frame, so the card can never name something that is
    // not on screen or is buried under something else. Only the resolution
    // happens here; the card itself is drawn at the very end of this method,
    // in canvas pixel space, on top of the HUD.
    this._resolveInspect(inspect, drawables, panelOpen);

    // Projectiles render on top — small, fast, no depth-sort needed.
    for (const pr of projectiles) {
      // Slice D (SOMET-161): the trail retires the identical 6px dot every
      // ranged and magic weapon used to draw. `pr.v` is the trail effect name
      // the server resolved at launch; `vfxDefs` is the same library the
      // attack effects resolve against.
      //
      // The dot is KEPT as the fallback, deliberately. A weapon with no trail
      // binding -- or one whose binding names a row someone renamed, which
      // jsonb-with-no-FK makes possible -- must still show a visible
      // projectile. Drawing nothing would be indistinguishable from the shot
      // never having fired, which is the exact complaint this epic opened on.
      if (this._drawProjectileTrail(pr)) continue;
      const s = worldToScreen(pr.x, pr.y);
      this.ctx.beginPath();
      this.ctx.arc(s.x, anchorY(s.y, pr.o), 6, 0, Math.PI * 2);
      this.ctx.fillStyle = elementColor(pr.element);
      this.ctx.fill();
    }

    this.drawBlasts(blasts);
    this.drawVfx(vfx, { player, remotePlayers, creatures, localUserId });
    this.drawSkillVisuals(skillVisuals);
    if (floatingTexts && floatingTexts.length > 0) {
      this.drawFloatingTexts(floatingTexts);
    }

    camera.reset(this.ctx);
    this._skillSlotHitAreas = [];
    const trackedQuest = (quests || []).find(q => q.key === trackedQuestKey) || (quests || []).find(q => q.status === "active");
    const hasTrackedQuest = !!(trackedQuest && !panelOpen);
    this.renderHud({
      player, mana, maxMana, showMana, stamina, maxStamina, sprinting,
      weaponName, ammo, noAmmoFlash, effects, gold, progression,
      skills: hotbarSkills, hitAreas: this._skillSlotHitAreas, hoverSlot: skillHoverSlot, drag: skillDrag,
      activeForm, flashSlot, skillCooldowns, activeBuffs,
      playerStats: playerStats || progression, equippedWeapon, keybinds,
      hasTrackedQuest,
    });
    if (toast) this.renderToast(toast);
    if (locationBanner) this.renderLocationBanner(locationBanner);

    // The trade invite card: small, top centre, takes no input except through its
    // own two buttons. Hit areas are rebuilt every frame.
    this._inviteLayout = tradeInviteView
      ? layoutInviteCard({ invite: tradeInviteView.invite, nowMs: tradeInviteView.nowMs, canvasW: GAME_WIDTH, canvasH: GAME_HEIGHT })
      : null;
    this._inviteHitAreas = this._inviteLayout ? this._inviteLayout.hitAreas : [];

    // Inventory panel overlay (drawn last, on top of the HUD, in raw canvas
    // pixel space — same space Game hit-tests clicks against). A paired window
    // (chest or merchant) draws first, then the inventory beside it, then the
    // overlay (tooltip, ghost, hint) above both.
    // Both hit-area lists are rebuilt every frame so a closed window leaves
    // nothing stale to click.
    this._invHitAreas = [];
    this._winHitAreas = [];
    this._winLayout = null;
    this._invLayout = null;
    const pairedKind = inventory ? pairedKindParam : null;
    const pairedView = { ...(inventoryView || {}), paired: pairedKind !== null };
    if (pairedKind) {
      this._winLayout = this.renderPairedWindow(this.ctx, {
        kind: pairedKind, inventory, bank, shop, shopView, gold, tradeView,
        drag: pairedView.drag, enchantCfg,
      }, this._winHitAreas);
    }
    if (inventoryOpen && inventory) {
      this._invLayout = this.renderInventory(this.ctx, inventory, this._invHitAreas, selectedItemId, pairedView);
    }
    if (pairedKind && this._winLayout && this._invLayout) {
      this.renderPairedOverlay(this.ctx, {
        inventory, shop, gold, enchantCfg, drag: pairedView.drag,
        hoverX: pairedView.hoverX ?? null, hoverY: pairedView.hoverY ?? null,
      });
    }

    // Skills panel overlay — Skill Gem Sockets (Hotbar 1-9) & Inventory Gems
    this._skillsHitAreas = [];
    this._skillsLayout = null;
    if (skillsOpen) {
      this._skillsLayout = this.renderSkillsPanel(this.ctx, {
        className: playerClass || (player && player.className) || "Druid",
        classFilter: skillsClassFilter || "all",
        tab: skillsTab || "inventory",
        page: skillsPage || 0,
        selectedSkillId,
        drag: skillDrag,
        playerStats,
        equippedWeapon,
        hotbarSkills: hotbarSkills || new Map(),
        inventoryGems: inventoryGems || [],
        playerGold: gold ?? 0,
        playerLevel: (progression && progression.level) || 1,
        unlockedSkills,
        skillLevels,
        skillLevelingCfg,
      }, this._skillsHitAreas);
    }

    // Floating drag preview when dragging a skill onto the hotbar
    if (skillDrag && skillDrag.armed && skillDrag.skill) {
      const s = skillDrag.skill;
      const ctx = this.ctx;
      ctx.save();
      ctx.fillStyle = "rgba(18, 12, 32, 0.9)";
      ctx.fillRect(skillDrag.x - 20, skillDrag.y - 20, 40, 40);
      ctx.strokeStyle = "#fbbf24";
      ctx.lineWidth = 2;
      ctx.strokeRect(skillDrag.x - 20, skillDrag.y - 20, 40, 40);
      const dragImg = artIcon(this.gameArt, "skill", s.id);
      if (dragImg) {
        drawIconFit(ctx, dragImg, skillDrag.x - 17, skillDrag.y - 17, 34);
      } else {
        ctx.font = "20px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(s.icon || "⚔️", skillDrag.x, skillDrag.y);
      }
      ctx.restore();
    }

    // Skill Gem Merchant Shop panel overlay
    this._gemShopHitAreas = [];
    this._gemShopLayout = null;
    if (gemShopOpen) {
      this._gemShopLayout = this.renderGemShopPanel(this.ctx, {
        colorFilter: gemShopColorFilter || "all",
        classFilter: gemShopClassFilter || "all",
        page: gemShopPage || 0,
        playerGold: gold != null ? gold : 0,
        playerStats,
        equippedWeapon,
        selectedGemId: gemShopSelectedGemId,
        questCtx: gemQuestCtx,
        ownedGemIds,
        playerLevel: gemPlayerLevel,
      }, this._gemShopHitAreas);
    }

    // The blacksmith's enchanting menu. Raw canvas space like every panel; its hit areas are
    // rebuilt each frame and only exist while it is open.
    this._forgeHitAreas = [];
    this._forgeLayout = null;
    if (forgeOpen && forgeState) {
      const forgeLayout = layoutForgePanel(forgeState);
      for (const a of forgeLayout.hitAreas) this._forgeHitAreas.push(a);
      drawForgePanel(this.ctx, forgeLayout, forgeState, this.nowMs || 0);
      this._forgeLayout = forgeLayout;
    }

    // Passive tree overlay (SOMET-476) — same convention as the three panels
    // above: raw canvas pixel space, hit areas rebuilt every frame and only
    // populated while the panel is open, so a click can never hit a stale rect.
    this._passiveHitAreas = [];
    this._passiveLayout = null;
    if (passiveTreeOpen && passiveIndex && passiveView) {
      this._passiveLayout = this.renderPassiveTree(this.ctx, {
        index: passiveIndex, view: passiveView, allocatedNodeIds, passivePoints, startNodeId,
        gold: gold ?? 0, respecCost: passiveRespecCost, respecBusy: passiveRespecBusy,
        hoverX: passiveHoverX, hoverY: passiveHoverY,
        searchText: passiveSearchText, searchFocused: passiveSearchFocused,
        build: passiveBuild,
      }, this._passiveHitAreas);
    }

    // Quest Log overlay (hotkey 'J')
    this._questHitAreas = [];
    this._questLayout = null;
    if (questLogOpen) {
      this._questLayout = this.renderQuestLog(this.ctx, {
        quests: quests || [],
        legacyChoice,
        activeQuestKey,
        questScroll,
        spireProgress,
        reputation,
        characterClass,
        pickChoices,
        questTab,
        trackedQuestKey,
        nearQuestGiver,
      }, this._questHitAreas);
    }

    // Achievements journal overlay (hotkey 'H')
    this._achHitAreas = [];
    this._achLayout = null;
    if (achievementsOpen) {
      const d = achievementsData || {};
      this._achLayout = layoutAchievementsPanel({
        achievements: d.achievements || [], titles: d.titles || [], activeTitle: d.activeTitle ?? null,
        tab: achievementsTab, scroll: achievementsScroll,
      });
      for (const a of this._achLayout.hitAreas) this._achHitAreas.push(a);
      drawAchievementsPanel(this.ctx, this._achLayout);
    }

    // Loot Filter window (hotkey 'L')
    this._lfHitAreas = [];
    this._lfLayout = null;
    if (lootFilterOpen && lootFilter && lootFilterUi) {
      this._lfLayout = layoutLootFilterPanel({
        config: lootFilter.config, ui: lootFilterUi, types: inventory ? inventory.types : null, affixes: lootFilter.affixes,
      });
      for (const a of this._lfLayout.hitAreas) this._lfHitAreas.push(a);
      drawLootFilterPanel(this.ctx, this._lfLayout);
    }

    // Build Guide window (hotkey 'U')
    this._bgHitAreas = [];
    this._bgLayout = null;
    if (buildGuideOpen && buildGuideState) {
      this._bgLayout = layoutBuildGuide(buildGuideState);
      for (const a of this._bgLayout.hitAreas) this._bgHitAreas.push(a);
      drawBuildGuide(this.ctx, this._bgLayout);
    }

    // Quest Tracker HUD Widget & Waypoint Pointer
    if (hasTrackedQuest) {
      this.trackerWidth = trackerWidth;
      this._drawQuestTrackerHUD(this.ctx, trackedQuest, player, camera);
    }

    if (dpsMeter) drawDpsMeter(this.ctx, dpsMeter, performance.now());
    if (synergyFx) drawSynergyFlash(this.ctx, synergyFx, performance.now());

    // SOMET-493 — last of all, so the card sits on top of the HUD orbs and the
    // toast rather than being half-covered by them. `_inspectLayout` was
    // computed in the same frame, from the drawables that were actually drawn.
    if (this._inspectLayout) this.drawInspectCard(this._inspectLayout);
    // Last of all: the invite card sits above every panel it can arrive over.
    if (this._inviteLayout) drawInviteCard(this.ctx, this._inviteLayout, tradeInviteView.nowMs);

    // Skill rich tooltip on hover (over hotbar slots or skills panel)
    if (hoveredSkill && cursorX != null && cursorY != null) {
      this._drawSkillTooltip(hoveredSkill, cursorX, cursorY, playerStats || progression, equippedWeapon, activeForm, {
        mana, maxMana, maxHp: player && player.maxHp, hp: player && player.hp, stamina, maxStamina
      });
    }
  }

  _drawSkillTooltip(skill, cursorX, cursorY, playerStats = null, equippedWeapon = null, activeForm = null, playerPools = null) {
    if (!skill) return;
    const ctx = this.ctx;
    ctx.save();

    const pad = 12;
    const cardW = 320;

    // Parse description words into wrapped lines
    const descText = skillDescription(skill) || t(skill.desc || '');
    const words = descText.split(' ');
    const descLines = [];
    let currentLine = '';
    ctx.font = '11px sans-serif';
    for (const w of words) {
      const testLine = currentLine ? `${currentLine} ${w}` : w;
      if (ctx.measureText(testLine).width > cardW - pad * 2) {
        if (currentLine) descLines.push(currentLine);
        currentLine = w;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) descLines.push(currentLine);

    const descH = descLines.length * 15;
    const hasReqForm = !!getRequiredForm(skill);
    const reqForm = getRequiredForm(skill);
    const isFormOk = true; // a form skill shifts the Druid into its form on cast

    // Requirements analysis
    const req = checkGemRequirements(skill, playerStats, equippedWeapon);
    const pLvl = req.lvl;
    const pStr = req.str;
    const pDex = req.dex;
    const pCon = req.con;
    const pInt = req.int;
    const pWis = req.wis;
    const pCha = req.cha;

    const reqBadges = [];
    reqBadges.push({ label: t('Lv {n}', { n: skill.reqLvl || 1 }), ok: req.levelOk });
    if (skill.reqStr > 0) reqBadges.push({ label: `${skill.reqStr} ${t('STR')}`, ok: req.strOk });
    if (skill.reqDex > 0) reqBadges.push({ label: `${skill.reqDex} ${t('DEX')}`, ok: req.dexOk });
    if (skill.reqCon > 0) reqBadges.push({ label: `${skill.reqCon} ${t('CON')}`, ok: req.conOk });
    if (skill.reqInt > 0) reqBadges.push({ label: `${skill.reqInt} ${t('INT')}`, ok: req.intOk });
    if (skill.reqWis > 0) reqBadges.push({ label: `${skill.reqWis} ${t('WIS')}`, ok: req.wisOk });
    if (skill.reqCha > 0) reqBadges.push({ label: `${skill.reqCha} ${t('CHA')}`, ok: req.chaOk });
    if (skill.reqWeapon && skill.reqWeapon !== 'any') {
      reqBadges.push({ label: t(getWeaponRequirementName(skill.reqWeapon)), ok: req.weaponOk });
    }

    const allReqsMet = req.ok && isFormOk;
    const unmetWarnings = [];
    if (!req.levelOk) unmetWarnings.push(t('Needs Lv {n} (You: {have})', { n: skill.reqLvl, have: pLvl }));
    if (!req.strOk) unmetWarnings.push(t('Needs {n} STR (You: {have})', { n: skill.reqStr, have: pStr }));
    if (!req.dexOk) unmetWarnings.push(t('Needs {n} DEX (You: {have})', { n: skill.reqDex, have: pDex }));
    if (!req.conOk) unmetWarnings.push(t('Needs {n} CON (You: {have})', { n: skill.reqCon, have: pCon }));
    if (!req.intOk) unmetWarnings.push(t('Needs {n} INT (You: {have})', { n: skill.reqInt, have: pInt }));
    if (!req.wisOk) unmetWarnings.push(t('Needs {n} WIS (You: {have})', { n: skill.reqWis, have: pWis }));
    if (!req.chaOk) unmetWarnings.push(t('Needs {n} CHA (You: {have})', { n: skill.reqCha, have: pCha }));
    if (!req.weaponOk) unmetWarnings.push(t('Needs {what}', { what: t(getWeaponRequirementName(skill.reqWeapon)) }));
    if (!isFormOk) unmetWarnings.push(t('Requires {form} Form', { form: t(reqForm).toUpperCase() }));

    const reqBlockH = 34 + (unmetWarnings.length > 0 ? 18 : 0);
    const dmgLineText = damageLine(skill, (equippedWeapon && Number(equippedWeapon.damage)) || 0);
    const cardH = 135 + (dmgLineText ? 15 : 0) + reqBlockH + descH + (hasReqForm ? 20 : 0) + (skill.channeled ? 18 : 0) + (synergyLines(skill).length ? synergyLines(skill).length * 13 + 4 : 0);

    // Calculate positioning with screen bounds clamping
    let cardX = cursorX + 16;
    let cardY = cursorY + 16;
    if (cardX + cardW > GAME_WIDTH - 10) cardX = cursorX - cardW - 10;
    if (cardY + cardH > GAME_HEIGHT - 10) cardY = GAME_HEIGHT - cardH - 10;
    if (cardX < 10) cardX = 10;
    if (cardY < 10) cardY = 10;

    // Background panel (Dark glassmorphic with glowing border)
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, 6);
    else ctx.rect(cardX, cardY, cardW, cardH);

    const grad = ctx.createLinearGradient(cardX, cardY, cardX, cardY + cardH);
    grad.addColorStop(0, 'rgba(20, 14, 35, 0.97)');
    grad.addColorStop(1, 'rgba(10, 6, 20, 0.98)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.strokeStyle = allReqsMet ? (skill.iconColor || '#a855f7') : '#f43f5e';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // 1. Header: Emoji Icon + English Name
    const sName = t(skill.nameEn || skill.name || 'Ability');
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillStyle = '#ffffff';
    const tipImg = artIcon(this.gameArt, 'skill', skill.id);
    if (tipImg) {
      drawIconFit(ctx, tipImg, cardX + pad, cardY + pad - 1, 16);
      ctx.fillText(sName, cardX + pad + 21, cardY + pad);
    } else {
      ctx.fillText(`${skill.icon || '⚔️'}  ${sName}`, cardX + pad, cardY + pad);
    }

    // Class & Type subtitle
    const sType = t(skill.type ? skill.type.toUpperCase() : 'SKILL');
    const sClass = skill.class ? t(skill.class) : t('UNIVERSAL');
    ctx.font = '10px monospace';
    ctx.fillStyle = skill.iconColor || '#c084fc';
    ctx.fillText(`${sClass} · ${sType}`, cardX + pad, cardY + pad + 18);

    // Divider 1
    const div1Y = cardY + pad + 32;
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.3)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cardX + pad, div1Y);
    ctx.lineTo(cardX + cardW - pad, div1Y);
    ctx.stroke();

    // 2. Metrics Grid: Damage, Cost, Cooldown, Range, Element
    const dmgInfo = resolveSkillDamage(skill, playerPools);
    const costKind = t((skill.costType || 'mana').toUpperCase());
    const costText = skill.channeled ? t('{n}/s {kind} (Ramping)', { n: (skill.cost || 0) * 4, kind: costKind }) : `${skill.cost || 0}${skill.costPct ? '%' : ''} ${costKind}`;
    const cdText = skill.channeled ? t('Channeled (Focus x1–x8)') : (skill.cooldown ? t('{n}s', { n: skill.cooldown }) : t('None'));
    const rangeText = skill.range ? t('{n} px', { n: skill.range }) : (skill.type === 'melee' ? t('Melee (80)') : t('Self'));
    const elemText = t((skill.element || (skill.class === 'Archer' ? 'Physical' : 'Arcane')).toUpperCase());
    // Labels in Ukrainian are wider than the fixed English offsets: measure them.
    ctx.font = '10px sans-serif';
    const labelOff = (label, fixed) => (getLang() === 'en' ? fixed : Math.max(fixed, Math.ceil(ctx.measureText(label).width) + 6));

    const mY1 = div1Y + 7;
    const mY2 = mY1 + 15;
    const mY3 = mY2 + 15;
    const col2X = cardX + cardW / 2 + 4;

    ctx.font = '10px sans-serif';
    // Row 1: Damage & Element
    ctx.fillStyle = '#94a3b8';
    const lDamage = t('Damage:'), lElement = t('Element:'), lCost = t('Cost:'), lCooldown = t('Cooldown:'), lRange = t('Range:');
    const off1 = Math.max(labelOff(lDamage, 48), labelOff(lCost, 48), labelOff(lRange, 48));
    ctx.fillText(lDamage, cardX + pad, mY1);
    ctx.fillStyle = dmgInfo.base === 0 ? '#4ade80' : '#f87171';
    ctx.fillText(`💥 ${dmgInfo.text}`, cardX + pad + off1, mY1);

    ctx.fillStyle = '#94a3b8';
    ctx.fillText(lElement, col2X, mY1);
    ctx.fillStyle = skill.iconColor || '#f8fafc';
    ctx.fillText(elemText, col2X + labelOff(lElement, 46), mY1);

    // Row 2: Cost & Cooldown
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(lCost, cardX + pad, mY2);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(costText, cardX + pad + off1, mY2);

    ctx.fillStyle = '#94a3b8';
    ctx.fillText(lCooldown, col2X, mY2);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(cdText, col2X + labelOff(lCooldown, 54), mY2);

    // Row 3: Range
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(lRange, cardX + pad, mY3);
    ctx.fillStyle = '#f8fafc';
    ctx.fillText(rangeText, cardX + pad + off1, mY3);

    // The attribute this skill's damage grows with, in the free half of the Range row.
    const scalesText = scalesWithLine(skill);
    if (scalesText) {
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(scalesText, col2X, mY3);
    }

    let mYEnd = mY3;
    if (dmgLineText) {
      mYEnd = mY3 + 15;
      ctx.fillStyle = '#fbbf24';
      ctx.fillText(dmgLineText, cardX + pad, mYEnd, cardW - pad * 2);
    }

    // Divider 2
    const div2Y = mYEnd + 16;
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.3)';
    ctx.beginPath();
    ctx.moveTo(cardX + pad, div2Y);
    ctx.lineTo(cardX + cardW - pad, div2Y);
    ctx.stroke();

    // 3. Requirements Section (Level, Stats, Weapon, Form)
    const reqY = div2Y + 6;
    ctx.font = 'bold 10px sans-serif';
    ctx.fillStyle = '#94a3b8';
    const lRequires = t('Requires:');
    ctx.fillText(lRequires, cardX + pad, reqY);

    let badgeCurX = cardX + pad + labelOff(lRequires, 54);
    ctx.font = '10px monospace';
    for (let bIdx = 0; bIdx < reqBadges.length; bIdx++) {
      const b = reqBadges[bIdx];
      ctx.fillStyle = b.ok ? '#34d399' : '#fb7185';
      ctx.fillText(b.label, badgeCurX, reqY);
      badgeCurX += ctx.measureText(b.label).width;
      if (bIdx < reqBadges.length - 1) {
        ctx.fillStyle = '#64748b';
        ctx.fillText(' · ', badgeCurX, reqY);
        badgeCurX += ctx.measureText(' · ').width;
      }
    }

    let nextY = reqY + 14;
    if (unmetWarnings.length > 0) {
      ctx.font = 'bold 10px sans-serif';
      ctx.fillStyle = '#fb7185';
      ctx.fillText(`⚠️ ${t('Unmet: {list}', { list: unmetWarnings.join(', ') })}`, cardX + pad, nextY, cardW - pad * 2);
      nextY += 15;
    }

    // Divider 3
    const div3Y = nextY + 4;
    ctx.strokeStyle = 'rgba(168, 85, 247, 0.3)';
    ctx.beginPath();
    ctx.moveTo(cardX + pad, div3Y);
    ctx.lineTo(cardX + cardW - pad, div3Y);
    ctx.stroke();

    // 4. Description Paragraph
    ctx.font = '11px sans-serif';
    ctx.fillStyle = '#cbd5e1';
    for (let i = 0; i < descLines.length; i++) {
      ctx.fillText(descLines[i], cardX + pad, div3Y + 7 + i * 15);
    }

    // 5. Form Requirement (if Druid form required)
    let extraY = div3Y + 7 + descLines.length * 15 + 4;
    for (const synLine of synergyLines(skill)) { ctx.font = '10px sans-serif'; ctx.fillStyle = '#94a3b8'; ctx.fillText(synLine, cardX + pad, extraY); extraY += 13; }
    if (synergyLines(skill).length) extraY += 4;
    if (hasReqForm) {
      ctx.font = 'bold 10px monospace';
      ctx.fillStyle = isFormOk ? '#34d399' : '#facc15';
      ctx.fillText(`🔒 ${t('Requires: {form} FORM', { form: t(reqForm).toUpperCase() })}`, cardX + pad, extraY);
      extraY += 16;
    }

    if (skill.channeled) {
      ctx.font = 'italic 10px sans-serif';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText(t('⚡ Focus: +15% Dmg/stack (up to +120%), cost ramps over time'), cardX + pad, extraY);
    }

    ctx.restore();
  }

  // Decide what the inspect card is showing this frame, and lay it out.
  //
  // Split out of renderChunked so the pinned-target lookup and the "panel is
  // open" suppression are one readable block rather than another twenty lines
  // inside a 200-line method. Writes three fields:
  //   _inspectHoverKey  what a click would pin (read by Game's mousedown)
  //   _inspectTarget    the resolved drawable, or null
  //   _inspectLayout    the card geometry, or null
  _resolveInspect(inspect, drawables, panelOpen) {
    this._inspectHoverKey = null;
    this._inspectTarget = null;
    this._inspectLayout = null;
    if (!inspect || !inspect.enabled || panelOpen) return;
    const cx = inspect.cursorX, cy = inspect.cursorY;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !inspect.camera) return;

    const point = canvasToCameraPoint(cx, cy, inspect.camera);
    const hover = pickDrawable(drawables, point, inspect.entityDefs);
    this._inspectHoverKey = targetKey(hover);

    // Hover wins over a pin: pointing at something new is an unambiguous
    // request to look at THAT, and making the player un-pin first would be a
    // mode nobody asked for.
    let target = hover;
    // A pinned target is re-found by key every frame rather than being held as
    // an object reference — CreatureManager replaces nothing but does DELETE a
    // creature that leaves the neighbourhood, and holding the reference would
    // keep drawing a card for something no longer in the world.
    if (!target && inspect.pinnedKey) {
      target = drawables.find((d) => targetKey(d) === inspect.pinnedKey) || null;
    }
    if (!target) return;

    const desc = describeTarget(target, {
      entityDefs: inspect.entityDefs,
      itemTypes: inspect.itemTypes,
      localPlayer: inspect.localPlayer,
    });
    if (!desc) return;

    // Anchor at the cursor while hovering; at the target itself when the card
    // is only up because it was pinned, so a pinned card does not trail the
    // pointer across the screen attached to nothing.
    let ax = cx, ay = cy;
    if (!hover) {
      const r = drawableScreenRect(target, inspect.entityDefs);
      if (r) {
        const off = canvasToCameraPoint(0, 0, inspect.camera);
        ax = r.x + r.w / 2 - off.x;
        ay = r.y - off.y;
      }
    }
    this._inspectTarget = target;
    this._inspectLayout = layoutCard(desc, ax, ay, GAME_WIDTH, GAME_HEIGHT);
  }

  // Paint the geometry inspect.layoutCard produced. Deliberately dumb: every
  // number it draws was decided by the pure module, so a layout bug is
  // reproducible in a unit test instead of only in a screenshot.
  drawInspectCard(layout) {
    const ctx = this.ctx;
    const { box } = layout;
    ctx.save();
    ctx.translate(box.x, box.y);

    ctx.fillStyle = "rgba(12,14,24,0.92)";
    ctx.strokeStyle = "rgba(150,160,200,0.45)";
    ctx.lineWidth = 1;
    ctx.fillRect(0, 0, box.w, box.h);
    ctx.strokeRect(0.5, 0.5, box.w - 1, box.h - 1);

    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";

    // Title, clipped to the space left of the badge so a long creature name
    // cannot run under it.
    if (layout.title) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(CARD_PAD_X, 0, layout.titleMaxW, box.h);
      ctx.clip();
      ctx.font = `bold ${layout.title.size}px sans-serif`;
      ctx.fillStyle = "#f4f6ff";
      ctx.fillText(layout.title.text, CARD_PAD_X, layout.title.y);
      ctx.restore();
    }

    // The aggression badge: a filled pill in the TOP-RIGHT corner, coloured by
    // tier so it reads at a glance without being read.
    if (layout.badge) {
      const b = layout.badge;
      const bx = box.w - CARD_PAD_X - b.w;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = 0.22;
      ctx.fillRect(bx, b.y, b.w, b.h);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = b.color;
      ctx.strokeRect(bx + 0.5, b.y + 0.5, b.w - 1, b.h - 1);
      ctx.font = `bold ${b.size}px sans-serif`;
      ctx.fillStyle = b.color;
      ctx.textAlign = "center";
      ctx.fillText(b.text, bx + b.w / 2, b.y + b.h - 5);
      ctx.textAlign = "left";
    }

    if (layout.subtitle) {
      ctx.font = `${layout.subtitle.size}px sans-serif`;
      ctx.fillStyle = "#9aa3c7";
      ctx.fillText(layout.subtitle.text, CARD_PAD_X, layout.subtitle.y);
    }

    for (const line of layout.lines) {
      ctx.font = `${line.size}px sans-serif`;
      ctx.fillStyle = "#c8cee8";
      ctx.fillText(line.text, CARD_PAD_X, line.y);
    }

    // HP on the upper row, MP on the lower one — thin labelled strips rather
    // than orbs, so both fit in a card this size.
    for (const bar of layout.bars) {
      ctx.font = `bold ${CARD_BAR_LABEL}px sans-serif`;
      ctx.fillStyle = "#8b93b5";
      ctx.fillText(bar.label, bar.x, bar.y + bar.h);
      const tx = bar.x + 18;
      const tw = bar.w - 18;
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      ctx.fillRect(tx, bar.y, tw, bar.h);
      if (bar.pct > 0) {
        ctx.fillStyle = bar.color;
        ctx.fillRect(tx, bar.y, Math.max(1, tw * bar.pct), bar.h);
      }
      ctx.strokeStyle = "rgba(0,0,0,0.55)";
      ctx.strokeRect(tx + 0.5, bar.y + 0.5, tw - 1, bar.h - 1);
      ctx.font = `${CARD_BAR_LABEL}px sans-serif`;
      ctx.fillStyle = "#c8cee8";
      ctx.fillText(bar.text, tx + tw + 6, bar.y + bar.h);
    }

    ctx.restore();
  }

  // AoE detonation rings: each expands from nothing to its full world radius
  // and fades out over its lifetime. Drawn inside the camera transform, right
  // after the projectiles, so a blast sits where its shot ended.
  drawBlasts(blasts) {
    if (!blasts || blasts.length === 0) return;
    const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    this.ctx.save();
    for (const b of blasts) {
      const t = blastProgress(b, now);
      // Same conversion as the projectile draw above — worldToScreen returns
      // the tile diamond's CENTRE, and the anchor lift puts the ring at the
      // height its own shot was flying at (SOMET-326: inherited from the
      // projectile, no longer half a tile) rather than flat on the ground.
      // Do not add any further offset: doing so is what put markers a tile
      // away from their subject in an earlier slice.
      const s = worldToScreen(b.x, b.y);
      const cy = anchorY(s.y, b.o);
      // A world circle projects to a 2:1 ellipse, not a circle — drawing an
      // arc here would claim a blast reaches further north/south than it does.
      const rx = blastScreenRadiusX(b.radius) * t;
      if (rx <= 0) continue;
      this.ctx.globalAlpha = 1 - t;
      this.ctx.strokeStyle = elementColor(b.element);
      this.ctx.lineWidth = 3;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, cy, rx, rx / 2, 0, 0, Math.PI * 2);
      this.ctx.stroke();
    }
    this.ctx.restore();
  }

  // The glow around the weapon in an enchanted hand. The game draws no weapon sprite,
  // so the aura is anchored at the weapon hand: the body's centre shifted toward the
  // side the player faces. One drawImage plus a few sparks per player (weaponGlow.js),
  // so a crowded room costs a handful of blits.
  _drawWeaponGlows(player, remotePlayers, cfg) {
    const opts = {
      minLevel: cfg && cfg.glowMinLevel, fireLevel: cfg && cfg.glowFireLevel, maxLevel: cfg && cfg.maxLevel,
      // No screen-bounds cull here: these coordinates are in world-projection space
      // (the camera transform is applied to the context), so canvas pixels would cull
      // the wrong things. Only players holding a +N weapon get here at all.
    };
    const draw = (p, phase) => {
      const level = p && p.enchant;
      if (!(level > 0)) return;                     // the overwhelming common case: nothing to do
      const s = worldToScreen(p.x, p.y);
      if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return;
      const hand = handOffset(p.facing);
      drawWeaponGlow(this.ctx, s.x + hand.dx, s.y - 22 + hand.dy, level, this.nowMs, { ...opts, phase });
    };
    draw(player, 0);
    if (remotePlayers) {
      let i = 1;
      for (const [, p] of remotePlayers) draw(p, i++ * 1.3);   // out of phase, so a crowd does not pulse as one
    }
  }

  // Character buff auras (players' active buffs that have a buff_visuals row).
  // Ground ones lie flat on the feet point, sized by the buff's real radius;
  // body ones are a shell centred on the drawn figure. One visible buff draws
  // opaque; with several, the main one draws at main_opacity, the rest at
  // other_opacity (core/buffAuras.js). A buff without a loaded sheet falls back
  // to a ring (ground) or a radial glow (body) in its colour. A dead player
  // (hp <= 0) draws none. Runs every frame over every player, so it allocates
  // nothing per buff: the glow gradient is cached per colour and drawn through
  // a translate/scale.
  _drawBuffGround(player, remotePlayers) {
    this._drawBuffPass(player, remotePlayers, true);
  }

  _drawBuffBodies(player, remotePlayers) {
    this._drawBuffPass(player, remotePlayers, false);
  }

  _drawBuffPass(player, remotePlayers, ground) {
    const visuals = this.buffVisuals;
    if (!visuals) return;
    this._buffSaved = false;
    this._drawBuffsOf(player, visuals, ground);
    if (remotePlayers) for (const p of remotePlayers.values()) this._drawBuffsOf(p, visuals, ground);
    if (this._buffSaved) {
      this.ctx.restore();
      this._buffSaved = false;
    }
  }

  _drawBuffsOf(p, visuals, ground) {
    const buffs = p && p.buffs;
    if (!Array.isArray(buffs) || buffs.length === 0) return;
    if (p.hp !== undefined && p.hp !== null && !(Number(p.hp) > 0)) return;
    let count = 0;
    for (let i = 0; i < buffs.length; i++) {
      const b = buffs[i];
      if (b && b.id && Object.prototype.hasOwnProperty.call(visuals, b.id)) count++;
    }
    if (count === 0) return;
    const mainId = count > 1 ? this._mainBuffOf(buffs, visuals) : null;
    const ctx = this.ctx;
    const elapsed = Number(this.nowMs) || 0;
    let fx = NaN, fy = NaN, dh = 0;
    for (let i = 0; i < buffs.length; i++) {
      const b = buffs[i];
      if (!b || !b.id || !Object.prototype.hasOwnProperty.call(visuals, b.id)) continue;
      const v = visuals[b.id];
      if (!v || (v.placement === "ground") !== ground) continue;
      if (Number.isNaN(fx)) {
        // The feet point and drawn height drawCreature uses for this player.
        const w = p.width || 64, h = p.height || 64;
        const s = worldToScreen(p.x + w / 2, p.y + h / 2);
        if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return;
        fx = s.x;
        fy = s.y;
        dh = h * appearanceDrawScale(p.imageKey || "player");
      }
      if (!this._buffSaved) { ctx.save(); this._buffSaved = true; }
      ctx.globalAlpha = buffOpacity(count, b.id === mainId, this.buffVisualSettings);
      const sheet = this._buffSheet(v);
      let frame = 0;
      if (sheet) {
        const fpsRaw = Number(v.sprite_fps);
        const fps = Number.isFinite(fpsRaw) && fpsRaw > 0 ? fpsRaw : 10;
        frame = Math.floor((elapsed * fps) / 1000) % sheet.frames;
      }
      if (ground) {
        const r = blastScreenRadiusX(groundRadius(b, v));
        if (!(r > 0)) continue;
        if (sheet) {
          // Flat on the ground: the cell is w x w*aspect in its own frame, squashed 2:1.
          const w = 2 * r;
          const angle = needsUnspin("buff") ? unspinAngle(frame, sheet.frames) : 0;
          this._blitBuffSheet(sheet, v, frame, fx, fy, w, w * sheet.aspect, 0.5, angle);
        } else {
          ctx.strokeStyle = this._buffColor(b.id, v);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(fx, fy, r, r / 2, 0, 0, TWO_PI);
          ctx.stroke();
        }
      } else {
        const h = bodyScale(v) * dh;
        if (!(h > 0)) continue;
        const cy = fy - dh / 2;
        if (sheet) {
          const w = h / sheet.aspect;
          const angle = needsUnspin("buff") ? unspinAngle(frame, sheet.frames) : 0;
          this._blitBuffSheet(sheet, v, frame, fx, cy, w, h, 1, angle);
        } else {
          const r = h / 2;
          ctx.save();
          ctx.translate(fx, cy);
          ctx.scale(r, r);
          ctx.fillStyle = this._buffGlow(this._buffColor(b.id, v));
          ctx.beginPath();
          ctx.arc(0, 0, 1, 0, TWO_PI);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  // Amber Stance overlay for every player: sealed (snapshot carries `amber`)
  // draws at full strength (a sheet at AMBER_SPRITE_ALPHA, so the character
  // shows through) with a seconds countdown above it; a player
  // whose amber just left the snapshot fades out over AMBER_FADE_MS (fades map,
  // kept by Game). The approved sheet of the variant if one is loaded, else the
  // code fallback: a translucent rounded amber block with smoke at its base.
  // Allocates nothing per player: sheets are cached per row (_buffSheet).
  _drawAmber(player, remotePlayers, localUserId, statusVisuals, frameAt, fades) {
    const now = Number(this.nowMs) || 0;
    if (player) this._drawAmberOf(player, localUserId, statusVisuals, frameAt, fades, now);
    if (remotePlayers) {
      for (const p of remotePlayers.values()) {
        this._drawAmberOf(p, p && p.id, statusVisuals, frameAt, fades, now);
      }
    }
  }

  _drawAmberOf(p, id, statusVisuals, frameAt, fades, now) {
    if (!p) return;
    const a = p.amber;
    let alpha = 1;
    let variant;
    let fade = null;
    if (a) {
      variant = a.v ?? null;
    } else {
      fade = fades && id !== null && id !== undefined ? fades.get(id) : null;
      if (!fade) return;
      alpha = fadeAlpha(now - fade.at);
      if (!(alpha > 0)) return;
      variant = fade.v ?? null;
    }
    // The feet point and drawn box drawCreature uses for this player.
    const w = p.width || 64, h = p.height || 64;
    const s = worldToScreen(p.x + w / 2, p.y + h / 2);
    if (!s || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return;
    const k = appearanceDrawScale(p.imageKey || "player");
    const dw = w * k, dh = h * k;
    const fx = s.x, fy = s.y;
    const ctx = this.ctx;
    ctx.save();
    // The orbit, phased by the arrival (kept through the fade) so neighbours
    // are out of step: far half now, under the crystal; near half after it.
    const arrival = a ? a.a : fade ? fade.a : null;
    const phase = amberOrbitPhase(arrival);
    const rx = dh * AMBER_ORBIT_RX;
    orbitPoints(now, AMBER_ORBIT_MOTES, rx, rx / 2, phase, amberMoteBuf);
    const wrx = dh * AMBER_ORBIT_WISP_RX;
    orbitPoints(now, AMBER_ORBIT_WISPS, wrx, wrx / 2, phase + AMBER_ORBIT_WISP_PHASE, amberWispBuf);
    this._drawAmberOrbit(fx, fy, dh, alpha, false);
    ctx.globalAlpha = alpha;
    const row = amberSheetFor(variant, statusVisuals);
    const sheet = row ? this._buffSheet(row) : null;
    // Where the countdown sits: above the head for the fallback block (its top
    // is ~fy - dh), above the crystal's top face for a sheet.
    let topY = fy - dh;
    if (sheet) {
      const fpsRaw = Number(row.sprite_fps);
      const fps = Number.isFinite(fpsRaw) && fpsRaw > 0 ? fpsRaw : 10;
      const frame = Math.floor((now * fps) / 1000) % sheet.frames;
      const sh = dh * AMBER_SPRITE_CELL;
      const sw = sh / sheet.aspect;
      const angle = needsUnspin("status") ? unspinAngle(frame, sheet.frames) : 0;
      // Cell centre placed so the crystal base lands on fy; the un-spin turns
      // about the cell centre, which is the strip's own centre of rotation.
      const cy = fy - (AMBER_SPRITE_BASE - 0.5) * sh;
      ctx.globalAlpha = alpha * AMBER_SPRITE_ALPHA;
      this._blitBuffSheet(sheet, row, frame, fx, cy, sw, sh, 1, angle);
      topY = fy - (AMBER_SPRITE_BASE - AMBER_SPRITE_TOP) * sh;
    } else {
      this._drawAmberFallback(fx, fy, dw, dh, alpha, now);
    }
    this._drawAmberOrbit(fx, fy, dh, alpha, true);
    ctx.restore();
    if (a) this._drawAmberCountdown(a, fx, topY, frameAt, now);
  }

  // One pass of the orbit (points already filled by _drawAmberOf): the far
  // half (front=false) before the crystal, the near half after it, larger and
  // brighter. Wisps under the motes; a soft glow disc under each mote's core.
  _drawAmberOrbit(fx, fy, dh, alpha, front) {
    const ctx = this.ctx;
    const k = front ? 1 : 0;
    const size = AMBER_ORBIT_SIZE[k];
    const lift = dh * AMBER_ORBIT_WISP_LIFT;
    const wr = dh * AMBER_WISP_R * size;
    ctx.fillStyle = AMBER_WISP;
    ctx.globalAlpha = alpha * AMBER_ORBIT_WISP_A[k];
    for (let i = 0; i < AMBER_ORBIT_WISPS; i++) {
      const p = amberWispBuf[i];
      if (p.front !== front) continue;
      ctx.beginPath();
      ctx.ellipse(fx + p.x, fy + p.y - lift, wr, wr * 0.5, 0, 0, TWO_PI);
      ctx.fill();
    }
    const mr = dh * AMBER_MOTE_R * size;
    for (let i = 0; i < AMBER_ORBIT_MOTES; i++) {
      const p = amberMoteBuf[i];
      if (p.front !== front) continue;
      const x = fx + p.x, y = fy + p.y;
      ctx.fillStyle = AMBER_MOTE_GLOW;
      ctx.globalAlpha = alpha * AMBER_ORBIT_GLOW_A[k];
      ctx.beginPath();
      ctx.arc(x, y, mr * 2.4, 0, TWO_PI);
      ctx.fill();
      ctx.fillStyle = AMBER_MOTE;
      ctx.globalAlpha = alpha * AMBER_ORBIT_CORE_A[k];
      ctx.beginPath();
      ctx.arc(x, y, mr, 0, TWO_PI);
      ctx.fill();
    }
  }

  // The code-drawn amber: a translucent rounded block a little larger than the
  // figure (so the character stays visible inside), a shine strip and a bright
  // edge, plus a few smoke puffs drifting up and out from its base.
  _drawAmberFallback(fx, fy, dw, dh, alpha, now) {
    const ctx = this.ctx;
    const bw = dw * 0.92;
    const bh = dh * 1.06;
    const bx = fx - bw / 2;
    const by = fy + dh * 0.05 - bh;
    const r = bw * 0.2;
    ctx.fillStyle = AMBER_FILL;
    roundedRectPath(ctx, bx, by, bw, bh, r);
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = AMBER_EDGE;
    ctx.stroke();
    ctx.fillStyle = AMBER_SHINE;
    roundedRectPath(ctx, bx + bw * 0.12, by + bh * 0.08, bw * 0.13, bh * 0.55, bw * 0.06);
    ctx.fill();
    // Smoke: each puff rises and swells over its own cycle, out of phase with
    // the others, fading as it goes.
    const baseY = by + bh;
    const t = now / 1000;
    ctx.fillStyle = AMBER_SMOKE;
    for (let i = 0; i < AMBER_PUFFS; i++) {
      const phase = (t * 0.4 + i / AMBER_PUFFS) % 1;
      const side = i - (AMBER_PUFFS - 1) / 2;
      const x = fx + side * bw * 0.32 + side * phase * bw * 0.12 + Math.sin(t * 1.3 + i * 1.7) * bw * 0.04;
      const y = baseY - phase * dh * 0.25;
      const pr = bw * (0.1 + phase * 0.09);
      ctx.globalAlpha = alpha * 0.5 * (1 - phase);
      ctx.beginPath();
      ctx.ellipse(x, y, pr, pr * 0.6, 0, 0, TWO_PI);
      ctx.fill();
    }
  }

  // Whole seconds left, above `headY` -- the head for the fallback block, the
  // crystal's top for a sheet (both above the hp bar / name tag that sit at
  // drawY - 8 .. drawY - 4). The server's ms, ticked down locally
  // between frames and never below 0.
  _drawAmberCountdown(a, cx, headY, frameAt, now) {
    const text = countdownText(amberRemainingMs(a, frameAt, now));
    const ly = headY - 22;
    const entry = this._labelCache ? this._labelCache.get(text, AMBER_COUNT_STYLE) : null;
    if (drawCachedLabel(this.ctx, entry, cx, ly)) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.font = AMBER_COUNT_STYLE.font;
    ctx.textAlign = "center";
    ctx.lineWidth = AMBER_COUNT_STYLE.lineWidth;
    ctx.strokeStyle = AMBER_COUNT_STYLE.strokeStyle;
    ctx.fillStyle = AMBER_COUNT_STYLE.fillStyle;
    ctx.strokeText(text, cx, ly);
    ctx.fillText(text, cx, ly);
    ctx.restore();
  }

  // The loaded sheet of a buff visual row, or null. Same geometry as _vfxSheet,
  // but cached per row: a hit allocates nothing.
  _buffSheet(v) {
    // SOMET-768: buff/status art off -> every caller draws its glow / crystal fallback.
    // SOMET-769: so does a row the admin set to draw as code.
    if (!this._animOn("buffs") || !v || v.display === "code") return null;
    let entry = buffSheetCache.get(v);
    if (!entry) {
      entry = { key: spriteKey(v), img: null, w: 0, h: 0, frames: 1, cellW: 0, aspect: 1 };
      buffSheetCache.set(v, entry);
    }
    if (!entry.key || !this.imageManager) return null;
    const img = this.imageManager.get(entry.key);
    if (!img) return null;
    if (img !== entry.img) {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      entry.img = img;
      entry.w = w > 0 ? w : 0;
      entry.h = h > 0 ? h : 0;
      entry.frames = spriteFrameCount(v);
      entry.cellW = Math.floor(entry.w / entry.frames);
      entry.aspect = entry.h / Math.max(1, entry.cellW);
    }
    return entry.w > 0 && entry.h > 0 && entry.cellW > 0 ? entry : null;
  }

  // One frame of a cached buff/status sheet centred on (cx, cy), dw x dh in the cell's own
  // frame, squashed vertically by `squash` (0.5 for a flat ground aura) and turned back by
  // `angle` (core/unspin.js: box `aura` strips spin). _blitSprite's blend and smoothing
  // rules, with the source rect computed inline (no object per draw).
  _blitBuffSheet(sheet, v, frame, cx, cy, dw, dh, squash, angle) {
    const ctx = this.ctx;
    const smoothing = ctx.imageSmoothingEnabled;
    const comp = ctx.globalCompositeOperation;
    ctx.imageSmoothingEnabled = true;
    if (v.sprite_additive === true) ctx.globalCompositeOperation = "lighter";
    drawUnspunCell(ctx, sheet.img, frame * sheet.cellW, 0, sheet.cellW, sheet.h, cx, cy, dw, dh, squash, angle);
    ctx.globalCompositeOperation = comp;
    ctx.imageSmoothingEnabled = smoothing;
  }

  _mainBuffOf(buffs, visuals) {
    if (buffMainMemoVisuals !== visuals) {
      buffMainMemo = new WeakMap();
      buffMainMemoVisuals = visuals;
    }
    if (buffMainMemo.has(buffs)) return buffMainMemo.get(buffs);
    const id = mainBuffId(visibleBuffs(buffs, visuals), visuals, this.skillsById);
    buffMainMemo.set(buffs, id);
    return id;
  }

  // The row's colour, else the skill's icon colour, else white.
  _buffColor(id, v) {
    if (v && typeof v.color === "string" && HEX6.test(v.color)) return v.color;
    const skill = this.skillsById && typeof this.skillsById.get === "function" ? this.skillsById.get(id) : null;
    const icon = skill && skill.iconColor;
    return typeof icon === "string" && HEX6.test(icon) ? icon : "#ffffff";
  }

  // A unit radial glow (centre 0,0, radius 1) in `color`, built once per colour
  // per context; callers translate/scale it onto the figure.
  _buffGlow(color) {
    if (!this._buffGlowCache || this._buffGlowCtx !== this.ctx) {
      this._buffGlowCache = new Map();
      this._buffGlowCtx = this.ctx;
    }
    let g = this._buffGlowCache.get(color);
    if (!g) {
      g = this.ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, withAlpha(color, 0.55));
      g.addColorStop(0.6, withAlpha(color, 0.25));
      g.addColorStop(1, withAlpha(color, 0));
      this._buffGlowCache.set(color, g);
    }
    return g;
  }

  // SOMET-523. The leech aura's ground ring, for the local player and for any
  // remote player carrying one.
  //
  // Drawn on the GROUND PLANE, under the actors, because it marks an area
  // rather than a body -- and as a 2:1 ellipse, the same projection every
  // other ground circle here uses. A stroked circle would claim the aura
  // reaches further north/south than it leeches.
  //
  // The radius arrives RESOLVED from the server (world.js's snapshot), so the
  // client never needs the passive catalog to know how big the ring is, and
  // the ring is exactly the area the server's heal counted -- both come from
  // auraRadiusOf.
  _drawAuraRings(player, remotePlayers) {
    const draw = (p) => {
      const g = auraRingGeometry(p, worldToScreen);
      if (!g) return;                       // null covers absent, 0, NaN and negatives
      this.ctx.beginPath();
      this.ctx.ellipse(g.x, g.y, g.rx, g.ry, 0, 0, Math.PI * 2);
      this.ctx.stroke();
    };
    this.ctx.save();
    this.ctx.strokeStyle = "#b91c1c";
    this.ctx.lineWidth = 2;
    this.ctx.globalAlpha = 0.55;
    draw(player);
    if (remotePlayers) for (const [, p] of remotePlayers) draw(p);
    this.ctx.restore();
  }

  // SOMET-528. The ground a swing swept and is still burning.
  //
  // Drawn as a WEDGE on the iso ground plane -- the same 2:1 projection every
  // other ground shape here uses -- so it reads as the area it damages rather
  // than as a flat pie chart pasted on the screen. Fades with its remaining
  // lifetime, which the server sends resolved so the client needs no
  // synchronised clock.
  _drawWaves(waves) {
    if (!waves || waves.length === 0) return;
    this.ctx.save();
    for (const v of waves) {
      const s = worldToScreen(v.x, v.y);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const rx = blastScreenRadiusX(v.reach);
      if (!(rx > 0)) continue;                       // also rejects NaN
      // The aim vector's screen angle, so the wedge points where the swing did.
      const tip = worldToScreen(v.x + v.nx * v.reach, v.y + v.ny * v.reach);
      const mid = Math.atan2((tip.y - s.y) * 2, tip.x - s.x);
      const half = Math.min(Math.PI, v.arc / 2);
      // Newer waves are stronger; a wave in its last moments is nearly gone.
      const life = Math.max(0, Math.min(1, v.ms / 2000));
      this.ctx.globalAlpha = 0.10 + 0.22 * life;
      this.ctx.fillStyle = elementColor(v.el);
      this.ctx.beginPath();
      this.ctx.moveTo(s.x, s.y);
      this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, mid - half, mid + half);
      this.ctx.closePath();
      this.ctx.fill();
    }
    this.ctx.restore();
  }

  // SOMET-608 (S6). A creature skill's wind-up, filling in over
  // `telegraphMs` before it lands -- "Browser: telegraph visible before a
  // slam lands" is this ticket's own acceptance line. Combines two
  // precedents already in this file rather than inventing a third
  // projection: the "ring" VFX shape's grow-WITHOUT-fade progress math (it
  // reads as a shockwave building up, not a detonation dying out -- exactly
  // the feeling a warning should give) with `_drawWaves`'s FILLED geometry
  // (a stroked outline alone reads as a boundary marker, not "this ground
  // is about to hurt"). `ms`/`telegraphMs` travel resolved from the server,
  // so no synchronised clock is needed to compute progress client-side.
  // Traps lying on the ground: a small disc (a tar pool is a wide dark one) with a
  // pulsing ring and a glyph, so a trap you laid can be seen.
  _drawTraps(traps) {
    if (!traps || traps.length === 0) return;
    this.ctx.save();
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 300);
    for (const t of traps) {
      const s = worldToScreen(t.x, t.y);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const style = TRAP_STYLE[t.kind] || TRAP_STYLE.bear;
      const rx = t.kind === 'tar' ? blastScreenRadiusX(t.radius) : Math.max(10, blastScreenRadiusX(t.radius) * 0.35);
      if (!(rx > 0)) continue;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
      this.ctx.fillStyle = style.color;
      this.ctx.globalAlpha = t.kind === 'tar' ? 0.55 : 0.35;
      this.ctx.fill();
      this.ctx.strokeStyle = style.color;
      this.ctx.lineWidth = 2;
      this.ctx.globalAlpha = 0.4 + 0.4 * pulse;
      this.ctx.stroke();
      if (style.glyph) {
        this.ctx.globalAlpha = 0.9;
        this.ctx.fillStyle = style.color;
        this.ctx.font = '14px sans-serif';
        this.ctx.textAlign = 'center';
        this.ctx.textBaseline = 'middle';
        this.ctx.fillText(style.glyph, s.x, s.y);
      }
    }
    this.ctx.restore();
  }

  // The ring that marks where a world boss fights: a faint dashed ellipse on the
  // ground, under everything, so players can see the arena and where it ends.
  _drawBossArena(arena) {
    if (!arena || !Number.isFinite(arena.x) || !Number.isFinite(arena.y) || !(arena.r > 0)) return;
    const s = worldToScreen(arena.x, arena.y);
    const rx = blastScreenRadiusX(arena.r);
    if (!Number.isFinite(s.x) || !Number.isFinite(s.y) || !(rx > 0)) return;
    const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 700);
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
    this.ctx.fillStyle = "#ef4444";
    this.ctx.globalAlpha = 0.04 + 0.03 * pulse;
    this.ctx.fill();
    this.ctx.setLineDash([14, 10]);
    this.ctx.strokeStyle = "#ef4444";
    this.ctx.lineWidth = 2;
    this.ctx.globalAlpha = 0.35 + 0.2 * pulse;
    this.ctx.stroke();
    this.ctx.restore();
  }

  // The wind behind a sprinter (core/sprintWind.js): thin light streaks along the motion
  // and a few dust puffs, fading in a third of a second.
  _drawSprintWind(particles) {
    if (!particles || particles.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    ctx.lineCap = 'round';
    for (const p of particles) {
      const a = windAlpha(p);
      if (!(a > 0.02)) continue;
      const head = worldToScreen(p.x, p.y);
      if (!Number.isFinite(head.x) || !Number.isFinite(head.y)) continue;
      if (p.kind === 'streak') {
        const tail = worldToScreen(p.x - p.ux * p.len, p.y - p.uy * p.len);
        ctx.globalAlpha = a * 0.55;
        ctx.strokeStyle = '#e6f3ff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(head.x, head.y);
        ctx.lineTo(tail.x, tail.y);
        ctx.stroke();
      } else {
        ctx.globalAlpha = a * 0.35;
        ctx.fillStyle = '#d8cdb5';
        ctx.beginPath();
        ctx.arc(head.x, head.y, p.len * (1 + p.age / p.life), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // Ground a boss skill left behind: lava pools, a ring of fire, a frost field. A disc (or a ring,
  // with its hole left clear) in the element's colour, breathing, fading out over its last second;
  // a sprite bound to the skill's cast effect is laid over it and loops. A "calm" patch (only
  // slows) is drawn cooler and fainter than ground that hurts, so the two read differently.
  _drawHazards(hazards, receivedAt) {
    if (!hazards || hazards.length === 0) return;
    const now = performance.now();
    const live = hazardsAt(hazards, receivedAt ? now - receivedAt : 0);
    if (live.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    for (const h of live) {
      const s = worldToScreen(h.x, h.y);
      const rx = blastScreenRadiusX(h.r);
      if (!(rx > 0) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const fade = Math.min(1, h.ms / 1000);
      const breathe = 0.5 + 0.5 * Math.sin(now / 320 + h.r);
      const color = h.calm ? "#8fdcff" : (elementColor(h.element) || "#ff6a00");
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
      const innerRx = h.inner > 0 ? blastScreenRadiusX(h.inner) : 0;
      if (innerRx > 0) {
        ctx.moveTo(s.x + innerRx, s.y);
        ctx.ellipse(s.x, s.y, innerRx, innerRx / 2, 0, 0, Math.PI * 2);
      }
      ctx.fillStyle = color;
      ctx.globalAlpha = (h.calm ? 0.16 : 0.24 + 0.1 * breathe) * fade;
      ctx.fill("evenodd");
      ctx.strokeStyle = color;
      ctx.lineWidth = h.calm ? 2 : 3;
      ctx.globalAlpha = (0.45 + 0.3 * breathe) * fade;
      ctx.stroke();
      const def = h.v && this.vfxDefs ? this.vfxDefs[h.v] : null;
      const sheet = this._vfxSheet(def);
      if (sheet && !(innerRx > 0)) {
        const loop = ((now / (Number(def.duration_ms) > 0 ? Number(def.duration_ms) : 600)) % 1 + 1) % 1;
        const w = rx * 2;
        const ht = (w * sheet.aspect) / 2;
        ctx.globalAlpha = 0.85 * fade;
        this._blitSprite(sheet, def, spriteFrameAt(def, loop), s.x - w / 2, s.y - ht / 2, w, ht);
      }
    }
    ctx.restore();
  }

  // A delayed explosion riding on a player: a ring the size of the blast that follows them, filling as
  // the fuse burns, so the answer (run from everyone) is visible on every player who carries one.
  _drawMarks(marks, actors) {
    if (!marks || marks.length === 0) return;
    const ctx = this.ctx;
    ctx.save();
    const now = performance.now();
    for (const m of marks) {
      const at = this._markPosition(m.userId, actors);
      if (!at) continue;
      const s = worldToScreen(at.x, at.y);
      const rx = blastScreenRadiusX(m.radius);
      if (!(rx > 0) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const p = markProgress(m);
      const flicker = 0.6 + 0.4 * Math.sin(now / (160 - 110 * p));
      const color = (m.v && this.vfxDefs && this.vfxDefs[m.v] && this.vfxDefs[m.v].color) || "#ffb347";
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 + 2 * p;
      ctx.globalAlpha = 0.5 + 0.4 * flicker;
      ctx.stroke();
      // the fuse: a disc growing from the middle out to the blast edge
      ctx.beginPath();
      ctx.ellipse(s.x, s.y, Math.max(1, rx * p), Math.max(0.5, (rx * p) / 2), 0, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.16 + 0.22 * p;
      ctx.fill();
    }
    ctx.restore();
  }

  // Where a marked player stands, in world units: the local player or a remote one; null when
  // they are not in view.
  _markPosition(userId, actors) {
    const uid = String(userId);
    const pl = actors && actors.player;
    const local = actors && actors.localUserId != null ? String(actors.localUserId) : (this.localUserId != null ? String(this.localUserId) : null);
    if (pl && local === uid) return { x: pl.x + (pl.width || 64) / 2, y: pl.y + (pl.height || 64) / 2 };
    const rem = actors && actors.remotePlayers;
    if (rem && rem.get && rem.has(uid)) {
      const rp = rem.get(uid);
      if (rp) return { x: rp.x + (rp.width || 64) / 2, y: rp.y + (rp.height || 64) / 2 };
    }
    return null;
  }

  _drawTelegraphs(telegraphs) {
    if (!telegraphs || telegraphs.length === 0) return;
    this.ctx.save();
    for (const t of telegraphs) {
      const s = worldToScreen(t.x, t.y);
      if (!Number.isFinite(s.x) || !Number.isFinite(s.y)) continue;
      const rx = blastScreenRadiusX(t.radius);
      if (!(rx > 0)) continue; // also rejects NaN
      const progress = Math.max(0, Math.min(1, 1 - t.ms / t.telegraphMs));
      // Starts at 30% of full size (visible the instant it appears, not a
      // zero-radius dot) and grows to 100% exactly as the cast lands.
      const fillRx = rx * (0.3 + 0.7 * progress);
      // SOMET-610 (S7): the skill's own vfx.telegraph binding tints the
      // fill -- this geometry (a filled area that GROWS over telegraph_ms)
      // has no equivalent among the 5 ordinary vfx_effects shapes
      // (arc/line/ring/burst/bolt are all momentary swing effects), so the
      // binding customises COLOR only; the fallback red keeps every
      // existing/un-bound skill looking exactly as it did before this slice.
      const color = (t.v && this.vfxDefs && this.vfxDefs[t.v] && this.vfxDefs[t.v].color) || (t.ult ? "#ff2e63" : "#ff4757");
      if (t.safe) {
        // A shelter (Meltdown): the circle that is SAFE, drawn whole from the first frame in green
        // and pulsing, so "run here" is unmistakable -- the danger is everywhere else.
        const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 180);
        this.ctx.beginPath();
        this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
        this.ctx.fillStyle = "#34d399";
        this.ctx.globalAlpha = 0.2 + 0.2 * pulse;
        this.ctx.fill();
        this.ctx.strokeStyle = "#a7f3d0";
        this.ctx.lineWidth = 3;
        this.ctx.globalAlpha = 0.6 + 0.4 * pulse;
        this.ctx.stroke();
        continue;
      }
      if (t.kind === 'line') {
        // A boss charge: the lane it will run, drawn as a band from the boss to
        // its end point, filling along its length as the wind-up elapses.
        const e = worldToScreen(t.ex, t.ey);
        if (Number.isFinite(e.x) && Number.isFinite(e.y)) {
          const fx = s.x + (e.x - s.x) * progress, fy = s.y + (e.y - s.y) * progress;
          this.ctx.lineCap = 'round';
          this.ctx.strokeStyle = color;
          this.ctx.globalAlpha = 0.18;
          this.ctx.lineWidth = Math.max(8, rx * 0.9);
          this.ctx.beginPath(); this.ctx.moveTo(s.x, s.y); this.ctx.lineTo(e.x, e.y); this.ctx.stroke();
          this.ctx.globalAlpha = 0.45;
          this.ctx.beginPath(); this.ctx.moveTo(s.x, s.y); this.ctx.lineTo(fx, fy); this.ctx.stroke();
        }
        continue;
      }
      // A ring with a safe middle (Lava Ring): the hole is left unfilled and outlined, so
      // "stand in the middle" is readable, not a guess.
      const innerRx = t.inner > 0 ? blastScreenRadiusX(t.inner) * (fillRx / rx) : 0;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, s.y, fillRx, fillRx / 2, 0, 0, Math.PI * 2);
      if (innerRx > 0) {
        this.ctx.moveTo(s.x + innerRx, s.y);
        this.ctx.ellipse(s.x, s.y, innerRx, innerRx / 2, 0, 0, Math.PI * 2);
      }
      // A sprite bound to the telegraph effect is drawn over the ground, charging through its
      // frames as the wind-up fills. The outline below always stays: the danger zone must be
      // readable even if the art is faint or has not loaded.
      const sheet = this._vfxSheet(t.v && this.vfxDefs ? this.vfxDefs[t.v] : null);
      this.ctx.fillStyle = color;
      this.ctx.globalAlpha = (sheet ? 0.1 : 0.18) + (sheet ? 0.12 : 0.32) * progress;
      this.ctx.fill('evenodd');
      if (sheet) {
        const def = this.vfxDefs[t.v];
        const w = fillRx * 2;
        const h = (w * sheet.aspect) / 2;
        this.ctx.globalAlpha = 0.45 + 0.45 * progress;
        this._blitSprite(sheet, def, spriteFrameAt(def, progress), s.x - w / 2, s.y - h / 2, w, h);
      }
      this.ctx.strokeStyle = color;
      this.ctx.lineWidth = 2;
      this.ctx.globalAlpha = 0.5 + 0.4 * progress;
      this.ctx.stroke();
    }
    this.ctx.restore();
  }

  // Attack effects. Slice A draws one shape — `arc`, the melee swing: a wedge
  // on the iso ground plane that sweeps open from one edge of the weapon's
  // cone to the other and fades out. Radius and angular width come from the
  // EVENT (the weapon's real reach/arc_width), which is what makes a halberd
  // and a knife look different while sharing one effect row.
  //
  // Slice B: the full vocabulary — arc, line, ring, burst, bolt. An unknown
  // shape is still skipped rather than drawn wrong.
  //
  // Every shape derives its screen geometry from the SAME two primitives the
  // arc already used: worldToScreen for a point, and blastScreenRadiusX for a
  // world radius. None of them re-derive the iso projection, so none of them
  // can disagree with the arc (or with the blast ring) about where a given
  // world offset lands.
  _resolveVfxOrigin(fx, actors) {
    if (fx && fx.a && typeof fx.a === 'string') {
      const a = fx.a;
      if (a.startsWith('p:')) {
        const uid = a.slice(2);
        const pl = actors && actors.player;
        if (pl && (pl.userId === uid || pl.id === uid || (actors.localUserId && String(actors.localUserId) === uid) || (this.localUserId && String(this.localUserId) === uid))) {
          const w = pl.width || 64;
          const h = pl.height || 64;
          return { x: pl.x + w / 2, y: pl.y + h / 2 };
        }
        const rem = actors && actors.remotePlayers;
        if (rem && rem.get && rem.has(uid)) {
          const rp = rem.get(uid);
          if (rp) {
            const w = rp.width || 64;
            const h = rp.height || 64;
            return { x: rp.x + w / 2, y: rp.y + h / 2 };
          }
        }
      } else if (a.startsWith('c:')) {
        const cid = a.slice(2);
        const crs = actors && actors.creatures;
        if (crs) {
          const c = crs.get ? (crs.get(cid) || crs.get(Number(cid))) : (Array.isArray(crs) ? crs.find((x) => String(x.id) === cid) : null);
          if (c) {
            const w = c.width || 48;
            const h = c.height || 48;
            return { x: c.x + w / 2, y: c.y + h / 2 };
          }
        }
      }
    }
    return { x: fx.x, y: fx.y };
  }

  drawVfx(effects, actors = null) {
    if (!effects || effects.length === 0) return;
    const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    this.ctx.save();
    for (const fx of effects) {
      if (!fx.def) continue;
      const origin = this._resolveVfxOrigin(fx, actors);
      const fxLive = (origin.x !== fx.x || origin.y !== fx.y) ? { ...fx, x: origin.x, y: origin.y } : fx;
      // Slice C: particles are drawn for ANY shape that carries them, before
      // the geometry, so the body of the effect sits on top of its own spray.
      this._drawVfxParticles(fxLive, now);
      // An effect with a loaded sprite sheet is drawn from it INSTEAD of its vector shape;
      // until the image has landed (or if it never does) the vector shape stands in.
      // A cast whose skill visual draws this row's strip caster->target (beamByVisual)
      // owns that cast's beam entirely (strip, or its code line when the row has no sheet),
      // so this entry draws neither the sprite nor the vector shape.
      if (fxLive.beamByVisual) continue;
      // SOMET-768: effect sheets off -> the vector shape, as before any sheet landed.
      if (this._animOn("vfx") && this._drawVfxSprite(fxLive, now)) continue;
      if (fxLive.def.shape !== "arc") { this._drawVfxShape(fxLive, now); continue; }
      const t = effectProgress(fxLive, now);
      // Same conversion as drawBlasts above — worldToScreen gives the tile
      // diamond's CENTRE, and the anchor lift puts the swing at the height
      // this attacker's weapon launches from (SOMET-326) rather than flat on
      // the ground. Do not add a further offset.
      const s = worldToScreen(fxLive.x, fxLive.y);
      const cy = anchorY(s.y, fxLive.o);
      // A world circle projects to a 2:1 ellipse, not a circle — the same
      // ground-plane projection the blast ring uses, reused rather than
      // re-derived so the two can never disagree.
      const rx = blastScreenRadiusX(fxLive.reach);
      if (rx <= 0) continue;
      const half = (fxLive.arc || 0) / 2;
      // PARAMETRIC angle, not the world angle: see isoArcAngle.
      const phi = isoArcAngle(fxLive.nx, fxLive.ny);
      const from = phi - half;
      const to = from + (fxLive.arc || 0) * t;      // the sweep opens over the lifetime

      this.ctx.globalAlpha = effectAlpha(fxLive, now);
      this.ctx.strokeStyle = fxLive.def.color || "#dddddd";
      this.ctx.lineWidth = Number(fxLive.def.width) || 2;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, cy, rx, rx / 2, 0, from, to);
      this.ctx.stroke();
      // The leading radial edge (centre -> the sweeping edge). Without it a
      // narrow swing (a dagger: 0.6 rad at reach 80) is a short stub of arc
      // that barely reads as an attack; the spoke gives it a direction. The
      // trailing edge is intentionally omitted — an open wedge reads as a
      // moving swipe rather than a static pie slice (verified in a real world;
      // closing it into a filled wedge is deferred to the slice B polish).
      this.ctx.beginPath();
      this.ctx.moveTo(s.x, cy);
      this.ctx.lineTo(s.x + rx * Math.cos(to), cy + (rx / 2) * Math.sin(to));
      this.ctx.stroke();
    }
    this.ctx.restore();
  }

  // A projectile's trail (slice D). Returns true when it drew one, false to
  // tell the caller to fall back to the plain dot.
  //
  // The trail is drawn as a streak BEHIND the projectile's current position,
  // along its own direction of travel, rather than as a lifetime-animated
  // effect: a projectile is a persistent object that moves, not a one-shot
  // event, so there is no arrival time to animate against. That difference is
  // why this does not reuse drawVfx.
  _drawProjectileTrail(pr) {
    const def = pr && pr.v && this.vfxDefs ? this.vfxDefs[pr.v] : null;
    if (!def) return false;

    const s = worldToScreen(pr.x, pr.y);
    const cy = anchorY(s.y, pr.o);
    // Unit direction of travel, sent on the snapshot. Without it the streak
    // has no meaningful orientation, and a plain dot reads better than a
    // streak pointing the wrong way -- so that case falls back rather than
    // guessing.
    const nx = Number(pr.nx);
    const ny = Number(pr.ny);
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || (nx === 0 && ny === 0)) return false;

    const TRAIL_WORLD_LEN = 34;
    const back = worldToScreen(pr.x - nx * TRAIL_WORLD_LEN, pr.y - ny * TRAIL_WORLD_LEN);
    this.ctx.save();
    this.ctx.strokeStyle = def.color || elementColor(pr.element);
    this.ctx.lineWidth = Number(def.width) || 3;
    this.ctx.globalAlpha = 0.9;
    this.ctx.beginPath();
    // The SAME anchor as the head of the streak — a trail whose two ends
    // lifted by different amounts would slope for no physical reason.
    const by = anchorY(back.y, pr.o);
    this.ctx.moveTo(back.x, by);
    this.ctx.lineTo(s.x, cy);
    this.ctx.stroke();
    // Effect sprites: the strip goes ON TOP of the vector streak (which stays as the
    // underlay while the sheet loads, and as a core under a soft sprite). Strips point
    // right (+x) with their pivot at the TAIL, so after the rotate the strip's right edge
    // -- its head -- sits on the projectile.
    const sheet = this._vfxSheet(def);
    if (sheet) {
      const len = Math.max(24, blastScreenRadiusX(spriteWorldSize(def, 0) / 2) * 2);
      const thick = Math.max(12, Math.min(120, len * sheet.aspect));
      const dur = Number(def.duration_ms) > 0 ? Number(def.duration_ms) : 180;
      const nowMs = Number(this.nowMs) || 0;
      // A projectile has no lifetime to play a one-shot across, so a row that says
      // nothing about timing (no sprite_fps, no sprite_loop) loops over its duration
      // instead of freezing on the last frame for the rest of the flight.
      const fpsSet = Number(def.sprite_fps) > 0;
      const frame = (!fpsSet && def.sprite_loop !== true)
        ? spriteFrameAt(def, (nowMs % dur) / dur)
        : spriteFrameAtTime(def, nowMs, dur);
      this.ctx.translate(s.x, cy);
      this.ctx.rotate(Math.atan2(cy - by, s.x - back.x));
      this._blitSprite(sheet, def, frame, -len, -thick / 2, len, thick);
    }
    this.ctx.restore();
    return true;
  }

  // Element tints for an impact burst (slice C). The impact EFFECT rows are
  // already element-specific, so this is a second, cheaper lever: a generic
  // effect fired by an elemental weapon still reads as that element rather
  // than as a white spark. `el` rides the impact descriptor from the server.
  //
  // SOMET-329: the table itself moved to core/elements.js and is now fed by
  // the server's catalog. Kept as an accessor because it was a public-ish
  // surface on this class; it is a live view, not a snapshot, so a catalog
  // applied after construction is picked up.
  static tintFor(element) {
    return elementTint(element);
  }

  // Particles for one effect. Positions come from vfx.js's particlesAt, which
  // is PURE and seeded -- there is deliberately no Math.random() here, because
  // this runs every frame: a random call would make the same burst jitter
  // frame to frame and differ between two clients watching the same fight.
  _drawVfxParticles(fx, now) {
    const def = fx.def;
    const count = Math.floor(Number(def.particle_count) || 0);
    if (count <= 0) return;

    // RAW progress, not eased: easing is a display curve for the geometry, and
    // particles have their own lifetime. Reusing the eased value would make
    // gravity look wrong.
    const life = Number(def.particle_lifetime_ms) || 300;
    const t = (now - fx.startedAt) / life;
    if (t < 0 || t > 1) return;

    const tint = RenderSystem.tintFor(fx.el);
    const size = Math.max(0, Number(def.particle_size) || 2);
    if (size === 0) return;

    const seed = effectSeed(fx);
    const spread = Number(def.particle_spread);
    const speed = Number(def.particle_speed) || 0;
    const gravity = Number(def.particle_gravity) || 0;
    const arc = Number.isFinite(spread) ? spread : Math.PI * 2;
    const base = Math.atan2(Number(fx.ny) || 0, Number(fx.nx) || 0);
    const lifeSec = life / 1000;
    const age = t * lifeSec;
    const alpha = 1 - t;
    const halfSize = size / 2;

    this.ctx.fillStyle = tint || def.color || "#ffffff";
    this.ctx.globalAlpha = alpha;
    for (let i = 0; i < count; i++) {
      const a = base + (hash01(seed, i) - 0.5) * arc;
      const v = speed * (0.5 + hash01(seed, i + 1013) * 0.5);
      const dx = Math.cos(a) * v * age;
      const dy = Math.sin(a) * v * age + 0.5 * gravity * age * age;
      const s = worldToScreen(fx.x + dx, fx.y + dy);
      this.ctx.fillRect(s.x - halfSize, anchorY(s.y, fx.o) - halfSize, size, size);
    }
    this.ctx.globalAlpha = 1;
  }

  // The loaded sprite sheet of an effect definition, with its frame geometry, or null (no
  // sprite, not loaded yet, failed). Callers fall back to the vector drawing on null.
  _vfxSheet(def) {
    // SOMET-769: a row set to draw as code never resolves its sheet (vfx and auras).
    if (!def || def.display === "code") return null;
    const key = spriteKey(def);
    if (!key || !this.imageManager) return null;
    const img = this.imageManager.get(key);
    const w = img && (img.naturalWidth || img.width);
    const h = img && (img.naturalHeight || img.height);
    if (!(w > 0 && h > 0)) return null;
    const frames = spriteFrameCount(def);
    // Aspect of ONE frame (height over width): sheets are not required to be square.
    return { img, w, h, frames, aspect: h / Math.max(1, Math.floor(w / frames)) };
  }

  // One frame of a sheet into the box (dx, dy, dw, dh) on the current transform. Smoothing is
  // forced on for this draw (the canvas runs crisp for pixel sprites, which would shred a
  // soft glow), and additive blending is the sheet's own choice.
  _blitSprite(sheet, def, frame, dx, dy, dw, dh) {
    const { sx, sy, sw, sh } = spriteSourceRect(sheet.w, sheet.h, sheet.frames, frame);
    const ctx = this.ctx;
    const smoothing = ctx.imageSmoothingEnabled;
    const comp = ctx.globalCompositeOperation;
    ctx.imageSmoothingEnabled = true;
    if (def.sprite_additive === true) ctx.globalCompositeOperation = "lighter";
    ctx.drawImage(sheet.img, sx, sy, sw, sh, dx, dy, dw, dh);
    ctx.globalCompositeOperation = comp;
    ctx.imageSmoothingEnabled = smoothing;
  }

  // _blitSprite for a box `aura` strip: the cell centred on (cx, cy), dw x dh in its own
  // frame, squashed by `squash` and turned back by `angle` (core/unspin.js drawUnspunCell).
  // Source rect inline, as in _blitBuffSheet: it runs per creature aura per frame.
  _blitSpriteUnspun(sheet, def, frame, cx, cy, dw, dh, squash, angle) {
    const ctx = this.ctx;
    const smoothing = ctx.imageSmoothingEnabled;
    const comp = ctx.globalCompositeOperation;
    ctx.imageSmoothingEnabled = true;
    if (def.sprite_additive === true) ctx.globalCompositeOperation = "lighter";
    const n = Math.max(1, sheet.frames);
    const fw = Math.floor(sheet.w / n);
    const idx = Math.max(0, Math.min(n - 1, Math.floor(frame) || 0));
    drawUnspunCell(ctx, sheet.img, idx * fw, 0, fw, sheet.h, cx, cy, dw, dh, squash, angle);
    ctx.globalCompositeOperation = comp;
    ctx.imageSmoothingEnabled = smoothing;
  }

  // An attack effect drawn from its sprite sheet. True when it drew (the caller then skips
  // the vector shape). The shape picks the layout (core/vfx.js spriteLayout):
  //   ring           a flattened ground disc that grows open, like the vector ring
  //   burst / block  an upright billboard on the impact point
  //   line/bolt/arc  a strip along the aim: stretched out to the reach (line, arc) or
  //                  travelling to it (bolt)
  // All geometry goes through worldToScreen / blastScreenRadiusX, like every other shape,
  // so a sprite lands exactly where the vector shape would.
  _drawVfxSprite(fx, now) {
    const def = fx.def;
    const sheet = this._vfxSheet(def);
    if (!sheet) return false;
    const dur = Number(def.duration_ms) > 0 ? Number(def.duration_ms) : 180;
    const t = effectProgress(fx, now);
    const frame = spriteFrameAtTime(def, now - fx.startedAt, dur);
    const s = worldToScreen(fx.x, fx.y);
    const cy = anchorY(s.y, fx.o);
    const worldSize = spriteWorldSize(def, fx.reach);
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = effectAlpha(fx, now);
    const layout = spriteLayout(def.shape);
    if (layout === "ground") {
      const w = blastScreenRadiusX(worldSize / 2) * 2 * (0.4 + 0.6 * t);
      if (!(w > 0)) { ctx.restore(); return false; }
      const h = (w * sheet.aspect) / 2;
      this._blitSprite(sheet, def, frame, s.x - w / 2, cy - h / 2, w, h);
    } else if (layout === "billboard") {
      const w = blastScreenRadiusX(worldSize / 2) * 2;
      if (!(w > 0)) { ctx.restore(); return false; }
      const h = w * sheet.aspect;
      this._blitSprite(sheet, def, frame, s.x - w / 2, cy - h / 2, w, h);
    } else {
      // along the aim
      const reach = Number(fx.reach) || 0;
      const lenWorld = reach > 0 ? reach : worldSize;
      const end = worldToScreen(fx.x + fx.nx * lenWorld, fx.y + fx.ny * lenWorld);
      const ex = end.x, ey = anchorY(end.y, fx.o);
      const full = Math.hypot(ex - s.x, ey - cy);
      if (!(full > 0)) { ctx.restore(); return false; }
      const ang = Math.atan2(ey - cy, ex - s.x);
      const thick = Math.max(12, Math.min(120, full * sheet.aspect));
      if (!spriteStretches(def)) {
        // A travelling bolt: its length is the sprite's size and its HEAD runs out to the
        // reach. Strips point right with the pivot at the tail, so the strip's right edge
        // sits on the travelling point.
        const len = Math.min(full, Math.max(24, blastScreenRadiusX(worldSize / 2) * 2));
        const px = s.x + (ex - s.x) * t, py = cy + (ey - cy) * t;
        ctx.translate(px, py);
        ctx.rotate(ang);
        this._blitSprite(sheet, def, frame, -len, -thick / 2, len, thick);
      } else {
        // A beam / swing / chain bolt (sprite_stretch): grows from the origin out to the
        // full reach.
        const len = Math.max(8, full * t);
        ctx.translate(s.x, cy);
        ctx.rotate(ang);
        this._blitSprite(sheet, def, frame, 0, -thick / 2, len, thick);
      }
    }
    ctx.restore();
    return true;
  }

  // The four non-arc shapes (slice B). Split out so drawVfx's arc branch --
  // which carries hard-won iso notes -- stays readable rather than growing a
  // five-way switch inline.
  //
  // DEGENERATE INPUT IS THE POINT OF THE EARLY RETURNS: a weapon may legally
  // have reach 0 (every projectile weapon does), and an author can save an
  // effect with width 0. Canvas silently draws nothing for a zero-length path
  // but THROWS on a negative radius, so anything feeding ellipse() is clamped
  // rather than trusted.
  _drawVfxShape(fx, now) {
    const shape = fx.def.shape;
    if (shape !== "line" && shape !== "ring" && shape !== "burst"
        && shape !== "bolt" && shape !== "block") return;

    const t = effectProgress(fx, now);
    const s = worldToScreen(fx.x, fx.y);
    const cy = anchorY(s.y, fx.o);           // the attacker's own launch height, as the arc uses
    const reach = Number(fx.reach) || 0;

    this.ctx.globalAlpha = effectAlpha(fx, now);
    this.ctx.strokeStyle = fx.def.color || "#dddddd";
    this.ctx.lineWidth = Number(fx.def.width) || 2;

    // A point `d` world-units along the aim vector, projected. Going through
    // worldToScreen rather than offsetting in screen space keeps a thrust
    // pointing where the player actually aimed on the iso ground plane.
    const along = (d) => {
      const p = worldToScreen(fx.x + fx.nx * d, fx.y + fx.ny * d);
      return { x: p.x, y: anchorY(p.y, fx.o) };
    };

    if (shape === "line") {
      // A thrust: centre outward to the full reach, extending over the
      // lifetime. Zero reach would be a zero-length path (invisible), so it is
      // skipped outright rather than left to the canvas.
      if (reach <= 0) return;
      const end = along(reach * t);
      this.ctx.beginPath();
      this.ctx.moveTo(s.x, cy);
      this.ctx.lineTo(end.x, end.y);
      this.ctx.stroke();
      return;
    }

    if (shape === "ring") {
      // An expanding ground-plane circle, same 2:1 projection as the blast
      // ring. Radius grows with progress, so it reads as a shockwave.
      const rx = blastScreenRadiusX(reach) * t;
      if (!(rx > 0)) return;                 // also rejects NaN
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, cy, rx, rx / 2, 0, 0, Math.PI * 2);
      this.ctx.stroke();
      return;
    }

    if (shape === "burst") {
      // Radial spokes: an impact/detonation that reads as force leaving a
      // point in every direction. Spoke COUNT is fixed rather than read from
      // the effect row -- particle_count arrives in slice C and means
      // something else (real particles); borrowing it here would collide.
      const rx = blastScreenRadiusX(reach) * t;
      if (!(rx > 0)) return;
      const SPOKES = 8;
      for (let i = 0; i < SPOKES; i++) {
        const phi = (Math.PI * 2 * i) / SPOKES;
        this.ctx.beginPath();
        this.ctx.moveTo(s.x, cy);
        this.ctx.lineTo(s.x + rx * Math.cos(phi), cy + (rx / 2) * Math.sin(phi));
        this.ctx.stroke();
      }
      return;
    }

    if (shape === "block") {
      // SOMET-286: an attack a RULE refused (a village guard is immune to
      // player damage). Deliberately unlike every other shape in this file --
      // no ground-plane ellipse, no radial spray, no aim wedge: a billboarded
      // SHIELD standing between the target and the blow, plus two sparks
      // skidding off its face. Whatever weapon the player swings, a refusal
      // looks like this and a miss looks like the weapon's whiff, so the two
      // can no longer be confused, which is the entire ticket.
      //
      // Sized from a screen-space constant, NOT from `reach`: an impact
      // descriptor is a point on a target, not a swing, and carries reach 0 --
      // scaling by it would collapse the glyph to nothing (invisible, i.e. the
      // bug, restored).
      const BLOCK_PX = 15;
      const OFFSET_WORLD = 20;
      const dirOk = Number.isFinite(fx.nx) && Number.isFinite(fx.ny);
      // Offset toward where the blow came from (the server sends that
      // direction on every block), so the shield sits on the struck side
      // rather than floating on the guard's head.
      const o = dirOk
        ? worldToScreen(fx.x + fx.nx * OFFSET_WORLD, fx.y + fx.ny * OFFSET_WORLD)
        : s;
      const ox = o.x, oy = anchorY(o.y, fx.o);
      // Flares to full size early, then holds while the alpha fades: a glint,
      // not a growing bubble.
      const k = BLOCK_PX * (0.55 + 0.45 * t);
      this.ctx.beginPath();
      this.ctx.moveTo(ox - k * 0.62, oy - k);
      this.ctx.lineTo(ox + k * 0.62, oy - k);
      this.ctx.lineTo(ox + k * 0.62, oy + k * 0.1);
      this.ctx.quadraticCurveTo(ox + k * 0.62, oy + k * 0.95, ox, oy + k * 1.25);
      this.ctx.quadraticCurveTo(ox - k * 0.62, oy + k * 0.95, ox - k * 0.62, oy + k * 0.1);
      this.ctx.closePath();
      this.ctx.stroke();

      // The two deflection sparks, thrown back along the line the blow came
      // in on. Derived from the SAME screen offset the shield used, so they
      // always skid off its face and never off its back; when that offset is
      // degenerate (no direction sent) there is no line to throw them along
      // and the shield alone carries the cue.
      const dx = ox - s.x, dy = oy - anchorY(s.y, fx.o);
      const len = Math.hypot(dx, dy);
      if (len > 0) {
        const base = Math.atan2(dy, dx);
        const spark = k * (0.5 + 0.9 * t);
        for (const sgn of [-1, 1]) {
          const a2 = base + sgn * 0.7;
          this.ctx.beginPath();
          this.ctx.moveTo(ox, oy);
          this.ctx.lineTo(ox + spark * Math.cos(a2), oy + spark * Math.sin(a2));
          this.ctx.stroke();
        }
      }
      return;
    }

    // bolt: a short dash TRAVELLING outward along the aim, rather than growing
    // from the centre. The trailing end lags the leading one by a fixed
    // fraction of the lifetime, which is what makes it read as a moving object
    // instead of a stretching line.
    if (reach <= 0) return;
    const TAIL = 0.25;
    const head = reach * t;
    const tail = reach * Math.max(0, t - TAIL);
    const a = along(tail);
    const b = along(head);
    this.ctx.beginPath();
    this.ctx.moveTo(a.x, a.y);
    this.ctx.lineTo(b.x, b.y);
    this.ctx.stroke();
  }

  // Specialized visual effects and spell animations for active skills
  drawSkillVisuals(visuals) {
    if (!visuals || visuals.length === 0) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    this.ctx.save();

    try {
      for (const v of visuals) {
        if (!v) continue;
        const elapsed = now - v.startedAt;
        const totalDur = v.durationMs || 300;
        if (elapsed < 0 || elapsed > totalDur) continue;
        const progress = Math.min(1, elapsed / totalDur);
        const alpha = Math.max(0, 1 - progress);
        // Effect sprites: a caster->target beam whose Attack Effect row has a LOADED strip
        // draws that strip here, from the caster to the target, INSTEAD of the code line.
        if (this._animOn("vfx") && skillVisualSuppressed(v, this.vfxDefs, this._sheetLoadedFn())
            && this._drawSkillBeamSprite(v, elapsed, totalDur, alpha)) continue;

        if (v.kind === 'lightning') {
          // Lightning bolt with electric glow & branches
          this.ctx.save();
          this.ctx.globalAlpha = Math.min(1, alpha * 1.6);
          this.ctx.lineCap = 'round';
          this.ctx.lineJoin = 'round';

          // Outer cyan/electric glow
          this.ctx.strokeStyle = '#0284c7';
          this.ctx.lineWidth = 6;
          for (const seg of (v.branches || [])) {
            const p1 = worldToScreen(seg.x1, seg.y1);
            const p2 = worldToScreen(seg.x2, seg.y2);
            this.ctx.beginPath();
            this.ctx.moveTo(p1.x, p1.y);
            this.ctx.lineTo(p2.x, p2.y);
            this.ctx.stroke();
          }

          // Inner core bright cyan / white
          this.ctx.strokeStyle = '#ffffff';
          this.ctx.lineWidth = 2.5;
          for (const seg of (v.branches || [])) {
            const p1 = worldToScreen(seg.x1, seg.y1);
            const p2 = worldToScreen(seg.x2, seg.y2);
            this.ctx.beginPath();
            this.ctx.moveTo(p1.x, p1.y);
            this.ctx.lineTo(p2.x, p2.y);
            this.ctx.stroke();
          }

          // Ground discharge spark ring at target
          const endScreen = worldToScreen(v.toX, v.toY);
          const ringR = blastScreenRadiusX(40) * progress;
          if (ringR > 0) {
            this.ctx.strokeStyle = '#38bdf8';
            this.ctx.lineWidth = 2;
            this.ctx.beginPath();
            this.ctx.ellipse(endScreen.x, endScreen.y, ringR, ringR / 2, 0, 0, Math.PI * 2);
            this.ctx.stroke();
          }

          this.ctx.restore();
        } else if (v.kind === 'projectile') {
          if (v.exploded || now < v.startedAt) continue;
          this.ctx.save();
          const s = worldToScreen(v.x, v.y);

          if (v.projectileType === 'arrow') {
            // Render realistic, directional flying Arrow for Archer / Ranger skills
            const sFrom = worldToScreen(v.fromX, v.fromY);
            const sTo = worldToScreen(v.toX, v.toY);
            const screenAngle = Math.atan2(sTo.y - sFrom.y, sTo.x - sFrom.x);

            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(screenAngle);

            const arrowLen = 28;
            const shaftW = 2.5;

            // 1. Sleek arrow speed trail / elemental streak
            if (v.trail && v.trail.length > 1) {
              this.ctx.strokeStyle = v.color || '#22c55e';
              this.ctx.globalAlpha = 0.45;
              this.ctx.lineWidth = 1.5;
              this.ctx.beginPath();
              this.ctx.moveTo(-arrowLen, 0);
              this.ctx.lineTo(-arrowLen - 24, 0);
              this.ctx.stroke();
            }

            // 2. Arrow Shaft (wood)
            this.ctx.globalAlpha = 1;
            this.ctx.strokeStyle = '#78350f';
            this.ctx.lineWidth = shaftW;
            this.ctx.lineCap = 'round';
            this.ctx.beginPath();
            this.ctx.moveTo(-arrowLen, 0);
            this.ctx.lineTo(0, 0);
            this.ctx.stroke();

            // 3. Arrowhead (sharp steel triangular tip)
            this.ctx.fillStyle = '#e2e8f0';
            this.ctx.strokeStyle = '#0f172a';
            this.ctx.lineWidth = 1;
            this.ctx.beginPath();
            this.ctx.moveTo(8, 0);
            this.ctx.lineTo(-4, -4.5);
            this.ctx.lineTo(-2, 0);
            this.ctx.lineTo(-4, 4.5);
            this.ctx.closePath();
            this.ctx.fill();
            this.ctx.stroke();

            // 4. Fletching (stabilizing rear feathers)
            const fletchColor = v.color || '#16a34a';
            this.ctx.fillStyle = fletchColor;
            this.ctx.beginPath();
            this.ctx.moveTo(-arrowLen + 8, -1);
            this.ctx.lineTo(-arrowLen, -5.5);
            this.ctx.lineTo(-arrowLen + 3, -1);
            this.ctx.closePath();
            this.ctx.fill();

            this.ctx.beginPath();
            this.ctx.moveTo(-arrowLen + 8, 1);
            this.ctx.lineTo(-arrowLen, 5.5);
            this.ctx.lineTo(-arrowLen + 3, 1);
            this.ctx.closePath();
            this.ctx.fill();

            // 5. Elemental tip glow
            if (v.element && v.element !== 'physical') {
              this.ctx.shadowColor = v.color || '#22c55e';
              this.ctx.shadowBlur = 10;
              this.ctx.fillStyle = v.color || '#22c55e';
              this.ctx.beginPath();
              this.ctx.arc(3, 0, 3.5, 0, Math.PI * 2);
              this.ctx.fill();
            }
          } else if (v.projectileType === 'dagger') {
            // Spinning double-edged steel dagger with crossguard and hilt
            const spin = now * 0.022;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            // Blade (gleaming steel)
            this.ctx.fillStyle = '#e2e8f0';
            this.ctx.strokeStyle = '#334155';
            this.ctx.lineWidth = 1;
            this.ctx.beginPath();
            this.ctx.moveTo(14, 0);
            this.ctx.lineTo(0, -3.5);
            this.ctx.lineTo(-4, -2);
            this.ctx.lineTo(-4, 2);
            this.ctx.lineTo(0, 3.5);
            this.ctx.closePath();
            this.ctx.fill();
            this.ctx.stroke();

            // Fuller ridge
            this.ctx.strokeStyle = '#94a3b8';
            this.ctx.beginPath();
            this.ctx.moveTo(-2, 0);
            this.ctx.lineTo(10, 0);
            this.ctx.stroke();

            // Crossguard (golden)
            this.ctx.fillStyle = '#fbbf24';
            this.ctx.fillRect(-5, -6, 2.5, 12);

            // Grip / Hilt
            this.ctx.fillStyle = '#451a03';
            this.ctx.fillRect(-11, -1.8, 6, 3.6);

            // Pommel
            this.ctx.fillStyle = '#fbbf24';
            this.ctx.beginPath();
            this.ctx.arc(-12, 0, 2.2, 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.projectileType === 'ice_shard') {
            // Sharp 3D crystalline ice spear
            const sFrom = worldToScreen(v.fromX, v.fromY);
            const sTo = worldToScreen(v.toX, v.toY);
            const screenAngle = Math.atan2(sTo.y - sFrom.y, sTo.x - sFrom.x);
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(screenAngle);

            this.ctx.shadowColor = '#67e8f9';
            this.ctx.shadowBlur = 12;

            const iceGrad = this.ctx.createLinearGradient(-16, 0, 16, 0);
            iceGrad.addColorStop(0, '#0284c7');
            iceGrad.addColorStop(0.5, '#38bdf8');
            iceGrad.addColorStop(1, '#ffffff');
            this.ctx.fillStyle = iceGrad;
            this.ctx.beginPath();
            this.ctx.moveTo(18, 0);
            this.ctx.lineTo(-6, -6);
            this.ctx.lineTo(-16, 0);
            this.ctx.lineTo(-6, 6);
            this.ctx.closePath();
            this.ctx.fill();

            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 1.5;
            this.ctx.beginPath();
            this.ctx.moveTo(-16, 0);
            this.ctx.lineTo(18, 0);
            this.ctx.stroke();
          } else if (v.projectileType === 'boulder') {
            // Tumbling 3D rocky boulder
            const spin = now * 0.008;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.fillStyle = '#78716c';
            this.ctx.strokeStyle = '#44403c';
            this.ctx.lineWidth = 1.5;
            this.ctx.beginPath();
            const pts = 7;
            const r = 12;
            for (let p = 0; p < pts; p++) {
              const a = (p / pts) * Math.PI * 2;
              const pr = r * (0.8 + 0.3 * Math.sin(p * 2.3));
              const px = Math.cos(a) * pr;
              const py = Math.sin(a) * pr;
              if (p === 0) this.ctx.moveTo(px, py);
              else this.ctx.lineTo(px, py);
            }
            this.ctx.closePath();
            this.ctx.fill();
            this.ctx.stroke();

            this.ctx.strokeStyle = '#292524';
            this.ctx.lineWidth = 1;
            this.ctx.beginPath();
            this.ctx.moveTo(-4, -4);
            this.ctx.lineTo(2, 1);
            this.ctx.lineTo(6, -2);
            this.ctx.stroke();
          } else if (v.projectileType === 'skull') {
            // Glowing shadow skull
            const sFrom = worldToScreen(v.fromX, v.fromY);
            const sTo = worldToScreen(v.toX, v.toY);
            const screenAngle = Math.atan2(sTo.y - sFrom.y, sTo.x - sFrom.x);
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(screenAngle);

            this.ctx.shadowColor = '#c084fc';
            this.ctx.shadowBlur = 14;

            this.ctx.fillStyle = '#581c87';
            this.ctx.strokeStyle = '#c084fc';
            this.ctx.lineWidth = 1.5;
            this.ctx.beginPath();
            this.ctx.arc(2, 0, 9, 0, Math.PI * 2);
            this.ctx.fill();
            this.ctx.stroke();

            this.ctx.fillRect(-6, -4, 6, 8);

            this.ctx.fillStyle = '#38bdf8';
            this.ctx.beginPath();
            this.ctx.arc(4, -3, 2, 0, Math.PI * 2);
            this.ctx.arc(4, 3, 2, 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.projectileType === 'arcane_missile') {
            // 4-pointed shimmering prismatic arcane rune dart
            const spin = now * 0.015;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.shadowColor = '#e879f9';
            this.ctx.shadowBlur = 14;

            this.ctx.fillStyle = '#f0abfc';
            this.ctx.beginPath();
            this.ctx.moveTo(12, 0);
            this.ctx.lineTo(0, -4);
            this.ctx.lineTo(-12, 0);
            this.ctx.lineTo(0, 4);
            this.ctx.closePath();
            this.ctx.fill();

            const orbA = now * 0.02;
            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(Math.cos(orbA) * 11, Math.sin(orbA) * 11, 2.5, 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.projectileType === 'holy_hammer') {
            // Radiant golden warhammer spinning in flight
            const spin = now * 0.018;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.shadowColor = '#facc15';
            this.ctx.shadowBlur = 12;

            this.ctx.fillStyle = '#78350f';
            this.ctx.fillRect(-12, -1.5, 20, 3);

            this.ctx.fillStyle = '#fde047';
            this.ctx.strokeStyle = '#b45309';
            this.ctx.lineWidth = 1;
            this.ctx.fillRect(4, -7, 10, 14);
            this.ctx.strokeRect(4, -7, 10, 14);
          } else if (v.projectileType === 'axe') {
            // Spinning iron battleaxe
            const spin = now * 0.02;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.fillStyle = '#78350f';
            this.ctx.fillRect(-10, -1.5, 18, 3);

            this.ctx.fillStyle = '#cbd5e1';
            this.ctx.strokeStyle = '#334155';
            this.ctx.lineWidth = 1;
            this.ctx.beginPath();
            this.ctx.arc(6, -6, 7, 0, Math.PI * 0.9);
            this.ctx.fill();
            this.ctx.stroke();
          } else if (v.projectileType === 'shield') {
            // Spinning round knight shield
            const spin = now * 0.012;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.fillStyle = '#3b82f6';
            this.ctx.strokeStyle = '#fbbf24';
            this.ctx.lineWidth = 2.5;
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 12, 0, Math.PI * 2);
            this.ctx.fill();
            this.ctx.stroke();

            this.ctx.fillStyle = '#fbbf24';
            this.ctx.fillRect(-8, -2, 16, 4);
            this.ctx.fillRect(-2, -8, 4, 16);
          } else if (v.projectileType === 'scythe_blade') {
            // Spinning purple crescent void blade
            const spin = now * 0.025;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.shadowColor = '#a855f7';
            this.ctx.shadowBlur = 14;
            this.ctx.fillStyle = '#c084fc';
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 14, -Math.PI * 0.5, Math.PI * 0.5);
            this.ctx.arc(4, 0, 11, Math.PI * 0.5, -Math.PI * 0.5, true);
            this.ctx.closePath();
            this.ctx.fill();
          } else if (v.projectileType === 'blood_orb') {
            // Pulsing dark crimson blood droplet
            this.ctx.translate(s.x, s.y);
            this.ctx.shadowColor = '#dc2626';
            this.ctx.shadowBlur = 12;

            const pulse = 1 + 0.2 * Math.sin(now * 0.02);
            this.ctx.fillStyle = '#991b1b';
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 9 * pulse, 0, Math.PI * 2);
            this.ctx.fill();

            this.ctx.fillStyle = '#ef4444';
            this.ctx.beginPath();
            this.ctx.arc(-2, -2, 4, 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.projectileType === 'lightning_orb') {
            // Electric ball of blue-white plasma with micro-arcs
            this.ctx.translate(s.x, s.y);
            this.ctx.shadowColor = '#38bdf8';
            this.ctx.shadowBlur = 16;

            this.ctx.fillStyle = '#0284c7';
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 9, 0, Math.PI * 2);
            this.ctx.fill();

            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 4, 0, Math.PI * 2);
            this.ctx.fill();

            // Micro sparks
            this.ctx.strokeStyle = '#e0f2fe';
            this.ctx.lineWidth = 1.5;
            for (let i = 0; i < 3; i++) {
              const a = Math.random() * Math.PI * 2;
              this.ctx.beginPath();
              this.ctx.moveTo(0, 0);
              this.ctx.lineTo(Math.cos(a) * 14, Math.sin(a) * 14);
              this.ctx.stroke();
            }
          } else if (v.projectileType === 'tornado_vortex') {
            // Twisting wind funnel
            this.ctx.translate(s.x, s.y);
            this.ctx.shadowColor = '#cbd5e1';
            this.ctx.shadowBlur = 10;

            this.ctx.strokeStyle = 'rgba(226, 232, 240, 0.7)';
            this.ctx.lineWidth = 2;
            for (let i = 0; i < 3; i++) {
              const r = 5 + i * 4;
              this.ctx.beginPath();
              this.ctx.ellipse(0, i * 4 - 6, r, r / 2, now * 0.02 + i, 0, Math.PI * 2);
              this.ctx.stroke();
            }
          } else if (v.projectileType === 'prismatic_crystal') {
            // Spinning 6-sided rainbow crystalline gemstone
            const spin = now * 0.02;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.shadowColor = '#ec4899';
            this.ctx.shadowBlur = 14;

            this.ctx.fillStyle = '#f472b6';
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 1;
            this.ctx.beginPath();
            for (let i = 0; i < 6; i++) {
              const a = (i * Math.PI) / 3;
              const px = Math.cos(a) * 11;
              const py = Math.sin(a) * 11;
              if (i === 0) this.ctx.moveTo(px, py);
              else this.ctx.lineTo(px, py);
            }
            this.ctx.closePath();
            this.ctx.fill();
            this.ctx.stroke();

            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 3, 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.projectileType === 'polymorph_star') {
            // 5-pointed sparkling pink magic star
            const spin = now * 0.015;
            this.ctx.translate(s.x, s.y);
            this.ctx.rotate(spin);

            this.ctx.shadowColor = '#f472b6';
            this.ctx.shadowBlur = 12;
            this.ctx.fillStyle = '#fb7185';
            this.ctx.beginPath();
            for (let i = 0; i < 5; i++) {
              const a = (i * Math.PI * 2) / 5 - Math.PI / 2;
              const aIn = a + Math.PI / 5;
              this.ctx.lineTo(Math.cos(a) * 11, Math.sin(a) * 11);
              this.ctx.lineTo(Math.cos(aIn) * 4.5, Math.sin(aIn) * 4.5);
            }
            this.ctx.closePath();
            this.ctx.fill();
          } else if (v.projectileType === 'meteor') {
            // Giant glowing magma meteorite
            this.ctx.translate(s.x, s.y);
            this.ctx.shadowColor = '#ea580c';
            this.ctx.shadowBlur = 18;

            const meteorGrad = this.ctx.createRadialGradient(0, 0, 3, 0, 0, 18);
            meteorGrad.addColorStop(0, '#ffffff');
            meteorGrad.addColorStop(0.3, '#f97316');
            meteorGrad.addColorStop(0.7, '#7f1d1d');
            meteorGrad.addColorStop(1, '#1c1917');
            this.ctx.fillStyle = meteorGrad;
            this.ctx.beginPath();
            this.ctx.arc(0, 0, 18, 0, Math.PI * 2);
            this.ctx.fill();
          } else {
            // Standard Fireball (STRICTLY only for mag_fireball)
            const radius = v.radius || 10;

            // Trail
            if (v.trail && v.trail.length > 1) {
              for (let i = 0; i < v.trail.length - 1; i++) {
                const pt = v.trail[i];
                const pScreen = worldToScreen(pt.x, pt.y);
                const trAlpha = ((i + 1) / v.trail.length) * 0.6;
                this.ctx.fillStyle = v.color || '#f97316';
                this.ctx.globalAlpha = trAlpha;
                this.ctx.beginPath();
                this.ctx.arc(pScreen.x, pScreen.y, radius * (0.3 + 0.5 * (i / v.trail.length)), 0, Math.PI * 2);
                this.ctx.fill();
              }
            }

            // Outer fiery halo
            this.ctx.globalAlpha = 0.9;
            const grad = this.ctx.createRadialGradient(s.x, s.y, 1, s.x, s.y, radius * 1.6);
            grad.addColorStop(0, '#ffffff');
            grad.addColorStop(0.3, v.color || '#f97316');
            grad.addColorStop(0.8, '#ef4444');
            grad.addColorStop(1, 'rgba(239, 68, 68, 0)');
            this.ctx.fillStyle = grad;
            this.ctx.beginPath();
            this.ctx.arc(s.x, s.y, radius * 1.6, 0, Math.PI * 2);
            this.ctx.fill();

            // Inner glowing core
            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(s.x, s.y, radius * 0.5, 0, Math.PI * 2);
            this.ctx.fill();
          }

          this.ctx.restore();
        } else if (v.kind === 'arcane_beam') {
          // Continuous laser beam
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const sFrom = worldToScreen(v.fromX, v.fromY);
          const sTo = worldToScreen(v.toX, v.toY);

          this.ctx.strokeStyle = v.color || '#a855f7';
          this.ctx.shadowColor = v.color || '#a855f7';
          this.ctx.shadowBlur = 16;
          this.ctx.lineWidth = 6 * (1 - progress * 0.3);
          this.ctx.beginPath();
          this.ctx.moveTo(sFrom.x, sFrom.y);
          this.ctx.lineTo(sTo.x, sTo.y);
          this.ctx.stroke();

          this.ctx.strokeStyle = '#ffffff';
          this.ctx.lineWidth = 2.5;
          this.ctx.beginPath();
          this.ctx.moveTo(sFrom.x, sFrom.y);
          this.ctx.lineTo(sTo.x, sTo.y);
          this.ctx.stroke();

          this.ctx.restore();
        } else if (v.kind === 'fire_wall') {
          // Line of dancing fire pillars
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const sFrom = worldToScreen(v.fromX, v.fromY);
          const sTo = worldToScreen(v.toX, v.toY);
          const flameCount = 7;
          for (let f = 0; f <= flameCount; f++) {
            const frac = f / flameCount;
            const fx = sFrom.x + (sTo.x - sFrom.x) * frac;
            const fy = sFrom.y + (sTo.y - sFrom.y) * frac;
            const flameH = (18 + Math.sin(now * 0.02 + f * 1.5) * 6) * (1 - progress * 0.4);

            this.ctx.fillStyle = '#f97316';
            this.ctx.shadowColor = '#ea580c';
            this.ctx.shadowBlur = 10;
            this.ctx.beginPath();
            this.ctx.moveTo(fx - 6, fy);
            this.ctx.lineTo(fx, fy - flameH);
            this.ctx.lineTo(fx + 6, fy);
            this.ctx.closePath();
            this.ctx.fill();

            this.ctx.fillStyle = '#fde047';
            this.ctx.beginPath();
            this.ctx.moveTo(fx - 3, fy);
            this.ctx.lineTo(fx, fy - flameH * 0.6);
            this.ctx.lineTo(fx + 3, fy);
            this.ctx.closePath();
            this.ctx.fill();
          }
          this.ctx.restore();
        } else if (v.kind === 'blast_wave') {
          // Expanding fiery combustion shockwave ring
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const rx = blastScreenRadiusX(v.radius || 100) * progress;
          if (rx > 0) {
            this.ctx.strokeStyle = '#ea580c';
            this.ctx.shadowColor = '#f97316';
            this.ctx.shadowBlur = 14;
            this.ctx.lineWidth = 4 * (1 - progress);
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
            this.ctx.stroke();
          }
          this.ctx.restore();
        } else if (v.kind === 'mirror_images') {
          // 3 holographic translucent blue/purple wizard clones
          this.ctx.save();
          this.ctx.globalAlpha = alpha * 0.75;
          const s = worldToScreen(v.x, v.y);
          const cloneDist = 38;

          for (let i = 0; i < 3; i++) {
            const a = (i * Math.PI * 2) / 3 + now * 0.0015;
            const cx = s.x + Math.cos(a) * cloneDist;
            const cy = s.y + (Math.sin(a) * cloneDist) / 2;

            this.ctx.shadowColor = '#c084fc';
            this.ctx.shadowBlur = 12;

            // Robe / Body
            this.ctx.fillStyle = 'rgba(168, 85, 247, 0.4)';
            this.ctx.strokeStyle = '#e9d5ff';
            this.ctx.lineWidth = 1.5;
            this.ctx.beginPath();
            this.ctx.moveTo(cx - 10, cy + 14);
            this.ctx.lineTo(cx, cy - 14);
            this.ctx.lineTo(cx + 10, cy + 14);
            this.ctx.closePath();
            this.ctx.fill();
            this.ctx.stroke();

            // Head & Hood
            this.ctx.fillStyle = '#a855f7';
            this.ctx.beginPath();
            this.ctx.arc(cx, cy - 16, 7, 0, Math.PI * 2);
            this.ctx.fill();

            // Floating magic spark in hand
            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(cx + 9, cy, 2.5 + Math.sin(now * 0.01 + i) * 1, 0, Math.PI * 2);
            this.ctx.fill();
          }
          this.ctx.restore();
        } else if (v.kind === 'temporal_warp') {
          // Chrono clock distortion ring with rotating clock hands
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const dialR = blastScreenRadiusX(65);

          this.ctx.strokeStyle = '#818cf8';
          this.ctx.shadowColor = '#6366f1';
          this.ctx.shadowBlur = 14;
          this.ctx.lineWidth = 2.5;
          this.ctx.beginPath();
          this.ctx.ellipse(s.x, s.y, dialR, dialR / 2, 0, 0, Math.PI * 2);
          this.ctx.stroke();

          // Rotating clock hands
          const handAngle = now * 0.012;
          this.ctx.strokeStyle = '#ffffff';
          this.ctx.lineWidth = 2;
          this.ctx.beginPath();
          this.ctx.moveTo(s.x, s.y);
          this.ctx.lineTo(s.x + Math.cos(handAngle) * (dialR * 0.7), s.y + (Math.sin(handAngle) * (dialR * 0.7)) / 2);
          this.ctx.stroke();

          this.ctx.beginPath();
          this.ctx.moveTo(s.x, s.y);
          this.ctx.lineTo(s.x + Math.cos(handAngle * 2.5) * (dialR * 0.45), s.y + (Math.sin(handAngle * 2.5) * (dialR * 0.45)) / 2);
          this.ctx.stroke();

          this.ctx.restore();
        } else if (v.kind === 'frost_nova') {
          // Expanding crystalline frost ring and 6-pointed ice crystals
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const rx = blastScreenRadiusX(v.radius || 60) * progress;
          if (rx > 0) {
            this.ctx.strokeStyle = '#67e8f9';
            this.ctx.lineWidth = 3;
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, 0, Math.PI * 2);
            this.ctx.stroke();

            // 6 Ice spikes radiating outward
            const spikes = 6;
            for (let i = 0; i < spikes; i++) {
              const phi = (Math.PI * 2 * i) / spikes + (progress * 0.3);
              const sx = s.x + rx * Math.cos(phi);
              const sy = s.y + (rx / 2) * Math.sin(phi);
              this.ctx.fillStyle = '#e0f2fe';
              this.ctx.beginPath();
              this.ctx.arc(sx, sy, 4 * (1 - progress), 0, Math.PI * 2);
              this.ctx.fill();
            }
          }
          this.ctx.restore();
        } else if (v.kind === 'mana_surge') {
          // Arcane tidal shockwave & ascending radiant mana motes
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const maxR = blastScreenRadiusX(v.radius || 110);
          const rx = maxR * Math.sqrt(progress);
          const ry = rx / 2;

          if (rx > 0) {
            // Ground arcane aura glow
            const groundGrad = this.ctx.createRadialGradient(s.x, s.y, 0, s.x, s.y, rx);
            groundGrad.addColorStop(0, 'rgba(56, 189, 248, 0.35)');
            groundGrad.addColorStop(0.6, 'rgba(14, 165, 233, 0.15)');
            groundGrad.addColorStop(1, 'rgba(2, 132, 199, 0)');
            this.ctx.fillStyle = groundGrad;
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, ry, 0, 0, Math.PI * 2);
            this.ctx.fill();

            // Outer sharp expanding mana crest ring
            this.ctx.strokeStyle = '#38bdf8';
            this.ctx.lineWidth = 3.5 * (1 - progress * 0.5);
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, ry, 0, 0, Math.PI * 2);
            this.ctx.stroke();

            // Inner harmonic ring
            if (progress > 0.12) {
              const innerRx = rx * 0.62;
              this.ctx.strokeStyle = '#bae6fd';
              this.ctx.lineWidth = 2 * (1 - progress);
              this.ctx.beginPath();
              this.ctx.ellipse(s.x, s.y, innerRx, innerRx / 2, 0, 0, Math.PI * 2);
              this.ctx.stroke();
            }

            // Ascending mana motes floating upwards around the player
            const sparkCount = 10;
            for (let i = 0; i < sparkCount; i++) {
              const angle = (Math.PI * 2 * i) / sparkCount + (i * 1.3);
              const dist = rx * (0.3 + (i % 4) * 0.18);
              const sparkX = s.x + Math.cos(angle) * dist;
              const sparkGroundY = s.y + Math.sin(angle) * (dist / 2);
              const rise = progress * (45 + (i % 3) * 20);
              const sparkY = sparkGroundY - rise;
              const sparkSize = Math.max(1.5, 3.5 * (1 - progress));

              this.ctx.fillStyle = i % 2 === 0 ? '#38bdf8' : '#ffffff';
              this.ctx.beginPath();
              this.ctx.arc(sparkX, sparkY, sparkSize, 0, Math.PI * 2);
              this.ctx.fill();
            }
          }
          this.ctx.restore();
        } else if (v.kind === 'holy_pillar') {
          // Ascending vertical pillar of golden light
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const width = blastScreenRadiusX(v.radius || 40);
          const height = (v.height || 90) * (0.8 + 0.2 * Math.sin(progress * Math.PI));

          // Ground halo
          this.ctx.strokeStyle = '#fde047';
          this.ctx.lineWidth = 2.5;
          this.ctx.beginPath();
          this.ctx.ellipse(s.x, s.y, width, width / 2, 0, 0, Math.PI * 2);
          this.ctx.stroke();

          // Light column
          const beamGrad = this.ctx.createLinearGradient(s.x, s.y, s.x, s.y - height);
          beamGrad.addColorStop(0, 'rgba(253, 224, 71, 0.7)');
          beamGrad.addColorStop(0.7, 'rgba(254, 240, 138, 0.4)');
          beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
          this.ctx.fillStyle = beamGrad;
          this.ctx.beginPath();
          this.ctx.moveTo(s.x - width * 0.7, s.y);
          this.ctx.lineTo(s.x - width * 0.4, s.y - height);
          this.ctx.lineTo(s.x + width * 0.4, s.y - height);
          this.ctx.lineTo(s.x + width * 0.7, s.y);
          this.ctx.closePath();
          this.ctx.fill();

          this.ctx.restore();
        } else if (v.kind === 'shadow_vortex') {
          // Swirling dark abyssal black hole
          this.ctx.save();
          this.ctx.globalAlpha = alpha;
          const s = worldToScreen(v.x, v.y);
          const rx = blastScreenRadiusX(v.radius || 50) * Math.sin(progress * Math.PI * 0.5);
          if (rx > 0) {
            this.ctx.strokeStyle = '#a855f7';
            this.ctx.lineWidth = 3;
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, progress * Math.PI, 0, Math.PI * 2);
            this.ctx.stroke();

            // Void eye/core
            this.ctx.fillStyle = '#581c87';
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx * 0.4, (rx * 0.4) / 2, 0, 0, Math.PI * 2);
            this.ctx.fill();
          }
          this.ctx.restore();
        } else if (v.kind === 'melee_slash') {
          // Distinct Melee Slashes / Claws / Fissures / Hammers / Thrusts
          this.ctx.save();
          this.ctx.globalAlpha = Math.min(1, alpha * 1.3);
          const s = worldToScreen(v.x, v.y);
          const rx = blastScreenRadiusX(v.reach || 65);
          const aimNx = Number.isFinite(v.aimNx) ? v.aimNx : Math.cos(v.angle || 0);
          const aimNy = Number.isFinite(v.aimNy) ? v.aimNy : Math.sin(v.angle || 0);
          const phi = isoArcAngle(aimNx, aimNy);

          const targetScreen = (Number.isFinite(v.targetX) && Number.isFinite(v.targetY))
            ? worldToScreen(v.targetX, v.targetY)
            : { x: s.x + Math.cos(phi) * (rx * 0.75), y: s.y + (Math.sin(phi) * (rx * 0.75)) / 2 };

          if (v.slashStyle === 'crush_hammer') {
            // Heavy downward hammer power slam & forward ground crack
            const shockR = Math.min(24, Math.max(6, (rx * 0.3) * (0.4 + 0.6 * progress)));

            // 1. Descending overhead power slam line (crashing down into ground)
            const dropDist = 32 * (1 - progress);
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.shadowColor = '#60a5fa';
            this.ctx.shadowBlur = 10;
            this.ctx.lineWidth = 3.5 * (1 - progress * 0.5);
            this.ctx.beginPath();
            this.ctx.moveTo(targetScreen.x, targetScreen.y - dropDist - 16);
            this.ctx.lineTo(targetScreen.x, targetScreen.y);
            this.ctx.stroke();

            // 2. Compact directional ground impact crack
            this.ctx.strokeStyle = '#94a3b8';
            this.ctx.lineWidth = Math.max(1, 2.5 * (1 - progress));
            this.ctx.beginPath();
            this.ctx.moveTo(targetScreen.x - shockR, targetScreen.y);
            this.ctx.lineTo(targetScreen.x + shockR, targetScreen.y);
            this.ctx.moveTo(targetScreen.x, targetScreen.y - shockR * 0.5);
            this.ctx.lineTo(targetScreen.x, targetScreen.y + shockR * 0.5);
            this.ctx.stroke();

            // 3. Radial impact sparks
            const sparkCount = 6;
            for (let i = 0; i < sparkCount; i++) {
              const spAngle = (Math.PI * 2 * i) / sparkCount + (i % 2 === 0 ? 0.2 : -0.2);
              const spDist = shockR * (0.8 + 0.6 * progress);
              const spX = targetScreen.x + Math.cos(spAngle) * spDist;
              const spY = targetScreen.y + (Math.sin(spAngle) * spDist) / 2;
              this.ctx.fillStyle = '#ffffff';
              this.ctx.beginPath();
              this.ctx.arc(spX, spY, Math.max(1, 2.5 * (1 - progress)), 0, Math.PI * 2);
              this.ctx.fill();
            }

            // 4. Impact center flash
            if (progress < 0.5) {
              const flashAlpha = (1 - progress / 0.5);
              this.ctx.fillStyle = '#ffffff';
              this.ctx.globalAlpha = alpha * flashAlpha;
              this.ctx.beginPath();
              this.ctx.arc(targetScreen.x, targetScreen.y, 6 * flashAlpha, 0, Math.PI * 2);
              this.ctx.fill();
            }
          } else if (v.slashStyle === 'beast_claw') {
            // 3 parallel sharp razor claw swipes
            const clawColor = v.color || '#ef4444';
            this.ctx.shadowColor = clawColor;
            this.ctx.shadowBlur = 12;
            const spreadAngle = Math.PI * 0.6;
            const fromAngle = phi - spreadAngle / 2;
            const toAngle = fromAngle + spreadAngle * progress;

            for (let offset = -10; offset <= 10; offset += 10) {
              const curRx = Math.max(10, rx + offset * 0.8);
              this.ctx.strokeStyle = offset === 0 ? '#ffffff' : clawColor;
              this.ctx.lineWidth = offset === 0 ? 3 : 2;
              this.ctx.beginPath();
              this.ctx.ellipse(s.x + offset * 0.6, s.y + offset * 0.3, curRx, curRx / 2, 0, fromAngle, toAngle);
              this.ctx.stroke();
            }
          } else if (v.slashStyle === 'ground_fissure') {
            // Linear jagged glowing magma fissure with sparks
            const len = rx * 1.4 * progress;
            const cosA = Math.cos(phi);
            const sinA = Math.sin(phi);
            this.ctx.strokeStyle = '#f97316';
            this.ctx.shadowColor = '#ea580c';
            this.ctx.shadowBlur = 14;
            this.ctx.lineWidth = Math.max(1.5, 4.5 * (1 - progress * 0.5));
            this.ctx.beginPath();
            this.ctx.moveTo(s.x, s.y);
            const steps = 7;
            for (let st = 1; st <= steps; st++) {
              const fract = st / steps;
              const zig = (st % 2 === 0 ? 1 : -1) * 7 * (1 - fract * 0.3);
              const px = s.x + cosA * len * fract - sinA * (zig * 0.5);
              const py = s.y + (sinA * len * fract + cosA * zig) / 2;
              this.ctx.lineTo(px, py);
            }
            this.ctx.stroke();
          } else if (v.slashStyle === 'thrust_spear') {
            // Piercing concentrated spear thrust beam & glint
            const len = rx * 1.5 * Math.sin(progress * Math.PI);
            const px = s.x + Math.cos(phi) * len;
            const py = s.y + (Math.sin(phi) * len) / 2;
            this.ctx.strokeStyle = v.color || '#e2e8f0';
            this.ctx.shadowColor = v.color || '#60a5fa';
            this.ctx.shadowBlur = 12;
            this.ctx.lineWidth = 4 * (1 - progress * 0.4);
            this.ctx.beginPath();
            this.ctx.moveTo(s.x, s.y);
            this.ctx.lineTo(px, py);
            this.ctx.stroke();

            // Bright core line
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 2;
            this.ctx.beginPath();
            this.ctx.moveTo(s.x, s.y);
            this.ctx.lineTo(px, py);
            this.ctx.stroke();

            // Glint starburst at tip
            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(px, py, Math.max(1, 5 * (1 - progress)), 0, Math.PI * 2);
            this.ctx.fill();
          } else if (v.slashStyle === 'whirlwind_ring') {
            // 360 spin double steel blade storm ring
            const color = v.color || '#38bdf8';
            this.ctx.strokeStyle = color;
            this.ctx.shadowColor = color;
            this.ctx.shadowBlur = 10;
            this.ctx.lineWidth = Math.max(1.5, 3.5 * (1 - progress));
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, progress * Math.PI * 4, 0, Math.PI * 2);
            this.ctx.stroke();

            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 1.5;
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx * 0.65, (rx * 0.65) / 2, -progress * Math.PI * 4, 0, Math.PI * 2);
            this.ctx.stroke();
          } else if (v.slashStyle === 'holy_smite') {
            // Descending radiant golden sword of light
            const color = '#fde047';
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.shadowColor = color;
            this.ctx.shadowBlur = 16;
            this.ctx.lineWidth = 4;
            const dropDist = 45 * (1 - progress);
            this.ctx.beginPath();
            this.ctx.moveTo(targetScreen.x, targetScreen.y - dropDist - 25);
            this.ctx.lineTo(targetScreen.x, targetScreen.y);
            this.ctx.stroke();

            // Golden cross flash on ground
            const crossLen = rx * 0.7 * (1 - progress);
            this.ctx.strokeStyle = color;
            this.ctx.lineWidth = 2.5;
            this.ctx.beginPath();
            this.ctx.moveTo(targetScreen.x - crossLen, targetScreen.y);
            this.ctx.lineTo(targetScreen.x + crossLen, targetScreen.y);
            this.ctx.moveTo(targetScreen.x, targetScreen.y - crossLen / 2);
            this.ctx.lineTo(targetScreen.x, targetScreen.y + crossLen / 2);
            this.ctx.stroke();
          } else if (v.slashStyle === 'shadow_strike') {
            // Dark purple void cross slash
            const color = '#a855f7';
            this.ctx.strokeStyle = color;
            this.ctx.shadowColor = '#581c87';
            this.ctx.shadowBlur = 14;
            this.ctx.lineWidth = 3.5;
            const arm = rx * 0.8 * progress;
            this.ctx.beginPath();
            this.ctx.moveTo(targetScreen.x - arm, targetScreen.y - arm / 2);
            this.ctx.lineTo(targetScreen.x + arm, targetScreen.y + arm / 2);
            this.ctx.moveTo(targetScreen.x + arm, targetScreen.y - arm / 2);
            this.ctx.lineTo(targetScreen.x - arm, targetScreen.y + arm / 2);
            this.ctx.stroke();
          } else {
            // Greatsword cleave / standard sweeping blade arc
            const spread = v.spread || Math.PI * 0.75;
            const halfSpread = spread / 2;
            const fromAngle = phi - halfSpread;
            const toAngle = fromAngle + spread * progress;
            const color = v.color || '#f59e0b';

            // Outer elemental glowing arc
            this.ctx.strokeStyle = color;
            this.ctx.shadowColor = color;
            this.ctx.shadowBlur = 12;
            this.ctx.lineWidth = Math.max(1.5, 4.5 * (1 - progress * 0.3));
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, fromAngle, toAngle);
            this.ctx.stroke();

            // Inner bright razor blade core
            this.ctx.strokeStyle = '#ffffff';
            this.ctx.lineWidth = 2;
            this.ctx.beginPath();
            this.ctx.ellipse(s.x, s.y, rx, rx / 2, 0, fromAngle, toAngle);
            this.ctx.stroke();

            // Leading blade edge spoke
            const tipX = s.x + rx * Math.cos(toAngle);
            const tipY = s.y + (rx / 2) * Math.sin(toAngle);
            this.ctx.beginPath();
            this.ctx.moveTo(s.x, s.y);
            this.ctx.lineTo(tipX, tipY);
            this.ctx.stroke();

            // Tip spark glint
            this.ctx.fillStyle = '#ffffff';
            this.ctx.beginPath();
            this.ctx.arc(tipX, tipY, Math.max(1, 4 * (1 - progress)), 0, Math.PI * 2);
            this.ctx.fill();
          }

          this.ctx.restore();
        }
      }
    } catch (err) {
      console.error("drawSkillVisuals error:", err);
    } finally {
      this.ctx.restore();
    }
  }

  // Floating Combat & Resource Text (Damage numbers, Mana restore, Heals, Stamina)
  // Drawn inside the camera transform right above world entities.
  drawFloatingTexts(floatingTexts) {
    if (!floatingTexts || floatingTexts.length === 0) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : 0;
    this.ctx.save();
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'middle';

    for (const ft of floatingTexts) {
      if (!ft) continue;
      const createdAt = ft.createdAt || now;
      const elapsed = (now - createdAt) / 1000;
      const duration = ft.duration || 1.1;
      if (elapsed < 0 || elapsed > duration) continue;

      const progress = Math.min(1, Math.max(0, elapsed / duration));
      // Fade in quickly during first 15%, fade out smoothly during last 35%
      let alpha = 1;
      if (progress < 0.15) {
        alpha = progress / 0.15;
      } else if (progress > 0.65) {
        alpha = Math.max(0, 1 - (progress - 0.65) / 0.35);
      }

      // Smooth rise upward: starts quick, rises upwards by ~38px
      const riseY = Math.pow(progress, 0.75) * 38;

      // Project world coordinate to screen under camera
      const s = worldToScreen(ft.x, ft.y);
      const drawX = s.x;
      const drawY = s.y - riseY;

      // Slight scale pop at spawn (scale 0.8 -> 1.12 -> 1.0)
      const scale = progress < 0.15
        ? (0.8 + (progress / 0.15) * 0.32)
        : (1.12 - ((progress - 0.15) / 0.85) * 0.12);

      this.ctx.save();
      this.ctx.translate(drawX, drawY);
      this.ctx.scale(scale, scale);
      this.ctx.globalAlpha = Math.max(0, Math.min(1, alpha));

      const fontSize = ft.size || 14;
      this.ctx.font = `bold ${fontSize}px sans-serif`;

      // Thick dark outline for high contrast against any terrain/spells
      this.ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      this.ctx.lineWidth = 3.5;
      this.ctx.lineJoin = 'round';
      this.ctx.strokeText(t(ft.text), 0, 0);

      // Main vibrant fill text
      this.ctx.fillStyle = ft.color || '#ffffff';
      this.ctx.fillText(t(ft.text), 0, 0);

      this.ctx.restore();
    }

    this.ctx.restore();
  }


  // A small transient toast for server-rejected actions (e.g. "unequip it
  // first") — the server previously only reached console.error, so a
  // rejected click produced no in-game feedback at all. Styled like the HUD
  // box (dark translucent panel, same monospace font); fades over its last
  // TOAST_FADE_MS rather than popping off abruptly. `toast` is
  // {message, expiresAt} in performance.now() units, or null/undefined to
  // draw nothing — the caller (Game) owns clearing it once expired.
  renderToast(toast) {
    const TOAST_FADE_MS = 500;
    const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    const remaining = toast.expiresAt - now;
    if (remaining <= 0) return;
    const alpha = Math.min(1, remaining / TOAST_FADE_MS);

    const text = t(String(toast.message));
    this.ctx.save();
    this.ctx.font = "13px monospace";
    const textW = this.ctx.measureText(text).width;
    const boxW = Math.min(GAME_WIDTH - 40, textW + 32);
    const boxH = 30;
    const boxX = (GAME_WIDTH - boxW) / 2;
    const boxY = GAME_HEIGHT - 56;

    this.ctx.globalAlpha = alpha;
    const success = toast.kind === "success";
    this.ctx.fillStyle = success ? "rgba(20,90,50,0.8)" : "rgba(120,20,20,0.75)";
    this.ctx.fillRect(boxX, boxY, boxW, boxH);
    this.ctx.strokeStyle = success ? "#4ade80" : "#ef4444";
    this.ctx.lineWidth = 1;
    this.ctx.strokeRect(boxX, boxY, boxW, boxH);
    this.ctx.fillStyle = "#f5f5f5";
    this.ctx.textAlign = "center";
    this.ctx.textBaseline = "middle";
    this.ctx.fillText(text, GAME_WIDTH / 2, boxY + boxH / 2 + 1);
    this.ctx.restore();
  }

  // Cast bar over the player's head: fills from 0 to 1 across the cast.
  // `cast` is {startedAt, durationMs} in performance.now() units. The server
  // decides when the cast really completes; this is the visual only.
  drawTeleportCastBar(cast, player) {
    const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    const frac = Math.max(0, Math.min(1, (now - cast.startedAt) / (cast.durationMs || 2500)));
    const s = worldToScreen(player.x + (player.width || 0) / 2, player.y + (player.height || 0) / 2);
    const w = 60, h = 8;
    const x = Math.round(s.x - w / 2);
    const y = Math.round(s.y - 78);
    const ctx = this.ctx;
    ctx.save();
    // A glow on the ground that tightens and brightens as the cast fills: a
    // ring closing in on the caster, plus a soft violet pool under the feet.
    if (typeof ctx.ellipse === "function") {
      const ringR = 62 - 34 * frac;
      const pulse = 0.65 + 0.35 * Math.sin(now * 0.012);
      ctx.beginPath();
      ctx.ellipse(s.x, s.y + 26, ringR, ringR * 0.5, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(167, 139, 250, ${0.35 + 0.5 * frac})`;
      ctx.lineWidth = 2 + 2 * frac;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(s.x, s.y + 26, 30, 15, 0, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(139, 92, 246, ${(0.12 + 0.28 * frac) * pulse})`;
      ctx.fill();
    }
    ctx.fillStyle = "rgba(10, 10, 24, 0.85)";
    ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
    ctx.fillStyle = "#8b5cf6";
    ctx.fillRect(x, y, Math.round(w * frac), h);
    ctx.strokeStyle = "#ddd6fe";
    ctx.lineWidth = 1;
    ctx.strokeRect(x - 0.5, y - 0.5, w + 1, h + 1);
    ctx.font = "bold 10px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.fillStyle = "#ede9fe";
    const label = t('Teleport {sec}s', { sec: (frac * (cast.durationMs || 2500) / 1000).toFixed(1) });
    ctx.strokeText(label, s.x, y - 4);
    ctx.fillText(label, s.x, y - 4);
    ctx.restore();
  }

  // Arrival banner: place name and the monster level band, top-centre, fading
  // in and out. `banner` is {name, levelText, startedAt, expiresAt} in
  // performance.now() units; Game clears it once expired.
  renderLocationBanner(banner) {
    const FADE_MS = 700;
    const now = (typeof performance !== "undefined" && performance.now) ? performance.now() : 0;
    const remaining = banner.expiresAt - now;
    const age = now - banner.startedAt;
    if (remaining <= 0) return;
    const alpha = Math.max(0, Math.min(1, remaining / FADE_MS, age / FADE_MS));
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(0,0,0,0.85)";
    ctx.fillStyle = "#f8fafc";
    ctx.font = "bold 28px serif";
    ctx.lineWidth = 5;
    ctx.strokeText(t(banner.name), GAME_WIDTH / 2, 92);
    ctx.fillText(t(banner.name), GAME_WIDTH / 2, 92);
    if (banner.levelText) {
      ctx.font = "bold 15px monospace";
      ctx.lineWidth = 4;
      ctx.fillStyle = "#fbbf24";
      ctx.strokeText(t(banner.levelText), GAME_WIDTH / 2, 116);
      ctx.fillText(t(banner.levelText), GAME_WIDTH / 2, 116);
    }
    ctx.restore();
  }

  // A small diamond, coloured by the item type's category. The name is drawn
  // only when the player is close enough to actually loot it, so a busy field
  // of drops does not become a wall of text.
  drawGroundItem(item, inventory, player) {
    // The loot filter's verdict for this item (null filter = no rules = drawn as it always was).
    // A hidden item is skipped entirely, unless the show-all key is held: then it is drawn dimmed,
    // so a player can see what the filter is hiding and fix a rule that is too greedy.
    const types = inventory && inventory.types ? inventory.types : null;
    const verdict = this._lootFilter && this._lootFilter.config
      ? verdictFor(item, this._lootFilter, (id) => (types ? types.get(id) || null : null))
      : null;
    const showAll = this._lootShowAll === true;
    if (verdict && verdict.hidden && !showAll) return;
    const style = verdict && verdict.style ? verdict.style : null;

    // worldToScreen returns the diamond's CENTRE (see the tile draw above,
    // which draws its vertices at s.y +/- halfH / s.x +/- halfW around this
    // same point) — so no lift is needed to sit the marker on the tile.
    // Unlike here, the projectile draw intentionally lifts by its shot's own
    // anchor (SOMET-326: attackAnchor.js's anchorY, resolved from the
    // shooter's body — it used to be a flat ISO_TILE_H/2), because projectiles
    // fly at body height rather than resting on the ground.
    const s = worldToScreen(item.x, item.y);
    const dx = s.x, dy = s.y;
    const type = types ? types.get(item.typeId) : null;
    const color = type && type.category === "armor" ? "#7ec8e3" : "#e3c27e";
    const r = 9;
    this.ctx.save();
    if (verdict && verdict.hidden) this.ctx.globalAlpha = 0.4;
    // A light beam straight up from the item, for the rule's "beam" option.
    if (style && style.beam) this.drawLootBeam(dx, dy, style.beamColor || style.textColor || rarityColor(item.rarity) || "#ffffff");
    // SOMET-490: the grade halo goes down FIRST, so the item marker below
    // draws over it rather than under it -- a glow painted after the diamond
    // would wash the item's own category colour out. Nothing here replaces the
    // canvas transform (translate/scale COMPOSE with whatever the camera has
    // already applied); the wall-side pass got that wrong once and silently
    // dropped everything drawn before it.
    this.drawRarityGlow(dx, dy, r, item.rarity);
    this.ctx.fillStyle = color;
    this.ctx.strokeStyle = "rgba(0,0,0,0.6)";
    this.ctx.lineWidth = 2;
    this.ctx.beginPath();
    this.ctx.moveTo(dx, dy - r);
    this.ctx.lineTo(dx + r, dy);
    this.ctx.lineTo(dx, dy + r);
    this.ctx.lineTo(dx - r, dy);
    this.ctx.closePath();
    this.ctx.fill();
    this.ctx.stroke();
    if (type) {
      let near = false;
      if (player) {
        const pdx = (player.x + player.width / 2) - item.x;
        const pdy = (player.y + player.height / 2) - item.y;
        near = pdx * pdx + pdy * pdy <= PICKUP_RADIUS * PICKUP_RADIUS;
      }
      // The name plate: as before when the player is close, plus always for an Emphasize rule and
      // for every item while the show-all key is held.
      if (near || showAll || (verdict && verdict.emphasized)) {
        this.drawLootLabel(t(type.name), dx, dy - r - 6, item.rarity, style);
      }
    }
    this.ctx.restore();
  }

  // The item name above a ground item. Colour, plate and size come from the matching rule; with no
  // rule it is the plain white 12px text it has always been.
  drawLootLabel(text, x, y, rarity, style) {
    const ctx = this.ctx;
    const size = style && style.fontSize ? style.fontSize : 12;
    const fill = (style && style.textColor) || (style ? rarityColor(rarity) : null) || "#fff";
    ctx.font = size + "px sans-serif";
    ctx.textAlign = "center";
    if (style && style.bgColor) {
      const w = ctx.measureText(text).width;
      const padX = 4, padY = 2;
      ctx.fillStyle = style.bgColor;
      ctx.fillRect(x - w / 2 - padX, y - size - padY + 2, w + padX * 2, size + padY * 2);
    }
    ctx.fillStyle = fill;
    ctx.fillText(text, x, y);
  }

  // A vertical light beam rising from a ground item: a thin gradient bar, bright at the base and
  // fading out toward the top, plus a small pool of light at its foot.
  drawLootBeam(x, y, color) {
    const ctx = this.ctx;
    const top = y - 120;
    const g = ctx.createLinearGradient(x, y, x, top);
    const strong = withAlpha(color.length === 7 ? color : "#ffffff", 0.85);
    const none = withAlpha(color.length === 7 ? color : "#ffffff", 0);
    if (!strong || !none) return;
    g.addColorStop(0, strong);
    g.addColorStop(1, none);
    ctx.fillStyle = g;
    ctx.fillRect(x - 2, top, 4, y - top);
  }

  // The rarity halo: an iso-flattened radial gradient under a ground item.
  //
  // Colour comes from core/rarityColors.js, the SAME module the inventory
  // panel tints its cells from -- the ground must never disagree with the
  // tooltip a player opens two seconds later.
  //
  // A white / absent / unrecognised grade draws NOTHING and returns early, so
  // an item that predates SOMET-480 renders exactly as it did before this
  // method existed.
  drawRarityGlow(dx, dy, r, rarity) {
    const base = rarityGlowColor(rarity);
    if (!base) return;
    const inner = withAlpha(base, 0.55);
    const outer = withAlpha(base, 0);
    if (!inner || !outer) return; // malformed palette entry: draw nothing, not a black blob
    const R = r * 2.4;
    this.ctx.save();
    // translate + scale, never setTransform: these MULTIPLY into the camera
    // transform already on the stack. The 0.5 y-scale is the isometric tile
    // ratio, so the halo reads as a pool of light lying on the ground rather
    // than a sphere floating in front of it.
    this.ctx.translate(dx, dy);
    this.ctx.scale(1, 0.5);
    const g = this.ctx.createRadialGradient(0, 0, 0, 0, 0, R);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    this.ctx.fillStyle = g;
    this.ctx.beginPath();
    this.ctx.arc(0, 0, R, 0, Math.PI * 2);
    this.ctx.fill();
    this.ctx.restore();
  }

  // World point art (SOMET-584). One body path for every fixed point: the
  // bound type draws through drawEntity exactly as a decoration does, with
  // the treatment's alpha on top and, for an unlit waypoint, a ground ring
  // so the state is legible on any art.
  drawPointBody(def, x, y, treatment = { alpha: 1, ring: false, stateKey: null }) {
    const s = worldToScreen(x, y);
    this.ctx.save();
    if (treatment.ring) {
      this.ctx.globalAlpha = 0.9;
      // SOMET-588: was its own copy of the waypoint diamond's colour --
      // shares landmarkColor so an unlit waypoint's ring and its diamond
      // can never drift apart when the palette changes.
      this.ctx.strokeStyle = landmarkColor("waypoint");
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, s.y, 28, 14, 0, 0, Math.PI * 2);
      this.ctx.stroke();
    }
    this.ctx.globalAlpha = treatment.alpha;
    const ref = pointBodyRef(def, x, y, { stateKey: treatment.stateKey });
    // SOMET-584 review round 2 (T9 finding B) wanted the drawn body's on-screen
    // height so a caption lifts above it rather than landing inside it.
    // SOMET-588: drawEntity now returns the REAL fit-scaled height (not the
    // catalog box) -- a width-constrained body (e.g. a wide arch capped by
    // boxW) fits shorter than its box and used to over-lift the caption into
    // the empty space above the art.
    const drawnHeight = this.drawEntity(ref);
    this.ctx.restore();
    return drawnHeight;
  }

  // A resolvable def (pointArtDef already checked render_mode/image/sprite
  // SHAPE) is not the same as art that can actually be drawn RIGHT NOW: the
  // ImageManager may still be loading it, or it 404'd. Without this check
  // drawPointBody would still call drawEntity, which falls through to its own
  // `fillStyle = e.color || "#c0392b"; fillRect(...)` box -- a NEW colored
  // rectangle, not "the old placeholder shape" the spec requires. So this
  // mirrors drawEntity's own sprite-then-legacy-image gate, one step earlier,
  // purely to decide readiness (no drawing happens here).
  _pointArtReady(def, stateKey) {
    const mode = RenderSystem.resolveRenderMode(def, this.renderModeOverride);
    if (mode === "rect") return false;
    if (RenderSystem.resolveSprite({ ...def, stateKey }, this.imageManager, mode, this.nowMs)) return true;
    return !!(def.image && this.imageManager && this.imageManager.get(def.image));
  }

  // The drawn body's on-screen height when art drew -- callers use it to lift
  // their caption above the body instead of a fixed placeholder radius
  // (SOMET-584 review round 2, T9 finding B) -- or `false` when nothing drew,
  // so the caller keeps its placeholder shape.
  _drawPointArtAt(artName, x, y, treatment) {
    const def = pointArtDef(artName, this.entityDefs);
    if (!def || !this._pointArtReady(def, treatment.stateKey)) return false;
    return this.drawPointBody(def, x, y, treatment);
  }

  // planLandmarkBodies only knows the CATALOG shape (render_mode/image/sprite
  // fields), not whether the image is actually loaded yet. Demote any body
  // whose art has no pixels right now back to its diamond -- pulling it out
  // of skipBody too -- so a still-loading or 404'd image never becomes
  // drawEntity's colored-rect fallback in place of a landmark's usual marker
  // (SOMET-584 review fix round 1, #2). Chosen over filtering entityDefs
  // before planLandmarkBodies runs: this way pointArt.js stays a pure
  // function of the catalog shape, and readiness (an ImageManager / per-frame
  // concern) is decided here, next to _pointArtReady's other call site.
  _readyLandmarkPlan(landmarks) {
    const plan = planLandmarkBodies(landmarks, this.entityDefs);
    plan.bodies = plan.bodies.filter((b) => {
      if (this._pointArtReady(b.def, b.treatment.stateKey)) return true;
      plan.skipBody.delete(b.landmark);
      return false;
    });
    return plan;
  }

  // A village's merchant: a fixed marker (no facing/animation) at the
  // village's merchantX/Y from the join frame. Distinct color + always-on
  // label distinguish it from a transient ground-item drop at a glance.
  drawMerchant(m, player = null) {
    const s = worldToScreen(m.x, m.y);
    const dx = s.x, dy = s.y;
    const r = 11;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(m.art, m.x, m.y, pointStateTreatment("merchant", m));
    if (!drewArt) {
      this.ctx.fillStyle = "#c084fc";
      this.ctx.strokeStyle = "rgba(0,0,0,0.6)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r);
      this.ctx.lineTo(dx + r, dy);
      this.ctx.lineTo(dx, dy + r);
      this.ctx.lineTo(dx - r, dy);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();
    }
    // SOMET-584 review round 2 (T9 finding B): the caption must clear the
    // ART body's real height, not the placeholder's fixed radius `r`, or it
    // lands inside a tall body instead of above it.
    const lift = drewArt ? drewArt : r;
    this.ctx.fillStyle = "#fff";
    this.ctx.font = "12px sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText(t("Merchant"), dx, dy - lift - 6);

    // Show prompt when player is within interact range
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      const d = Math.hypot(m.x - pcx, m.y - pcy);
      if (d <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#c084fc";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[e] Trade"), dx, dy + r + 14);
        this.ctx.fillText(t("[e] Trade"), dx, dy + r + 14);
      }
    }

    this.ctx.restore();
  }

  // Dedicated Skill Gem Merchant NPC (PoE-Style Gemcutter in settlement)
  drawGemMerchant(gm, player = null) {
    const s = worldToScreen(gm.x, gm.y);
    const dx = s.x, dy = s.y;
    const r = 11;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(gm.art, gm.x, gm.y, pointStateTreatment("gem_merchant", gm));
    if (!drewArt) {
      this.ctx.fillStyle = "#06b6d4";
      this.ctx.strokeStyle = "rgba(0,0,0,0.65)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r);
      this.ctx.lineTo(dx + r, dy);
      this.ctx.lineTo(dx, dy + r);
      this.ctx.lineTo(dx - r, dy);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();

      // Inner diamond facet
      this.ctx.fillStyle = "#a5f3fc";
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r * 0.45);
      this.ctx.lineTo(dx + r * 0.45, dy);
      this.ctx.lineTo(dx, dy + r * 0.45);
      this.ctx.lineTo(dx - r * 0.45, dy);
      this.ctx.closePath();
      this.ctx.fill();
    }

    // SOMET-584 review round 2 (T9 finding B).
    const lift = drewArt ? drewArt : r;
    this.ctx.fillStyle = "#ecfeff";
    this.ctx.font = "bold 12px sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText(t("Gem Merchant"), dx, dy - lift - 6);

    // Show prompt when player is within interact range
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      const d = Math.hypot(gm.x - pcx, gm.y - pcy);
      if (d <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#22d3ee";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[e] Skill Gems"), dx, dy + r + 14);
        this.ctx.fillText(t("[e] Skill Gems"), dx, dy + r + 14);
      }
    }
    this.ctx.restore();
  }

  // Skill Merchant / Trainer: fixed world marker opposite the bank chest.
  // Azure/cyan diamond (#38bdf8) with star symbol and "[e] Skills" prompt.
  // The village blacksmith. Until an admin binds art to the kind he is a forge-orange anvil
  // marker with a label, like the other posts' placeholders.
  drawBlacksmith(bs, player = null) {
    const s = worldToScreen(bs.x, bs.y);
    const dx = s.x, dy = s.y;
    const r = 12;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(bs.art, bs.x, bs.y, pointStateTreatment("blacksmith", bs));
    if (!drewArt) {
      // An anvil: a flat top on a narrow waist and a base.
      this.ctx.fillStyle = "#f97316";
      this.ctx.strokeStyle = "rgba(0,0,0,0.65)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx - r, dy - 6);
      this.ctx.lineTo(dx + r, dy - 6);
      this.ctx.lineTo(dx + r - 5, dy);
      this.ctx.lineTo(dx + 4, dy);
      this.ctx.lineTo(dx + 7, dy + 8);
      this.ctx.lineTo(dx - 7, dy + 8);
      this.ctx.lineTo(dx - 4, dy);
      this.ctx.lineTo(dx - r + 5, dy);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();
      this.ctx.fillStyle = "#fff7ed";
      this.ctx.font = "bold 10px sans-serif";
      this.ctx.textAlign = "center";
      this.ctx.textBaseline = "middle";
      this.ctx.fillText("🔨", dx, dy - 12);
    }
    this.ctx.font = "12px sans-serif";
    this.ctx.textBaseline = "alphabetic";
    this.ctx.textAlign = "center";
    this.ctx.fillStyle = "#fff";
    const lift = drewArt ? drewArt : r + 4;
    this.ctx.fillText(t(bs.name || "Blacksmith"), dx, dy - lift - 6);
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      if (Math.hypot(bs.x - pcx, bs.y - pcy) <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#fb923c";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[e] Enchant"), dx, dy + r + 14);
        this.ctx.fillText(t("[e] Enchant"), dx, dy + r + 14);
      }
    }
    this.ctx.restore();
  }

  drawSkillMerchant(sm, player = null) {
    const s = worldToScreen(sm.x, sm.y);
    const dx = s.x, dy = s.y;
    const r = 11;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(sm.art, sm.x, sm.y, pointStateTreatment("skill_merchant", sm));
    if (!drewArt) {
      this.ctx.fillStyle = "#38bdf8";
      this.ctx.strokeStyle = "rgba(0,0,0,0.6)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r);
      this.ctx.lineTo(dx + r, dy);
      this.ctx.lineTo(dx, dy + r);
      this.ctx.lineTo(dx - r, dy);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();

      // Star icon in center
      this.ctx.fillStyle = "#ffffff";
      this.ctx.font = "bold 10px sans-serif";
      this.ctx.textAlign = "center";
      this.ctx.textBaseline = "middle";
      this.ctx.fillText("✦", dx, dy);
    }

    this.ctx.font = "12px sans-serif";
    this.ctx.textBaseline = "alphabetic";
    // SOMET-584 review fix round 1 (#1): textAlign used to be set only inside
    // the star-icon block above, which the art gate now skips. drawPointBody
    // saves/restores around drawEntity, so a fresh context reaches here with
    // no textAlign set at all -- reset it here, unconditionally, same as the
    // other four draw methods already do outside their gate.
    this.ctx.textAlign = "center";
    this.ctx.fillStyle = "#fff";
    // SOMET-584 review round 2 (T9 finding B).
    const lift = drewArt ? drewArt : r;
    this.ctx.fillText(t("Skill Trainer"), dx, dy - lift - 6);

    // Show prompt when player is within interact range
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      const d = Math.hypot(sm.x - pcx, sm.y - pcy);
      if (d <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#38bdf8";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[e] Skills"), dx, dy + r + 14);
        this.ctx.fillText(t("[e] Skills"), dx, dy + r + 14);
      }
    }
    this.ctx.restore();
  }

  // A quest node (herb, tendril, obelisk, crystal, ...): a glowing marker the
  // player walks up to and presses E on. Spent nodes are dimmed and quiet.
  drawQuestNode(qn, player = null) {
    const s = worldToScreen(qn.x, qn.y);
    const dx = s.x, dy = s.y;
    const ctx = this.ctx;
    const pulse = Math.sin(this.nowMs * 0.005 + qn.x * 0.01) * 0.25 + 0.75;
    const done = !!qn.done;
    ctx.save();
    ctx.globalAlpha = done ? 0.35 : 1;
    ctx.beginPath();
    ctx.ellipse(dx, dy + 2, 16, 8, 0, 0, Math.PI * 2);
    ctx.fillStyle = done ? "rgba(148,163,184,0.25)" : `rgba(56,189,248,${0.35 * pulse})`;
    ctx.fill();
    ctx.fillStyle = done ? "#94a3b8" : "#7dd3fc";
    ctx.strokeStyle = "rgba(0,0,0,0.75)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(dx, dy - 14);
    ctx.lineTo(dx + 9, dy - 4);
    ctx.lineTo(dx, dy + 6);
    ctx.lineTo(dx - 9, dy - 4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    if (player && !done) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      if (Math.hypot(qn.x - pcx, qn.y - pcy) <= WORLD_CHEST_PROMPT_R) {
        ctx.globalAlpha = 1;
        ctx.textAlign = "center";
        ctx.font = "bold 11px sans-serif";
        ctx.fillStyle = "#7dd3fc";
        ctx.strokeStyle = "rgba(0,0,0,0.85)";
        ctx.lineWidth = 2;
        const label = `[e] ${t(qn.name || "Interact")}`;
        ctx.strokeText(label, dx, dy + 24);
        ctx.fillText(label, dx, dy + 24);
      }
    }
    ctx.restore();
  }

  // Village quest giver NPC (SOMET-678: name + art are its bound entity)
  drawQuestGiver(qg, player = null) {
    const s = worldToScreen(qg.x, qg.y);
    const dx = s.x, dy = s.y;
    const r = 12;
    this.ctx.save();

    // Radiant amber/gold pulsing aura beneath NPC
    const pulse = Math.sin(this.nowMs * 0.004) * 0.2 + 0.8;
    this.ctx.beginPath();
    this.ctx.ellipse(dx, dy + 2, r * 1.5, r * 0.75, 0, 0, Math.PI * 2);
    this.ctx.fillStyle = `rgba(234, 179, 8, ${0.25 * pulse})`;
    this.ctx.fill();

    const drewArt = this._drawPointArtAt(qg.art, qg.x, qg.y, pointStateTreatment("quest_giver", qg));
    if (!drewArt) {
      // Golden diamond body
      this.ctx.fillStyle = "#eab308";
      this.ctx.strokeStyle = "rgba(0,0,0,0.7)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r);
      this.ctx.lineTo(dx + r, dy);
      this.ctx.lineTo(dx, dy + r);
      this.ctx.lineTo(dx - r, dy);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();

      // Inner jewel facet
      this.ctx.fillStyle = "#fef08a";
      this.ctx.beginPath();
      this.ctx.moveTo(dx, dy - r * 0.5);
      this.ctx.lineTo(dx + r * 0.5, dy);
      this.ctx.lineTo(dx, dy + r * 0.5);
      this.ctx.lineTo(dx - r * 0.5, dy);
      this.ctx.closePath();
      this.ctx.fill();
    }

    const lift = drewArt ? drewArt : r;

    // Label: the giver entity name sent by the server
    this.ctx.textAlign = "center";
    this.ctx.font = "bold 12px sans-serif";
    this.ctx.textBaseline = "alphabetic";
    this.ctx.fillStyle = "#fef08a";
    this.ctx.fillText(t(qg.name || "Quest Giver"), dx, dy - lift - 2);

    // Prompt [e] Quests when close
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      const d = Math.hypot(qg.x - pcx, qg.y - pcy);
      if (d <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#facc15";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[e] Quests"), dx, dy + r + 14);
        this.ctx.fillText(t("[e] Quests"), dx, dy + r + 14);
      }
    }

    // "!" a quest can be taken, "?" one is ready to turn in (set by Game._refreshQuestMarkers).
    if (qg.marker) {
      const bob = Math.sin(this.nowMs * 0.006) * 3;
      this.ctx.textAlign = "center";
      this.ctx.font = "bold 22px sans-serif";
      this.ctx.strokeStyle = "rgba(0,0,0,0.9)";
      this.ctx.lineWidth = 3;
      this.ctx.fillStyle = qg.marker === "?" ? "#facc15" : "#fde047";
      // One marker, above the name label (the label sits at dy - lift - 2).
      const markY = dy - lift - 20 + bob;
      this.ctx.textBaseline = "alphabetic";
      this.ctx.strokeText(qg.marker, dx, markY);
      this.ctx.fillText(qg.marker, dx, markY);
    }

    this.ctx.restore();
  }

  // SOMET-310 — the account chest's world marker, drawn beside the merchant it
  // shares a village with. Same diamond footprint and label placement as
  // drawMerchant above so the two read as a matched pair of village services;
  // amber rather than violet, and squatter, so which one a player is walking
  // toward is legible at a glance without reading the label.
  drawBank(b, player = null) {
    const s = worldToScreen(b.x, b.y);
    const dx = s.x, dy = s.y;
    const r = 11;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(b.art, b.x, b.y, pointStateTreatment("bank", b));
    if (!drewArt) {
      this.ctx.fillStyle = "#caa24a";
      this.ctx.strokeStyle = "rgba(0,0,0,0.6)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx - r, dy - r * 0.55);
      this.ctx.lineTo(dx + r, dy - r * 0.55);
      this.ctx.lineTo(dx + r, dy + r * 0.55);
      this.ctx.lineTo(dx - r, dy + r * 0.55);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();
      // Lid seam, so the chest reads as a chest rather than a plain box.
      this.ctx.beginPath();
      this.ctx.moveTo(dx - r, dy - r * 0.1);
      this.ctx.lineTo(dx + r, dy - r * 0.1);
      this.ctx.stroke();
    }
    // SOMET-584 review round 2 (T9 finding B).
    const lift = drewArt ? drewArt : r;
    this.ctx.fillStyle = "#fff";
    this.ctx.font = "12px sans-serif";
    this.ctx.textAlign = "center";
    this.ctx.fillText(t("Chest"), dx, dy - lift - 6);

    // Show prompt when player is within interact range
    if (player) {
      const pcx = player.x + (player.width || 0) / 2;
      const pcy = player.y + (player.height || 0) / 2;
      const d = Math.hypot(b.x - pcx, b.y - pcy);
      if (d <= WORLD_CHEST_PROMPT_R) {
        this.ctx.font = "bold 11px sans-serif";
        this.ctx.fillStyle = "#fbbf24";
        this.ctx.strokeStyle = "rgba(0,0,0,0.85)";
        this.ctx.lineWidth = 2;
        this.ctx.strokeText(t("[b] Open"), dx, dy + r + 14);
        this.ctx.fillText(t("[b] Open"), dx, dy + r + 14);
      }
    }

    this.ctx.restore();
  }

  // SOMET-372 -- a WORLD chest: guarded, lootable, and a different object from
  // the account chest drawBank marks (that one is a village service and is
  // always amber; this one changes with its state, and a player must be able
  // to tell "still guarded" from "ready to open" from across a clearing).
  //
  // The three states come straight off the server frame and are never derived
  // here: `locked` means its guard is alive, `unlocked` means the guard is
  // dead and the loot is waiting, `opened` means it has been looted (a field
  // chest relocks later; a vault chest never does).
  //
  // `player` is passed only for the prompt distance, which is COSMETIC. Range
  // is the authority's decision -- it proximity-picks the nearest chest within
  // its own INTERACT_RADIUS and answers "no chest nearby" when there is none.
  // Deliberately not importing that constant: a second copy in the client is a
  // second thing to keep in step, and being wrong here costs a hint, not an
  // action.
  drawWorldChest(c, player) {
    const view = chestView(c);
    const state = view.state;
    const s = worldToScreen(c.x, c.y);
    const dx = s.x, dy = s.y;
    const r = 13;
    this.ctx.save();
    const drewArt = this._drawPointArtAt(c.art, c.x, c.y, pointStateTreatment("chest", c));
    if (!drewArt) {
      const body = state === "opened" ? "#4a4033" : state === "unlocked" ? "#e0b64e" : "#8a8f98";
      this.ctx.fillStyle = body;
      this.ctx.strokeStyle = "rgba(0,0,0,0.65)";
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.moveTo(dx - r, dy - r * 0.6);
      this.ctx.lineTo(dx + r, dy - r * 0.6);
      this.ctx.lineTo(dx + r, dy + r * 0.6);
      this.ctx.lineTo(dx - r, dy + r * 0.6);
      this.ctx.closePath();
      this.ctx.fill();
      this.ctx.stroke();
      // An opened chest gets its lid seam drawn ABOVE the body (a raised lid)
      // rather than across it, so a looted chest is distinguishable from an
      // unlooted one even in greyscale or at the edge of the screen.
      this.ctx.beginPath();
      if (state === "opened") {
        this.ctx.moveTo(dx - r, dy - r * 0.6);
        this.ctx.lineTo(dx + r * 0.2, dy - r * 1.25);
      } else {
        this.ctx.moveTo(dx - r, dy - r * 0.15);
        this.ctx.lineTo(dx + r, dy - r * 0.15);
      }
      this.ctx.stroke();
      // Keyhole, on a closed chest only -- it is what reads as "there is
      // something to open here" at a glance.
      if (state !== "opened") {
        this.ctx.fillStyle = "rgba(0,0,0,0.65)";
        this.ctx.beginPath();
        this.ctx.arc(dx, dy + r * 0.1, 2.5, 0, Math.PI * 2);
        this.ctx.fill();
      }
    }
    // SOMET-584 review round 2 (T9 finding B).
    const lift = drewArt ? drewArt : r;
    this.ctx.fillStyle = "#fff";
    this.ctx.font = "12px sans-serif";
    this.ctx.textAlign = "center";
    const label = view.label.startsWith("Looted — opens again in ") ? t("Looted — opens again in {time}", { time: view.label.slice("Looted — opens again in ".length) }) : t(view.label);
    this.ctx.fillText(label, dx, dy - lift - 6);
    // The hint, only when the player is plausibly close enough for the key to
    // do something, and never on a chest with nothing left in it.
    if (state !== "opened" && player) {
      const pxc = player.x + (player.width || 0) / 2;
      const pyc = player.y + (player.height || 0) / 2;
      if (Math.hypot(pxc - c.x, pyc - c.y) <= WORLD_CHEST_PROMPT_R) {
        this.ctx.fillStyle = "#ffe9a8";
        this.ctx.fillText(t("[f] open"), dx, dy + r + 14);
      }
    }
    this.ctx.restore();
  }

  // Draw doorway map transitions with destination names so players see where edges lead
  drawDoorways(doorways, chunkedMap, _player) {
    if (!Array.isArray(doorways) || doorways.length === 0 || !chunkedMap) return;
    const W = chunkedMap.width, H = chunkedMap.height;
    if (!W || !H) return;
    const midW = Math.floor(W / 2), midH = Math.floor(H / 2);
    const at = {
      N: { col: midW, row: 0, label: 'North' },
      S: { col: midW, row: H - 1, label: 'South' },
      W: { col: 0, row: midH, label: 'West' },
      E: { col: W - 1, row: midH, label: 'East' },
    };

    for (const d of doorways) {
      const edge = d.edge;
      const pos = at[edge];
      if (!pos) continue;
      const wx = (pos.col + 0.5) * 100;
      const wy = (pos.row + 0.5) * 100;
      const s = worldToScreen(wx, wy);

      const toName = d.toName || 'Next Map';
      const text = `🚪 ${t('To {name} ({dir})', { name: t(toName), dir: t(pos.label) })}`;

      this.ctx.save();
      this.ctx.font = 'bold 12px sans-serif';
      this.ctx.textAlign = 'center';
      this.ctx.textBaseline = 'middle';

      const metrics = this.ctx.measureText ? this.ctx.measureText(text) : { width: text.length * 7.5 };
      const padX = 8;
      const boxW = (metrics.width || 80) + padX * 2;
      const boxH = 22;
      const labelY = s.y - 45;

      // Glow / border pill
      this.ctx.fillStyle = 'rgba(18, 18, 31, 0.88)';
      this.ctx.strokeStyle = '#c084fc';
      this.ctx.lineWidth = 2;

      if (this.ctx.roundRect) {
        this.ctx.beginPath();
        this.ctx.roundRect(s.x - boxW / 2, labelY - boxH / 2, boxW, boxH, 5);
        this.ctx.fill();
        this.ctx.stroke();
      } else if (this.ctx.strokeRect) {
        this.ctx.fillRect(s.x - boxW / 2, labelY - boxH / 2, boxW, boxH);
        this.ctx.strokeRect(s.x - boxW / 2, labelY - boxH / 2, boxW, boxH);
      } else {
        this.ctx.fillRect(s.x - boxW / 2, labelY - boxH / 2, boxW, boxH);
      }

      this.ctx.fillStyle = '#f3e8ff';
      if (this.ctx.fillText) {
        this.ctx.fillText(text, s.x, labelY);
      }
      this.ctx.restore();
    }
  }

  // Status-effect rings at an affected actor's feet, one per active effect,
  // coloured from the SAME element palette the projectiles and blast rings use
  // (see statusEffects.js) so a burn reads as belonging to the fire bolt that
  // caused it.
  //
  // COORDINATES: the caller passes (cx, feetY) taken straight off the values
  // it has ALREADY computed for its sprite — cx is worldToScreen's x, feetY is
  // `drawY + h`, which is the expression drawCreature/drawEntity already use to
  // put an actor's feet on the diamond. Nothing is re-derived here.
  //
  // Since SOMET-319 an actor's feet sit ON the diamond centre (drawY = s.y - h
  // => drawY + h = s.y), the same point drawGroundItem uses, so the ring and a
  // dropped item now agree about where the ground is. Keep taking feetY from
  // the caller's own `drawY + h` rather than reading s.y here: the sprite's
  // vertical anchor has moved once already, and a ring that derives it
  // independently is a ring that silently detaches the next time it moves.
  //
  // The 2:1 ellipse (rx, rx/2) is the same ground-plane projection blastScreen-
  // RadiusX documents. Rings are drawn OUTWARD (each successive effect larger)
  // rather than stacked, so two effects stay individually readable instead of
  // the second painting over the first.
  _drawEffectRings(cx, feetY, w, effects) {
    const active = normalizeEffects(effects);
    if (active.length === 0) return;
    this.ctx.save();
    this.ctx.lineWidth = 2;
    // A soft filled glow under the first (lowest-ordered) effect, so an
    // affected actor reads as tinted at a glance rather than only on close
    // inspection of a thin outline.
    const glow = effectColor(active[0]);
    if (glow) {
      this.ctx.globalAlpha = 0.22;
      this.ctx.fillStyle = glow;
      this.ctx.beginPath();
      this.ctx.ellipse(cx, feetY, w * 0.45, w * 0.225, 0, 0, Math.PI * 2);
      this.ctx.fill();
    }
    active.forEach((key, i) => {
      const color = effectColor(key);
      if (!color) return;
      const rx = w * 0.45 + i * 5;
      this.ctx.strokeStyle = color;
      this.ctx.globalAlpha = 0.9;
      this.ctx.beginPath();
      this.ctx.ellipse(cx, feetY, rx, rx / 2, 0, 0, Math.PI * 2);
      this.ctx.stroke();
    });
    this.ctx.restore();
  }

  // SOMET-607 (S5). A creature's active auras (names in e.auras, resolved
  // against the catalog auraDefs[name] carries) drawn on the ground plane,
  // same 2:1 ellipse convention as every other ground ring here -- and
  // BENEATH the actor, same ordering _drawEffectRings already uses, so the
  // creature stands on top of its own aura rather than being hidden by it.
  //
  // shape='particles' falls back to the same ring stroke as 'ring': a true
  // particle field is a later pass; the ring already tells the player
  // "something is emanating from here", which is the acceptance bar for S5.
  _drawAuraEffects(cx, feetY, auras) {
    if (!this.auraDefs || !Array.isArray(auras) || auras.length === 0) return;
    const now = this.nowMs || Date.now();
    this.ctx.save();
    for (const name of auras) {
      const def = this.auraDefs[name];
      if (!def) continue;
      // Drawn from its sheet in the ground pass (_drawSpriteAuraGround) instead.
      if (this._animOn("auras") && this._vfxSheet(def)) continue;
      const rx = blastScreenRadiusX(def.radius);
      if (!(rx > 0)) continue;
      const pulseMs = Number(def.pulse_ms) || 0;
      const pulse = pulseMs > 0 ? 1 + 0.08 * Math.sin((now * 2 * Math.PI) / pulseMs) : 1;
      const r = rx * pulse;
      this.ctx.strokeStyle = def.color || '#d4a017';
      this.ctx.fillStyle = def.color || '#d4a017';
      this.ctx.lineWidth = 2;
      this.ctx.beginPath();
      this.ctx.ellipse(cx, feetY, r, r / 2, 0, 0, Math.PI * 2);
      if (def.shape === 'disc') {
        this.ctx.globalAlpha = 0.25;
        this.ctx.fill();
        this.ctx.globalAlpha = 0.9;
        this.ctx.stroke();
      } else {
        this.ctx.globalAlpha = 0.85;
        this.ctx.stroke();
      }
    }
    this.ctx.restore();
  }

  // Effect sprites: every creature aura with a LOADED sheet, drawn as a flat ground disc
  // centred on the creature's feet, before the depth-sorted pass so every actor --
  // including the creature itself -- stands on it. Its width is the gameplay radius
  // (the same blastScreenRadiusX the vector ring uses), so the art never lies about
  // reach. Loops at sprite_fps (default 10) against the frame clock. Runs per frame
  // over every creature, so it allocates no arrays or closures.
  _drawSpriteAuraGround(creatures) {
    const defs = this.auraDefs;
    // SOMET-768: aura sheets off -> _drawAuraEffects draws the rings instead.
    if (!this._animOn("auras") || !defs || !creatures || !(creatures.length > 0)) return;
    const elapsed = Number(this.nowMs) || 0;
    const ctx = this.ctx;
    let saved = false;
    for (let i = 0; i < creatures.length; i++) {
      const e = creatures[i];
      const auras = e && e.auras;
      if (!Array.isArray(auras) || auras.length === 0) continue;
      for (let j = 0; j < auras.length; j++) {
        const def = defs[auras[j]];
        if (!def) continue;
        const sheet = this._vfxSheet(def);
        if (!sheet) continue;
        const w = 2 * blastScreenRadiusX(def.radius);
        if (!(w > 0)) continue;
        if (!saved) { ctx.save(); saved = true; }
        // The same feet point drawEntity uses (its footprint, else its drawn size; the
        // fallback allocates, but every streamed creature carries width/height).
        let fw = Number(e.width), fh = Number(e.height);
        if (!(fw > 0) || !(fh > 0)) {
          const d = RenderSystem.entityDrawSize(e);
          if (!(fw > 0)) fw = d.w;
          if (!(fh > 0)) fh = d.h;
        }
        const s = worldToScreen((Number(e.x) || 0) + fw / 2, (Number(e.y) || 0) + fh / 2);
        const fpsRaw = Number(def.sprite_fps);
        const fps = Number.isFinite(fpsRaw) && fpsRaw > 0 ? fpsRaw : 10;
        const frame = Math.floor((elapsed * fps) / 1000) % sheet.frames;
        // Box `aura` strips spin: turned back about the feet, inside the 2:1 ground squash.
        const angle = needsUnspin("aura") ? unspinAngle(frame, sheet.frames) : 0;
        this._blitSpriteUnspun(sheet, def, frame, s.x, s.y, w, w * sheet.aspect, 0.5, angle);
      }
    }
    if (saved) ctx.restore();
  }

  // A beam skill visual drawn from its Attack Effect row's strip: tail at the caster
  // (fromX, fromY), stretched to the target (toX, toY), rotated to the aim, at the same
  // screen points the code line used. The frame runs over the VISUAL's own lifetime.
  // False (nothing drawn) when the sheet or the geometry is unusable, so the caller falls
  // back to the code line.
  _drawSkillBeamSprite(v, elapsed, totalDur, alpha) {
    const def = this.vfxDefs ? this.vfxDefs[v.vfxName] : null;
    const sheet = def ? this._vfxSheet(def) : null;
    if (!sheet) return false;
    const a = worldToScreen(v.fromX, v.fromY);
    const b = worldToScreen(v.toX, v.toY);
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (!(len > 0)) return false;
    const thick = Math.max(12, Math.min(120, len * sheet.aspect));
    const ctx = this.ctx;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(a.x, a.y);
    ctx.rotate(Math.atan2(b.y - a.y, b.x - a.x));
    this._blitSprite(sheet, def, spriteFrameAtTime(def, elapsed, totalDur), 0, -thick / 2, len, thick);
    ctx.restore();
    return true;
  }

  // The "is this effect's sheet loaded" test skillVisualSuppressed takes, built once per
  // renderer so drawSkillVisuals does not allocate a closure every frame.
  _sheetLoadedFn() {
    if (!this._sheetLoaded) this._sheetLoaded = (def) => this._vfxSheet(def) !== null;
    return this._sheetLoaded;
  }

  // Colour pips above an affected actor, alongside the HP bar. The feet rings
  // can be occluded by a sprite standing in front; the pips sit above the head
  // where the HP bar already reads clearly, so an effect is never completely
  // hidden. (drawX, drawY) is the sprite rect's TOP-LEFT, the same origin
  // _drawHpBar takes.
  _drawEffectPips(drawX, drawY, effects) {
    const active = normalizeEffects(effects);
    if (active.length === 0) return;
    const size = 5, gap = 2;
    // Sits above the HP bar's row (drawY - 8, height 4) and below the level
    // tag's baseline (drawY - 18, ~drawY-26.5..drawY-18 for 12px bold
    // monospace), so all three rows -- level tag, pips, HP bar -- stack
    // without overlapping on an actor that is damaged, affected, AND leveled.
    const py = drawY - 16;
    this.ctx.save();
    active.forEach((key, i) => {
      const color = effectColor(key);
      if (!color) return;
      this.ctx.fillStyle = color;
      this.ctx.fillRect(drawX + i * (size + gap), py, size, size);
    });
    this.ctx.restore();
  }

  // Small red/yellow/green bar above a damaged actor (creature or player).
  // (drawX, drawY) is the actor's screen draw origin (top-left of its sprite
  // rect); the bar sits just above it, spanning the sprite's width.
  _drawHpBar(drawX, drawY, w, hp, maxHp) {
    const bx = drawX, by = drawY - 8, bw = w, bh = 4;
    const frac = Math.max(0, Math.min(1, hp / maxHp));
    this.ctx.fillStyle = "rgba(0,0,0,0.6)";
    this.ctx.fillRect(bx, by, bw, bh);
    this.ctx.fillStyle = frac > 0.5 ? "#4ade80" : frac > 0.25 ? "#facc15" : "#ef4444";
    this.ctx.fillRect(bx, by, bw * frac, bh);
  }

  // Draw a sprite so its feet sit on the tile center for its world (x,y).
  // `animKey` (SOMET-656): the actor's EntityAnimState key ('self', 'p:<id>').
  drawCreature(obj, imageKey, alpha = 1, tag = null, animKey = null) {
    const w = obj.width || 64;
    const h = obj.height || 64;
    // Anchor: project the actor's world box CENTER — the exact point movement
    // and collision resolve against (systems/movement.js resolveMove works on
    // that box) — and stand the sprite's feet on it. worldToScreen returns the
    // diamond's CENTRE, which is where a world point actually lands, so no
    // lift belongs here: it is the same convention drawGroundItem, drawWall
    // and the flat tile pass already use.
    //
    // SOMET-319: this used to add ISO_TILE_H/2. At ISO_TILE_W=128 /
    // MAP_TILE_SIZE=100 the iso scale is 0.64, so those 32px are exactly the
    // projection of a (+50,+50) world offset — half a tile toward the camera.
    // The sprite was drawn half a tile in FRONT of the actor, which put the
    // collision anchor at the sprite's waist: obstacles blocked mid-body and
    // dropped items landed at the player's belt. Do not reintroduce the lift.
    const s = worldToScreen(obj.x + w / 2, obj.y + h / 2);
    // A skin whose art reads too small is drawn larger (appearanceDrawScale),
    // grown upward from the same feet point. dw/dh are the DRAWN box; w/h stay the
    // actor's real footprint, which the rings below still use.
    const k = appearanceDrawScale(imageKey);
    const dw = w * k;
    const dh = h * k;
    const drawX = s.x - dw / 2;
    const drawY = s.y - dh;
    // Effect rings go down FIRST, so the actor stands on top of its own aura
    // rather than being obscured by it. `drawY + dh` is the feet line this same
    // method already computed — see _drawEffectRings on why not s.y.
    this._drawEffectRings(s.x, drawY + dh, w, obj.effects);
    this._drawAuraEffects(s.x, drawY + dh, obj.auras);
    const img = this.imageManager.get(imageKey);
    const resolved = RenderSystem.resolveSprite(
      obj, this.imageManager, obj.renderMode || 'static', this.nowMs,
      this._playbackAnim(), animKey, this.animations || ALL_ANIMATIONS_ON,
    );
    this.ctx.globalAlpha = alpha;
    if (resolved) {
      const r = fitSpriteRect(resolved.crop[2], resolved.crop[3], drawX, drawY, dw, dh, resolved.body);
      this._drawSpriteFrame(resolved, r);
    } else if (img) {
      // SOMET-569: fit, do not stretch. See fitSpriteRect.
      const r = fitSpriteRect(img.width, img.height, drawX, drawY, dw, dh);
      this.ctx.drawImage(img, r.dx, r.dy, r.dw, r.dh);
    } else {
      // Mid-body of the box the image path draws (drawY .. drawY + h), so the
      // placeholder occupies the same footprint as a real sprite would.
      const cx = s.x;
      const cy = s.y - h / 2;
      drawPlaceholder(this.ctx, cx, cy, w / 2, tag !== null ? "#f59e0b" : "#4a9eff", obj.facing);
    }
    this.ctx.globalAlpha = 1;
    // HP bar for damaged actors (players carry hp/maxHp; see _onWorldState).
    if (obj.maxHp && obj.hp != null && obj.hp < obj.maxHp) {
      this._drawHpBar(drawX, drawY, dw, obj.hp, obj.maxHp);
    }
    this._drawEffectPips(drawX, drawY, obj.effects);
    if (tag !== null) {
      this.ctx.fillStyle = "#fff";
      this.ctx.font = "12px sans-serif";
      this.ctx.fillText(`#${tag}`, drawX, drawY - 4);
    }
  }

  // Draw a resolved atlas frame into dest rect `r`. SOMET-659: a `flipX`
  // frame (an eastern screen direction drawn from the box's left-facing e row,
  // see sheetActions BOX_SIDE) is
  // mirrored about the rect's horizontal centre, so it covers exactly the same
  // screen rect -- the feet anchor does not move. The mirror COMPOSES with
  // the camera transform (translate/scale inside save/restore); setTransform
  // would replace it. Only this drawImage is mirrored: shadows, rings, bars
  // and labels are drawn by the callers outside it.
  //
  // SOMET-706: a frame drawn SMALLER than its source must sample the same source
  // pixels wherever it is. With smoothing off a downscale keeps only some of
  // them, and two things decided which, so a moving 96x128 figure changed most
  // of its pixels from frame to frame. A frame drawn 1:1 or larger loses no
  // source pixel and keeps its exact position and crop.
  // 1. It starts on a whole pixel, since a fractional position shifts every
  //    sample. The camera translation is always whole (Camera.apply), so whole
  //    here is whole on the canvas. ceil, not round: the camera FLOORS its
  //    offset and ceil(x) + floor(c - x) == c, so the player the camera follows
  //    holds still on screen as they walk.
  // 2. The source starts SOURCE_NUDGE in. At 96 -> 36 sample centres fall exactly
  //    on texel boundaries ((i + .5) * 8/3 hits 4, 12, ...), where float noise
  //    that varies with the screen position picks the texel: whole positions
  //    alone still changed 10-29% of the figure. The nudge moves the samples off
  //    the boundaries and is far too small to reach the next cell.
  _drawSpriteFrame(sprite, r) {
    const ctx = this.ctx;
    const [sx, sy, sw, sh] = sprite.crop;
    const downscaled = r.dw < sw || r.dh < sh;
    // SOMET-668: anchorDx is in source px, in the sheet's own orientation, so a
    // mirrored frame shifts the other way. Whole px when downscaled (SOMET-706).
    let shift = sprite.anchorDx ? sprite.anchorDx * (r.dw / sw) * (sprite.flipX ? -1 : 1) : 0;
    if (downscaled) shift = Math.round(shift);
    const dx = (downscaled ? Math.ceil(r.dx) : r.dx) + shift;
    const dy = downscaled ? Math.ceil(r.dy) : r.dy;
    const nudge = downscaled ? SOURCE_NUDGE : 0;
    if (!sprite.flipX) {
      ctx.drawImage(sprite.img, sx + nudge, sy + nudge, sw, sh, dx, dy, r.dw, r.dh);
      return;
    }
    const cx = dx + r.dw / 2;
    ctx.save();
    ctx.translate(cx, 0);
    ctx.scale(-1, 1);
    // dx - cx (== -r.dw/2), not a literal: a non-finite rect stays
    // non-finite, so Canvas drops the draw exactly as the unflipped path does
    // instead of drawing at the origin after ignoring translate(NaN).
    ctx.drawImage(sprite.img, sx + nudge, sy + nudge, sw, sh, dx - cx, dy, r.dw, r.dh);
    ctx.restore();
  }

  // Resolve the atlas image + source-crop rect for an entity in a sprite mode,
  // or null to fall through. Requires a loaded atlas and an attached manifest.
  // Animated mode cycles the facing's frames at timeMs; static shows one frame.
  //
  // SOMET-656: with `anim` (an EntityAnimState) and `animKey`, a GPU-box sheet
  // (manifest with `rows`) plays the actor's current action -- idle, walk,
  // attack, cast, damage -- in either sprite mode. Legacy atlases ignore both.
  // SOMET-659: the box result carries `flipX` (draw mirrored; see
  // _drawSpriteFrame); legacy results never set it.
  // SOMET-768: true unless the player switched that animation key off. A renderer
  // built without its constructor (tests) has no `animations` and reads as all on.
  _animOn(key) {
    const a = this.animations;
    return !a || a[key] !== false;
  }

  // SOMET-768: `animations` (core/animationPrefs.js) gates the sheet actions;
  // the static callers default to everything on.
  static resolveSprite(entity, imageManager, mode, timeMs = 0, anim = null, animKey = null, animations = ALL_ANIMATIONS_ON) {
    if (mode === "rect" || !entity.sprite || !imageManager) return null;
    const atlas = imageManager.get(entity.sprite.atlas_key);
    const manifest = entity.sprite.manifest;
    if (!atlas || !manifest) return null;
    if (anim && animKey && isBoxManifest(manifest) && !stateFrameKey(manifest, entity.stateKey)) {
      const key = RenderSystem._actionKey(entity, manifest, timeMs, anim, animKey, animations);
      const rect = frameRect(manifest, key || staticFrameKey(entity.sprite, manifest));
      if (!rect) return null;
      // frameKeyFor wrote the flip onto the anim record; a null key means
      // the static frame, which is never mirrored.
      const st = key ? anim.stateFor(animKey) : null;
      const out = { img: atlas, crop: rect, flipX: Boolean(st && st.flipX) };
      // SOMET-668: pull a walk frame's body onto its row's mean (source px).
      const anchorDx = key ? walkAnchorFor(walkAnchorTable(atlas, manifest), key) : 0;
      if (anchorDx) out.anchorDx = anchorDx;
      if (manifest.body) out.body = manifest.body;
      return out;
    }
    // Animated -> cycle the facing's frames; entity atlases generated through
    // the object/tile pipeline are FLAT (keys "0","1",… with no direction), so
    // fall back to the flat cycle before giving up on a single static frame.
    // Static -> a single representative frame.
    // A world point's stateKey (e.g. "opened", "unlit") wins in BOTH modes
    // when the manifest has that frame -- SOMET-583's seam for state art that
    // doesn't exist yet. Absent, this is byte-for-byte the old fallback chain.
    const stateFrame = stateFrameKey(manifest, entity.stateKey);
    const key = stateFrame || (mode === "animated"
      ? (animatedFrameKey(manifest, facingToDir(entity.facing), timeMs)
         || tileFrameKey(manifest, timeMs)
         || staticFrameKey(entity.sprite, manifest))
      : staticFrameKey(entity.sprite, manifest));
    const rect = frameRect(manifest, key);
    if (!rect) return null;
    return manifest.body ? { img: atlas, crop: rect, body: manifest.body } : { img: atlas, crop: rect };
  }

  // The box-sheet frame key for an actor's current action, or null.
  static _actionKey(entity, manifest, now, anim, animKey, animations = ALL_ANIMATIONS_ON) {
    anim.observePosition(animKey, entity.x, entity.y, now, entity.tx, entity.ty);
    const st = anim.stateFor(animKey);
    if (!st) return null; // non-finite position: never tracked
    const t = actionTimings(manifest, DEFAULT_FPS);
    st.attackDurMs = t.attackDurMs;
    st.castDurMs = t.castDurMs;
    st.damageMs = t.damageMs;
    const action = pickAction(st, now);
    const dir = boxDir(entity.facing);
    if (animations[action] !== false) {
      return frameKeyFor(manifest, dir, action, st.actionStartedAt, now, DEFAULT_FPS, st);
    }
    // SOMET-768: the action is switched off. Play idle in its place; with idle
    // off too, hold idle's first frame -- still facing the way the actor moves,
    // which the static frame (always the front view) would not.
    if (animations.idle !== false) {
      return frameKeyFor(manifest, dir, "idle", st.actionStartedAt, now, DEFAULT_FPS, st);
    }
    return frameKeyFor(manifest, dir, "idle", 0, 0, DEFAULT_FPS, st);
  }

  _drawWorldBoss(e, drawX, drawY, w, h, s) {
    const ctx = this.ctx;
    const now = this.nowMs || Date.now();
    const { baseColor, glowColor, darkColor, eyeColor } = RenderSystem.bossPalette(e.element);

    ctx.save();

    // 1. Pulsing ground elemental aura ellipse
    const pulse = 1 + 0.12 * Math.sin(now * 0.004);
    const auraR = (w * 0.75) * pulse;
    ctx.strokeStyle = baseColor;
    ctx.lineWidth = 3.5;
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = 24;
    ctx.beginPath();
    ctx.ellipse(s.x, s.y, auraR, auraR / 2, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 2. Colossal Titan Body (Armored Torso & Shoulders)
    const cx = s.x;
    const cy = s.y - h * 0.55;
    const bw = w * 0.85;
    const bh = h * 0.85;

    // Body Gradient
    const bodyGrad = ctx.createLinearGradient(cx, cy - bh * 0.5, cx, cy + bh * 0.5);
    bodyGrad.addColorStop(0, darkColor);
    bodyGrad.addColorStop(0.5, baseColor);
    bodyGrad.addColorStop(1, darkColor);

    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.roundRect(cx - bw * 0.5, cy - bh * 0.5, bw, bh, 18);
    ctx.fill();
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // 3. Spiked Shoulders / Pauldrons
    ctx.fillStyle = baseColor;
    ctx.beginPath();
    ctx.moveTo(cx - bw * 0.55, cy - bh * 0.15);
    ctx.lineTo(cx - bw * 0.75, cy - bh * 0.45);
    ctx.lineTo(cx - bw * 0.35, cy - bh * 0.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx + bw * 0.55, cy - bh * 0.15);
    ctx.lineTo(cx + bw * 0.75, cy - bh * 0.45);
    ctx.lineTo(cx + bw * 0.35, cy - bh * 0.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 4. Glowing Elemental Core Crystal
    const corePulse = 1 + 0.25 * Math.sin(now * 0.006);
    const coreR = 14 * corePulse;
    const coreGrad = ctx.createRadialGradient(cx, cy, 2, cx, cy, coreR);
    coreGrad.addColorStop(0, '#ffffff');
    coreGrad.addColorStop(0.4, glowColor);
    coreGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = coreGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, coreR, 0, Math.PI * 2);
    ctx.fill();

    // 5. Crown / Horns
    const headY = cy - bh * 0.55;
    ctx.fillStyle = darkColor;
    ctx.strokeStyle = glowColor;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx - 16, headY);
    ctx.lineTo(cx - 30, headY - 24);
    ctx.lineTo(cx - 8, headY - 8);
    ctx.lineTo(cx + 8, headY - 8);
    ctx.lineTo(cx + 30, headY - 24);
    ctx.lineTo(cx + 16, headY);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // 6. Glowing Menacing Eyes
    ctx.fillStyle = eyeColor;
    ctx.shadowColor = glowColor;
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(cx - 11, headY + 6, 4, 0, Math.PI * 2);
    ctx.arc(cx + 11, headY + 6, 4, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  // SOMET-603: nameplate + always-on HP bar, drawn for EVERY boss whether its
  // body came from approved art or from the procedural fallback.
  _drawBossPlate(e, drawX, drawY, w, s) {
    const ctx = this.ctx;
    const { baseColor } = RenderSystem.bossPalette(e.element);
    // SOMET-625 (S12): a miniboss gets its own tag -- it is drawn through the
    // same procedural-body/nameplate/HP-bar path every bossTier uses (that
    // part already made it visually distinct from its own base creature),
    // but a generic "[BOSS]" made it indistinguishable from a dungeon boss.
    const tag = t(e.bossTier === "world" ? "[WORLD BOSS]" : e.bossTier === "miniboss" ? "[MINIBOSS]" : "[BOSS]");
    ctx.save();
    ctx.font = "bold 14px sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.shadowColor = baseColor;
    ctx.shadowBlur = 10;
    ctx.fillText(`☠️ ${tag} ${t(e.name || e.type || "Boss")}`, s.x, drawY - 24);
    ctx.restore();
    const maxHp = e.maxHp || 1;
    this._drawHpBar(drawX, drawY - 6, w, e.hp != null ? e.hp : maxHp, maxHp);
  }

  // The sprite-or-image half of drawEntity, shared by bosses and everything
  // else. Returns the actual fit-scaled on-screen height when it drew (SOMET-588:
  // the box passed in is an upper bound, not what a width-constrained sprite
  // actually fills -- see fitSpriteRect), or `false` when the caller must supply
  // its own fallback (a rectangle, or a boss's procedural body).
  _drawEntityArt(e, drawX, drawY, w, h, animKey = null) {
    const mode = RenderSystem.resolveRenderMode(e, this.renderModeOverride);
    const sprite = RenderSystem.resolveSprite(e, this.imageManager, mode, this.nowMs, this._playbackAnim(), animKey, this.animations || ALL_ANIMATIONS_ON);
    if (sprite) {
      // SOMET-569: the FRAME's dimensions decide the fit, not the atlas's.
      const r = fitSpriteRect(sprite.crop[2], sprite.crop[3], drawX, drawY, w, h, sprite.body);
      this._drawSpriteFrame(sprite, r);
      return usableBody(sprite.body, sprite.crop[3]) ? h : r.dh;
    }
    const img = mode !== "rect" && e.image && this.imageManager
      ? this.imageManager.get(e.image)
      : null;
    if (!img) return false;
    // SOMET-569: fit, do not stretch.
    const r = fitSpriteRect(img.width, img.height, drawX, drawY, w, h);
    // SOMET-768: prop motion off -> the plain draw below, whatever the prop's idle_fx.
    const idleFx = this._animOn("props") ? e.idle_fx : null;
    if (idleFx === "sway") {
      // Props v2: a horizontal shear about the image's bottom-centre, phased
      // per world position. ctx.transform MULTIPLIES into the camera
      // transform already on the context; setTransform would replace it.
      const bx = r.dx + r.dw / 2;
      const by = r.dy + r.dh;
      const k = swayShear(this.nowMs, swayPhaseSeed(e.x, e.y));
      this.ctx.save();
      this.ctx.translate(bx, by);
      this.ctx.transform(1, 0, k, 1, 0, 0);
      this.ctx.translate(-bx, -by);
      this.ctx.drawImage(img, r.dx, r.dy, r.dw, r.dh);
      this.ctx.restore();
      return r.dh;
    }
    if (idleFx === "drift") {
      // SOMET-677: the same single draw, shifted in slow motion and smoothed for
      // this draw alone (see drift.js). 'medium' uses mipmaps: 'low' still
      // aliases at the 10x+ downscale props get.
      const seed = swayPhaseSeed(e.x, e.y);
      const { ctx } = this;
      const smooth = ctx.imageSmoothingEnabled;
      const quality = ctx.imageSmoothingQuality;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "medium";
      ctx.drawImage(img, r.dx + driftX(this.nowMs, seed), r.dy + driftY(this.nowMs, seed), r.dw, r.dh);
      ctx.imageSmoothingEnabled = smooth;
      ctx.imageSmoothingQuality = quality;
      return r.dh;
    }
    this.ctx.drawImage(img, r.dx, r.dy, r.dw, r.dh);
    if (idleFx === "shine") this._drawShine(img, r, e);
    return r.dh;
  }

  // Props v2 'shine': a soft diagonal glint band sweeping across the sprite's
  // opaque pixels. Draws NOTHING outside the sweep window (most frames). In
  // it: on a reused scratch canvas, the cached sprite mask, then the band
  // filled with 'source-in' (so it exists only over opaque pixels), then that
  // scratch added onto the scene with 'lighter' at SHINE_ALPHA. Drawn in the
  // same world-space rect as the image, so it composes with the camera
  // transform already on the context (no setTransform); save/restore (in a
  // finally) puts globalCompositeOperation and globalAlpha back. Mask and
  // scratch draw with smoothing off, like the sprite itself (constructor), so
  // the glint stays inside the on-screen silhouette; the glint pass inherits
  // the main ctx's smoothing, the same the sprite drew with.
  _drawShine(img, r, e) {
    const band = shineBand(this.nowMs, swayPhaseSeed(e.x, e.y));
    if (!band) return;
    const w = Math.max(1, Math.ceil(r.dw));
    const h = Math.max(1, Math.ceil(r.dh));
    if (!Number.isFinite(w + h) || w > 2048 || h > 2048) return;
    const mask = this._shineMask(img, w, h);
    const scratch = this._shineScratchFor(w, h);
    const sctx = scratch.getContext("2d");
    sctx.globalCompositeOperation = "source-over";
    sctx.imageSmoothingEnabled = false;
    sctx.clearRect(0, 0, scratch.width, scratch.height);
    sctx.drawImage(mask, 0, 0);
    // The band runs along x+y (a 45-degree diagonal): shineGeometry.
    const { m, half } = shineGeometry(band.t, w, h);
    const grad = sctx.createLinearGradient(m - half, m - half, m + half, m + half);
    grad.addColorStop(0, "rgba(255,255,255,0)");
    grad.addColorStop(0.5, "rgba(255,255,240,0.95)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    sctx.globalCompositeOperation = "source-in";
    sctx.fillStyle = grad;
    sctx.fillRect(0, 0, w, h);
    sctx.globalCompositeOperation = "source-over";

    const ctx = this.ctx;
    ctx.save();
    try {
      ctx.globalCompositeOperation = "lighter";
      ctx.globalAlpha = ctx.globalAlpha * SHINE_ALPHA;
      ctx.drawImage(scratch, 0, 0, w, h, r.dx, r.dy, r.dw, r.dh);
    } finally {
      ctx.restore();
    }
  }

  // The sprite drawn once at w x h: what the band is masked against.
  _shineMask(img, w, h) {
    let bySize = this._shineMasks.get(img);
    if (!bySize) { bySize = new Map(); this._shineMasks.set(img, bySize); }
    const key = `${w}x${h}`;
    let mask = bySize.get(key);
    if (!mask) {
      mask = this.createCanvas(w, h);
      const mctx = mask.getContext("2d");
      mctx.imageSmoothingEnabled = false;
      mctx.drawImage(img, 0, 0, w, h);
      bySize.set(key, mask);
    }
    return mask;
  }

  // One compositing scratch per 64-px size bucket, reused by every shining prop.
  _shineScratchFor(w, h) {
    const bw = Math.ceil(w / 64) * 64;
    const bh = Math.ceil(h / 64) * 64;
    const key = `${bw}x${bh}`;
    let scratch = this._shineScratch.get(key);
    if (!scratch) {
      scratch = this.createCanvas(bw, bh);
      this._shineScratch.set(key, scratch);
    }
    return scratch;
  }

  // The drawn box of a creature/decoration: display size first (approved art),
  // then the server box, then a default. A boss is sized against the player,
  // by tier; its feet stay centred on the hitbox.
  static entityDrawSize(e) {
    const isBoss = Boolean(e.bossTier);
    const fallback = isBoss ? 96 : 40;
    const dim = (...vals) => {
      for (const v of vals) if (Number.isFinite(v) && v > 0) return v;
      return fallback;
    };
    return {
      w: isBoss ? bossDrawSize(e.bossTier, e.displayWidth) : dim(e.displayWidth, e.width),
      h: isBoss ? bossDrawSize(e.bossTier, e.displayHeight) : dim(e.displayHeight, e.height),
    };
  }

  // A corpse (systems/corpses.js): its `death` row frame at this frame's time,
  // in the same box, anchor and mirroring as the living creature, faded by
  // the corpse's alpha. No rings, bars or labels: it is not an actor any more.
  drawCorpse(c) {
    const st = corpseAt(c, this.nowMs);
    if (!st || RenderSystem.resolveRenderMode(c, this.renderModeOverride) === "rect") return;
    const atlas = this.imageManager && this.imageManager.get(c.sprite.atlas_key);
    const crop = atlas ? frameRect(c.sprite.manifest, `death/${c.dir}/${st.frame}`) : null;
    if (!crop) return;
    const { w, h } = RenderSystem.entityDrawSize(c);
    const s = worldToScreen(c.x + (c.width || w) / 2, c.y + (c.height || h) / 2);
    const r = fitSpriteRect(crop[2], crop[3], s.x - w / 2, s.y - h, w, h, c.sprite.manifest.body);
    const prev = this.ctx.globalAlpha;
    this.ctx.globalAlpha = prev * st.alpha;
    this._drawSpriteFrame({ img: atlas, crop, flipX: c.flipX }, r);
    this.ctx.globalAlpha = prev;
  }

  drawEntity(e, animKey = null) {
    // SOMET-603: `bossTier` is the ONE boss flag; no name matching.
    if (isTrainingDummy(e)) {
      const dw = Number(e.width) > 0 ? e.width : 64;
      const dh = Number(e.height) > 0 ? e.height : 64;
      const ds = worldToScreen(e.x + dw / 2, e.y + dh / 2);
      drawTrainingDummy(this.ctx, ds.x - dw / 2, ds.y - dh, dw, dh);
      return dh;
    }
    const isBoss = Boolean(e.bossTier);
    const { w, h } = RenderSystem.entityDrawSize(e);
    const s = worldToScreen(e.x + (e.width || w) / 2, e.y + (e.height || h) / 2);
    const drawX = s.x - w / 2;
    const drawY = s.y - h;

    // Status rings (creatures render through this path in renderChunked).
    this._drawEffectRings(s.x, drawY + h, w, e.effects);
    if (e.inv) {
      // A boss mid phase-change is invulnerable: a pulsing bright ring so the
      // player knows hitting it now is pointless, not that their damage broke.
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 120);
      this.ctx.save();
      this.ctx.strokeStyle = "#fde68a";
      this.ctx.lineWidth = 3;
      this.ctx.globalAlpha = 0.5 + 0.4 * pulse;
      this.ctx.beginPath();
      this.ctx.ellipse(s.x, drawY + h, w * (0.6 + 0.1 * pulse), w * 0.3, 0, 0, Math.PI * 2);
      this.ctx.stroke();
      this.ctx.restore();
    }
    this._drawAuraEffects(s.x, drawY + h, e.auras);

    if (isBoss) {
      const artH = this._drawEntityArt(e, drawX, drawY, w, h, animKey);
      if (!artH) this._drawWorldBoss(e, drawX, drawY, w, h, s);
      this._drawBossPlate(e, drawX, drawY, w, s);
      this._drawEffectPips(drawX, drawY, e.effects);
      return artH || h;
    }

    // SOMET-588: the caller (drawPointBody, for a caption's lift) needs the
    // REAL drawn height, not this box -- a width-constrained sprite fits
    // shorter than `h` and leaves empty space above it inside the box.
    const artH = this._drawEntityArt(e, drawX, drawY, w, h, animKey);
    if (!artH) {
      // Degrade to a rectangle so a missing asset never leaves a hole.
      this.ctx.fillStyle = e.color || "#c0392b";
      this.ctx.fillRect(drawX, drawY, w, h);
    }

    // HP bar for damaged actors. Map decorations never carry hp/maxHp, so
    // this only fires for creatures (which are rendered through this path
    // in renderChunked — see buildDrawables' "entity" kind).
    if (e.maxHp && e.hp != null && e.hp < e.maxHp) {
      this._drawHpBar(drawX, drawY, w, e.hp, e.maxHp);
    }
    // Level tag, above the sprite. Drawn for creatures only (decorations have
    // no level) and only above 1, so a starter world stays visually quiet.
    // Stroke-then-fill because the label sits over arbitrary terrain colours
    // and plain white text vanishes on snow.
    if (e.level > 1) {
      const lx = drawX + w / 2;
      const ly = drawY - 18;
      const lvlText = t("L{n}", { n: e.level });
      const entry = this._labelCache.get(lvlText, LEVEL_TAG_STYLE);
      if (!drawCachedLabel(this.ctx, entry, lx, ly)) {
        // The cache returns null for a label with no drawable extent, which
        // is also what a stub context that cannot measure produces. Draw it
        // directly in that case, so a test double or an exotic context still
        // gets the tag rather than silently losing it.
        this.ctx.save();
        this.ctx.font = LEVEL_TAG_STYLE.font;
        this.ctx.textAlign = "center";
        this.ctx.lineWidth = LEVEL_TAG_STYLE.lineWidth;
        this.ctx.strokeStyle = LEVEL_TAG_STYLE.strokeStyle;
        this.ctx.fillStyle = LEVEL_TAG_STYLE.fillStyle;
        this.ctx.strokeText(lvlText, lx, ly);
        this.ctx.fillText(lvlText, lx, ly);
        this.ctx.restore();
      }
    }
    this._drawEffectPips(drawX, drawY, e.effects);
    return artH || h;
  }

  _drawPoEOrb(cx, cy, radius, current, max, label, colorType) {
    const ctx = this.ctx;
    const curVal = current != null ? Number(current) : 0;
    const maxVal = max != null && Number(max) > 0 ? Number(max) : 100;
    const pct = Math.max(0, Math.min(1, curVal / maxVal));
    const rInner = radius - 4;

    ctx.save();

    // 1. Dark translucent backdrop for empty glass container (becomes transparent when empty)
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(10, 12, 22, 0.6)";
    ctx.fill();

    // 2. Liquid fill (bottom to top, clipped to inner circle)
    if (pct > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
      ctx.clip();

      const liquidHeight = 2 * rInner * pct;
      const liquidTopY = (cy + rInner) - liquidHeight;

      const grad = ctx.createLinearGradient(cx, liquidTopY, cx, cy + rInner);
      if (colorType === "life") {
        grad.addColorStop(0, "#ff3355");
        grad.addColorStop(0.2, "#e11d48");
        grad.addColorStop(0.6, "#991b1b");
        grad.addColorStop(1, "#450a0a");
      } else if (colorType === "stamina") {
        grad.addColorStop(0, "#4ade80");
        grad.addColorStop(0.2, "#22c55e");
        grad.addColorStop(0.6, "#15803d");
        grad.addColorStop(1, "#052e16");
      } else {
        grad.addColorStop(0, "#38bdf8");
        grad.addColorStop(0.2, "#2563eb");
        grad.addColorStop(0.6, "#1d4ed8");
        grad.addColorStop(1, "#0f172a");
      }

      ctx.fillStyle = grad;
      ctx.fillRect(cx - rInner - 2, liquidTopY, 2 * rInner + 4, liquidHeight + 4);

      // Glowing liquid surface edge (meniscus)
      if (pct > 0.02 && pct < 0.98) {
        const halfWidth = Math.sqrt(Math.max(0, rInner * rInner - Math.pow(liquidTopY - cy, 2)));
        ctx.beginPath();
        ctx.ellipse(cx, liquidTopY, halfWidth, 3, 0, 0, Math.PI * 2);
        ctx.fillStyle = colorType === "life"
          ? "rgba(255, 200, 210, 0.85)"
          : (colorType === "stamina" ? "rgba(210, 255, 220, 0.85)" : "rgba(200, 240, 255, 0.85)");
        ctx.fill();
      }

      // Inner orb depth vignette
      const vignette = ctx.createRadialGradient(cx, cy, rInner * 0.4, cx, cy, rInner);
      vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
      vignette.addColorStop(0.8, "rgba(0, 0, 0, 0.15)");
      vignette.addColorStop(1, "rgba(0, 0, 0, 0.6)");
      ctx.fillStyle = vignette;
      ctx.fillRect(cx - rInner, cy - rInner, 2 * rInner, 2 * rInner);

      ctx.restore();
    }

    // 3. Glass specular reflection highlight (top-left 3D dome)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.clip();

    const specGrad = ctx.createLinearGradient(cx, cy - rInner, cx, cy);
    specGrad.addColorStop(0, "rgba(255, 255, 255, 0.45)");
    specGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.08)");
    specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

    ctx.beginPath();
    ctx.ellipse(cx, cy - rInner * 0.45, rInner * 0.6, rInner * 0.3, 0, 0, Math.PI * 2);
    ctx.fillStyle = specGrad;
    ctx.fill();
    ctx.restore();

    // 4. Outer metallic bezel ring
    const bezelGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    bezelGrad.addColorStop(0, "#94a3b8");
    bezelGrad.addColorStop(0.3, "#475569");
    bezelGrad.addColorStop(0.7, "#1e293b");
    bezelGrad.addColorStop(1, "#0f172a");

    ctx.beginPath();
    ctx.arc(cx, cy, radius - 2, 0, Math.PI * 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = bezelGrad;
    ctx.stroke();

    // Outer edge rim
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
    ctx.stroke();

    // Inner rim
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.6)";
    ctx.stroke();

    // 5. Centered Label & Value readout
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Small category label
    ctx.font = "bold 11px sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
    ctx.fillStyle = colorType === "life" ? "#fca5a5" : (colorType === "stamina" ? "#86efac" : "#93c5fd");
    ctx.strokeText(label, cx, cy - 9);
    ctx.fillText(label, cx, cy - 9);

    // Number value "100/100"
    const displayCur = current != null ? Math.round(current) : "-";
    const displayMax = max != null ? Math.round(max) : "-";
    const valString = `${displayCur}/${displayMax}`;

    ctx.font = "bold 12px monospace";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
    ctx.fillStyle = "#ffffff";
    ctx.strokeText(valString, cx, cy + 9);
    ctx.fillText(valString, cx, cy + 9);

    ctx.restore();
  }

  // Shown while the player is sprinting (hold Shift): a small pulsing chevron badge on
  // the stamina side of the orb, so the stamina drain is never a mystery.
  _drawSprintBadge(cx, cy, radius) {
    const ctx = this.ctx;
    const pulse = 0.55 + 0.45 * Math.sin(performance.now() / 110);
    const x = cx + radius * 0.55;
    const y = cy - radius - 12;
    ctx.save();
    ctx.globalAlpha = 0.7 + 0.3 * pulse;
    ctx.fillStyle = "rgba(8, 20, 12, 0.85)";
    ctx.strokeStyle = "#86efac";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x, y, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.font = "bold 13px monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#bbf7d0";
    ctx.fillText("\u00bb", x, y + 1);
    ctx.restore();
  }

  _drawPoEDualOrb(cx, cy, radius, manaCurrent, manaMax, staminaCurrent, staminaMax) {
    const ctx = this.ctx;
    const curMana = manaCurrent != null ? Number(manaCurrent) : 0;
    const maxManaVal = manaMax != null && Number(manaMax) > 0 ? Number(manaMax) : 100;
    const manaPct = Math.max(0, Math.min(1, curMana / maxManaVal));

    const curStam = staminaCurrent != null ? Number(staminaCurrent) : 100;
    const maxStamVal = staminaMax != null && Number(staminaMax) > 0 ? Number(staminaMax) : 100;
    const stamPct = Math.max(0, Math.min(1, curStam / maxStamVal));

    const rInner = radius - 4;

    ctx.save();

    // 1. Dark translucent backdrop for empty glass container
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(10, 12, 22, 0.6)";
    ctx.fill();

    // 2. Liquid fills
    // Left half: Mana (Blue liquid, bottom to top)
    if (manaPct > 0) {
      ctx.save();
      // Clip to left semicircle
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, Math.PI * 0.5, Math.PI * 1.5, false);
      ctx.closePath();
      ctx.clip();

      const liquidHeight = 2 * rInner * manaPct;
      const liquidTopY = (cy + rInner) - liquidHeight;

      const grad = ctx.createLinearGradient(cx, liquidTopY, cx, cy + rInner);
      grad.addColorStop(0, "#38bdf8");
      grad.addColorStop(0.2, "#2563eb");
      grad.addColorStop(0.6, "#1d4ed8");
      grad.addColorStop(1, "#0f172a");

      ctx.fillStyle = grad;
      ctx.fillRect(cx - rInner - 2, liquidTopY, rInner + 3, liquidHeight + 4);

      // Glowing liquid surface edge (meniscus)
      if (manaPct > 0.02 && manaPct < 0.98) {
        const halfWidth = Math.sqrt(Math.max(0, rInner * rInner - Math.pow(liquidTopY - cy, 2)));
        ctx.beginPath();
        ctx.ellipse(cx, liquidTopY, halfWidth, 3, 0, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(200, 240, 255, 0.85)";
        ctx.fill();
      }

      ctx.restore();
    }

    // Right half: Stamina (Green liquid, bottom to top)
    if (stamPct > 0) {
      ctx.save();
      // Clip to right semicircle
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, -Math.PI * 0.5, Math.PI * 0.5, false);
      ctx.closePath();
      ctx.clip();

      const liquidHeight = 2 * rInner * stamPct;
      const liquidTopY = (cy + rInner) - liquidHeight;

      const grad = ctx.createLinearGradient(cx, liquidTopY, cx, cy + rInner);
      grad.addColorStop(0, "#4ade80");
      grad.addColorStop(0.2, "#22c55e");
      grad.addColorStop(0.6, "#15803d");
      grad.addColorStop(1, "#052e16");

      ctx.fillStyle = grad;
      ctx.fillRect(cx - 1, liquidTopY, rInner + 3, liquidHeight + 4);

      // Glowing liquid surface edge (meniscus)
      if (stamPct > 0.02 && stamPct < 0.98) {
        const halfWidth = Math.sqrt(Math.max(0, rInner * rInner - Math.pow(liquidTopY - cy, 2)));
        ctx.beginPath();
        ctx.ellipse(cx, liquidTopY, halfWidth, 3, 0, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(210, 255, 220, 0.85)";
        ctx.fill();
      }

      ctx.restore();
    }

    // 3. Inner orb depth vignette and subtle vertical divider
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.clip();

    const vignette = ctx.createRadialGradient(cx, cy, rInner * 0.4, cx, cy, rInner);
    vignette.addColorStop(0, "rgba(0, 0, 0, 0)");
    vignette.addColorStop(0.8, "rgba(0, 0, 0, 0.15)");
    vignette.addColorStop(1, "rgba(0, 0, 0, 0.6)");
    ctx.fillStyle = vignette;
    ctx.fillRect(cx - rInner, cy - rInner, 2 * rInner, 2 * rInner);

    // Subtle glass center seam / divider
    const dividerGrad = ctx.createLinearGradient(cx, cy - rInner, cx, cy + rInner);
    dividerGrad.addColorStop(0, "rgba(255, 255, 255, 0.4)");
    dividerGrad.addColorStop(0.5, "rgba(15, 23, 42, 0.9)");
    dividerGrad.addColorStop(1, "rgba(255, 255, 255, 0.4)");
    ctx.strokeStyle = dividerGrad;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx, cy - rInner);
    ctx.lineTo(cx, cy + rInner);
    ctx.stroke();

    ctx.restore();

    // 4. Glass specular reflection highlight (top-left 3D dome)
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.clip();

    const specGrad = ctx.createLinearGradient(cx, cy - rInner, cx, cy);
    specGrad.addColorStop(0, "rgba(255, 255, 255, 0.45)");
    specGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.08)");
    specGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

    ctx.beginPath();
    ctx.ellipse(cx, cy - rInner * 0.45, rInner * 0.6, rInner * 0.3, 0, 0, Math.PI * 2);
    ctx.fillStyle = specGrad;
    ctx.fill();
    ctx.restore();

    // 5. Outer metallic bezel ring
    const bezelGrad = ctx.createLinearGradient(cx - radius, cy - radius, cx + radius, cy + radius);
    bezelGrad.addColorStop(0, "#94a3b8");
    bezelGrad.addColorStop(0.3, "#475569");
    bezelGrad.addColorStop(0.7, "#1e293b");
    bezelGrad.addColorStop(1, "#0f172a");

    ctx.beginPath();
    ctx.arc(cx, cy, radius - 2, 0, Math.PI * 2);
    ctx.lineWidth = 4;
    ctx.strokeStyle = bezelGrad;
    ctx.stroke();

    // Outer edge rim
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.85)";
    ctx.stroke();

    // Inner rim
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.6)";
    ctx.stroke();

    // 6. Labels & Numerical readouts
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    // Small category labels
    ctx.font = "bold 11px sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";

    // Left Label: MP
    ctx.fillStyle = "#93c5fd";
    ctx.strokeText(t("MP"), cx - 18, cy - 9);
    ctx.fillText(t("MP"), cx - 18, cy - 9);

    // Right Label: SP
    ctx.fillStyle = "#86efac";
    ctx.strokeText(t("SP"), cx + 18, cy - 9);
    ctx.fillText(t("SP"), cx + 18, cy - 9);

    // Number values
    const displayMana = manaCurrent != null ? Math.round(manaCurrent) : "-";
    const displayStam = staminaCurrent != null ? Math.round(staminaCurrent) : "-";

    ctx.font = "bold 11px monospace";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
    ctx.fillStyle = "#ffffff";

    ctx.strokeText(`${displayMana}`, cx - 18, cy + 9);
    ctx.fillText(`${displayMana}`, cx - 18, cy + 9);

    ctx.strokeText(`${displayStam}`, cx + 18, cy + 9);
    ctx.fillText(`${displayStam}`, cx + 18, cy + 9);

    ctx.restore();
  }

  _drawXpBar(progression) {
    const ctx = this.ctx;
    const level = (progression && progression.level) ? Number(progression.level) : 1;
    const experience = (progression && progression.experience != null) ? Number(progression.experience) : 0;

    const floor = (progression && typeof progression.xpFloor === "number")
      ? progression.xpFloor
      : getXpFloor(level);
    const toNext = (progression && typeof progression.xpToNext === "number")
      ? progression.xpToNext
      : getXpToNext(level);

    const isMax = !Number.isFinite(toNext) || level >= MAX_LEVEL;
    const into = Math.max(0, experience - floor);
    const pct = isMax ? 1 : (toNext > 0 ? Math.min(1, Math.max(0, into / toNext)) : 0);

    const orbRadius = 48;
    const barStartX = orbRadius * 2 + 36;
    const barEndX = GAME_WIDTH - (orbRadius * 2 + 36);
    const barW = barEndX - barStartX;
    const barH = 10;
    const barY = GAME_HEIGHT - 22;

    ctx.save();

    // 1. Dark background track
    ctx.fillStyle = "rgba(14, 10, 26, 0.9)";
    ctx.fillRect(barStartX, barY, barW, barH);
    ctx.strokeStyle = "#4c1d95";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(barStartX, barY, barW, barH);

    // 2. XP progress fill (Rich vibrant purple / violet gradient filling left to right)
    const fillW = Math.max(0, Math.min(barW - 2, (barW - 2) * pct));
    if (fillW > 0) {
      const grad = ctx.createLinearGradient(barStartX, barY, barStartX, barY + barH);
      grad.addColorStop(0, "#d8b4fe");  // Light lavender glow
      grad.addColorStop(0.3, "#c084fc");
      grad.addColorStop(0.7, "#9333ea"); // Vibrant purple
      grad.addColorStop(1, "#581c87");  // Deep purple shadow

      ctx.fillStyle = grad;
      ctx.fillRect(barStartX + 1, barY + 1, fillW, barH - 2);

      // Top specular glow line on the fill
      ctx.fillStyle = "rgba(255, 255, 255, 0.5)";
      ctx.fillRect(barStartX + 1, barY + 1, fillW, 2);

      // Leading edge highlight
      if (!isMax && fillW < barW - 4) {
        ctx.fillStyle = "rgba(232, 121, 249, 0.8)";
        ctx.fillRect(barStartX + fillW - 1, barY + 1, 2, barH - 2);
      }
    }

    // 3. Central Level Emblem Circle
    const centerX = barStartX + barW / 2;
    const centerY = barY + barH / 2;
    const levelR = 15;

    // Dark backdrop for the circle
    ctx.beginPath();
    ctx.arc(centerX, centerY, levelR, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(18, 12, 34, 0.96)";
    ctx.fill();

    // Arcane / Purple-metallic bezel
    const lvlBezel = ctx.createLinearGradient(centerX - levelR, centerY - levelR, centerX + levelR, centerY + levelR);
    lvlBezel.addColorStop(0, "#e9d5ff");
    lvlBezel.addColorStop(0.5, "#6b21a8");
    lvlBezel.addColorStop(1, "#c084fc");

    ctx.lineWidth = 2.5;
    ctx.strokeStyle = lvlBezel;
    ctx.stroke();

    // Subtle inner ring
    ctx.beginPath();
    ctx.arc(centerX, centerY, levelR - 2.5, 0, Math.PI * 2);
    ctx.lineWidth = 1;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
    ctx.stroke();

    // Level number inside circle
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "bold 12px sans-serif";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
    ctx.fillStyle = "#ffffff";
    ctx.strokeText(`${level}`, centerX, centerY);
    ctx.fillText(`${level}`, centerX, centerY);

    // 4. XP numbers readout above the bar
    ctx.font = "10px monospace";
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
    ctx.fillStyle = "#e9d5ff";
    ctx.textBaseline = "bottom";

    const leftLabel = isMax
      ? t("MAX LEVEL ({xp} XP)", { xp: experience })
      : t("{into} / {next} XP ({pct}%)", { into, next: toNext, pct: Math.round(pct * 100) });
    ctx.strokeText(leftLabel, (barStartX + centerX) / 2, barY - 3);
    ctx.fillText(leftLabel, (barStartX + centerX) / 2, barY - 3);

    const rightLabel = t("Level {n}", { n: level });
    ctx.strokeText(rightLabel, (centerX + barEndX) / 2, barY - 3);
    ctx.fillText(rightLabel, (centerX + barEndX) / 2, barY - 3);

    ctx.restore();
  }

  _drawSkillBar(skills = null, hitAreas = null, hoverSlot = null, drag = null, activeForm = null, flashSlot = null, skillCooldowns = null, playerStats = null, equippedWeapon = null, keybinds = null) {
    const ctx = this.ctx;
    if (!ctx) return;

    const slotCount = 9;
    const slotSize = 36;
    const gap = 5;
    const padX = 6;
    const padY = 5;

    const canW = (this.canvas && this.canvas.width) || GAME_WIDTH;
    const canH = (this.canvas && this.canvas.height) || GAME_HEIGHT;

    const panelW = padX * 2 + slotCount * slotSize + (slotCount - 1) * gap;
    const panelH = slotSize + padY * 2;
    const panelX = Math.round((canW - panelW) / 2);
    // Level / XP bar is at bottom - 22 (height 8). Sit directly above it.
    const panelY = canH - 22 - 14 - panelH;
    const r = 6;

    ctx.save();

    // 0. Active Form Indicator Badge above Hotbar
    if (activeForm) {
      const badgeW = 150;
      const badgeH = 18;
      const badgeX = Math.round((canW - badgeW) / 2);
      const badgeY = panelY - badgeH - 3;
      const formEmoji = activeForm === 'bear' ? '🐻' : (activeForm === 'hawk' ? '🦅' : '🐺');
      const formColor = activeForm === 'bear' ? '#ea580c' : (activeForm === 'hawk' ? '#0284c7' : '#7c3aed');

      ctx.fillStyle = "rgba(15, 10, 25, 0.92)";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(badgeX, badgeY, badgeW, badgeH, 4);
      else ctx.rect(badgeX, badgeY, badgeW, badgeH);
      ctx.fill();
      ctx.strokeStyle = formColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#fef08a";
      ctx.font = "bold 9px monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(t("★ {form} FORM {emoji} ACTIVE", { form: t(activeForm).toUpperCase(), emoji: formEmoji }), badgeX + badgeW / 2, badgeY + badgeH / 2);
    }

    // 1. Hotbar Panel Background Frame
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(panelX, panelY, panelW, panelH, r);
    } else {
      ctx.rect(panelX, panelY, panelW, panelH);
    }
    const bgGrad = ctx.createLinearGradient(panelX, panelY, panelX, panelY + panelH);
    bgGrad.addColorStop(0, "rgba(24, 15, 42, 0.95)");
    bgGrad.addColorStop(1, "rgba(10, 6, 20, 0.98)");
    ctx.fillStyle = bgGrad;
    ctx.fill();

    // Panel border
    const borderGrad = ctx.createLinearGradient(panelX, panelY, panelX + panelW, panelY + panelH);
    borderGrad.addColorStop(0, "rgba(147, 112, 219, 0.6)");
    borderGrad.addColorStop(0.5, "rgba(76, 29, 149, 0.8)");
    borderGrad.addColorStop(1, "rgba(147, 112, 219, 0.6)");
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = borderGrad;
    ctx.stroke();

    // Top highlight rim on panel
    ctx.beginPath();
    ctx.moveTo(panelX + r, panelY + 1);
    ctx.lineTo(panelX + panelW - r, panelY + 1);
    ctx.strokeStyle = "rgba(233, 213, 255, 0.25)";
    ctx.lineWidth = 1;
    ctx.stroke();

    // 2. Individual Skill Slots (1 to 9)
    const nowMs = performance.now();
    for (let i = 0; i < slotCount; i++) {
      const keyNum = i + 1;
      const sx = panelX + padX + i * (slotSize + gap);
      const sy = panelY + padY;
      const sr = 4;

      const skill = (skills && typeof skills.get === 'function')
        ? skills.get(keyNum)
        : (Array.isArray(skills) ? skills[i] : (skills && skills[keyNum]));

      if (hitAreas) {
        hitAreas.push({ kind: "hotbar_slot", slot: keyNum, skill, box: { x: sx, y: sy, w: slotSize, h: slotSize } });
      }

      const isHovered = hoverSlot === keyNum || (drag && drag.targetSlot === keyNum);
      const isFormActive = skill && isTransformationSkill(skill) === activeForm;
      const isFlashed = flashSlot === keyNum;
      const reqForm = skill ? getRequiredForm(skill) : null;
      const isFormLocked = false; // the server shifts the Druid into the needed form on cast

      // PoE Gem Requirement check (Attributes, Level, Weapon)
      const req = (skill && (playerStats || equippedWeapon))
        ? checkGemRequirements(skill, playerStats, equippedWeapon)
        : null;
      const isReqUnmet = req && !req.ok;

      // Cooldown state
      const readyAt = (skill && skillCooldowns)
        ? (typeof skillCooldowns.get === 'function' ? skillCooldowns.get(skill.id) : skillCooldowns[skill.id])
        : null;
      const isOnCd = readyAt && nowMs < readyAt;
      const remainingMs = isOnCd ? (readyAt - nowMs) : 0;

      // Slot background
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(sx, sy, slotSize, slotSize, sr);
      } else {
        ctx.rect(sx, sy, slotSize, slotSize);
      }

      const slotGrad = ctx.createLinearGradient(sx, sy, sx, sy + slotSize);
      if (isFlashed) {
        slotGrad.addColorStop(0, "rgba(250, 204, 21, 0.95)");
        slotGrad.addColorStop(1, "rgba(234, 88, 12, 0.95)");
      } else if (isFormActive) {
        slotGrad.addColorStop(0, "rgba(21, 128, 61, 0.95)");
        slotGrad.addColorStop(1, "rgba(22, 101, 52, 0.98)");
      } else if (isReqUnmet) {
        slotGrad.addColorStop(0, "rgba(42, 12, 18, 0.92)");
        slotGrad.addColorStop(1, "rgba(22, 8, 12, 0.96)");
      } else if (isHovered) {
        slotGrad.addColorStop(0, "rgba(76, 29, 149, 0.95)");
        slotGrad.addColorStop(1, "rgba(46, 16, 101, 0.98)");
      } else {
        slotGrad.addColorStop(0, "rgba(30, 20, 50, 0.9)");
        slotGrad.addColorStop(1, "rgba(14, 9, 24, 0.95)");
      }
      ctx.fillStyle = slotGrad;
      ctx.fill();

      // Slot border
      if (isFlashed) {
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#ffffff";
      } else if (isFormActive) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#4ade80";
      } else if (isReqUnmet) {
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = isHovered ? "rgba(248, 113, 113, 0.9)" : "rgba(239, 68, 68, 0.7)";
      } else if (isHovered) {
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#fbbf24";
      } else {
        ctx.lineWidth = 1;
        ctx.strokeStyle = skill ? (skill.iconColor || "#a855f7") : "rgba(109, 40, 217, 0.65)";
      }
      ctx.stroke();

      // Slot inner inset lines for 3D bevel look
      ctx.beginPath();
      ctx.moveTo(sx + 1, sy + slotSize - 1);
      ctx.lineTo(sx + 1, sy + 1);
      ctx.lineTo(sx + slotSize - 1, sy + 1);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
      ctx.stroke();

      // Skill slot content or placeholder glyph
      if (skill && (skill.nameUk || skill.nameEn || skill.name)) {
        const sName = skill.nameUk || skill.nameEn || skill.name;
        if (isReqUnmet) {
          ctx.save();
          ctx.globalAlpha = 0.38;
        }
        const barImg = artIcon(this.gameArt, "skill", skill.id);
        if (barImg) {
          drawIconFit(ctx, barImg, sx + 3, sy + 3, slotSize - 6);
        } else if (skill.icon) {
          ctx.font = "18px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(skill.icon, sx + slotSize / 2, sy + slotSize / 2 + 1);
        } else {
          ctx.fillStyle = isReqUnmet ? "#94a3b8" : "#ffffff";
          ctx.font = "bold 11px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(sName.slice(0, 2).toUpperCase(), sx + slotSize / 2, sy + slotSize / 2);
        }
        if (isReqUnmet) {
          ctx.restore();
          // Warning indicator on top-right of slot
          ctx.font = "bold 9px sans-serif";
          ctx.textAlign = "right";
          ctx.textBaseline = "top";
          ctx.fillText("⚠️", sx + slotSize - 1, sy + 1);
        }

        // If form requirement is not met, show dimmed lock overlay
        if (isFormLocked) {
          ctx.fillStyle = "rgba(0, 0, 0, 0.65)";
          ctx.fillRect(sx, sy, slotSize, slotSize);
          ctx.font = "10px sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("🔒", sx + slotSize / 2, sy + slotSize / 2);
        }

        // If on cooldown, draw translucent cooldown veil + countdown text
        if (isOnCd) {
          const cdTotal = (skill.cooldown || 1) * 1000;
          const cdFrac = Math.max(0, Math.min(1, remainingMs / cdTotal));
          ctx.fillStyle = "rgba(8, 4, 18, 0.72)";
          ctx.fillRect(sx, sy + slotSize * (1 - cdFrac), slotSize, slotSize * cdFrac);

          const secText = remainingMs >= 10000
            ? t("{n}s", { n: Math.ceil(remainingMs / 1000) })
            : t("{n}s", { n: (remainingMs / 1000).toFixed(1) });
          ctx.font = "bold 10px monospace";
          ctx.lineWidth = 2.5;
          ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
          ctx.fillStyle = "#fef08a";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.strokeText(secText, sx + slotSize / 2, sy + slotSize / 2);
          ctx.fillText(secText, sx + slotSize / 2, sy + slotSize / 2);
        }

        // Active form badge on bottom-right of active transformation slot
        if (isFormActive) {
          ctx.fillStyle = "#22c55e";
          ctx.font = "bold 8px monospace";
          ctx.textAlign = "right";
          ctx.textBaseline = "bottom";
          ctx.fillText(t("ON"), sx + slotSize - 2, sy + slotSize - 1);
        }
      } else {
        // Subtle decorative arcane cross / diamond in empty slot
        const midX = sx + slotSize / 2;
        const midY = sy + slotSize / 2;
        ctx.beginPath();
        ctx.moveTo(midX, midY - 4);
        ctx.lineTo(midX + 4, midY);
        ctx.lineTo(midX, midY + 4);
        ctx.lineTo(midX - 4, midY);
        ctx.closePath();
        ctx.fillStyle = isHovered ? "rgba(251, 191, 36, 0.25)" : "rgba(192, 132, 252, 0.12)";
        ctx.fill();
        ctx.strokeStyle = isHovered ? "#fbbf24" : "rgba(192, 132, 252, 0.25)";
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      // Hotkey badge in top-left
      const boundKey = (keybinds && keybinds[`slot${keyNum}`]) || `${keyNum}`;
      let label = String(boundKey).toUpperCase();
      if (label === 'MOUSE2' || label === 'RMB' || label === 'RIGHT CLICK' || label === 'RIGHTCLICK') label = 'RMB';
      else if (label === 'MOUSE1' || label === 'LMB' || label === 'LEFT CLICK' || label === 'LEFTCLICK') label = 'LMB';
      else if (label === 'MOUSE3' || label === 'MMB') label = 'MMB';
      else if (label === 'SPACE' || label === ' ') label = 'SPC';
      else if (label.length > 3) label = label.slice(0, 3);

      ctx.font = "bold 10px monospace";
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = "rgba(0, 0, 0, 0.95)";
      ctx.fillStyle = isHovered ? "#fef08a" : (isReqUnmet ? "#f87171" : "#d8b4fe");
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.strokeText(label, sx + 3, sy + 2);
      ctx.fillText(label, sx + 3, sy + 2);
    }

    ctx.restore();
  }

  renderSkillsPanel(ctx, state, hitAreas) {
    const layout = layoutSkillsPanel(state);
    for (const a of layout.hitAreas) hitAreas.push(a);
    drawSkillsPanel(ctx, layout, state, this.gameArt);
    return layout;
  }

  renderGemShopPanel(ctx, state, hitAreas) {
    const layout = layoutGemShopPanel(state);
    for (const a of layout.hitAreas) hitAreas.push(a);
    drawGemShopPanel(ctx, layout, state, this.gameArt);
    return layout;
  }

  renderQuestLog(ctx, state, hitAreas) {
    const layout = layoutQuestLog(state);
    if (layout && layout.hitAreas && Array.isArray(hitAreas)) {
      for (const a of layout.hitAreas) hitAreas.push(a);
    }
    drawQuestLog(ctx, layout);
    return layout;
  }

  // The tracker lives in questTracker.js; this keeps the RenderSystem entry point.
  _drawQuestTrackerHUD(ctx, trackedQuest, player, camera) {
    this._trackerBottom = drawQuestTracker(ctx, trackedQuest, player, camera, { questRoute: this.questRoute, width: this.trackerWidth });
  }

  _drawActiveBuffs(activeBuffs, startY = 18) {
    const ctx = this.ctx;
    if (!ctx || !Array.isArray(activeBuffs) || activeBuffs.length === 0) return;

    const startX = 18;
    const slotW = 145;
    const slotH = 34;
    const gapY = 6;
    const nowMs = (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();

    ctx.save();
    for (let i = 0; i < activeBuffs.length; i++) {
      const b = activeBuffs[i];
      if (!b) continue;
      const bx = startX;
      const by = startY + i * (slotH + gapY);

      const dur = Number(b.durationMs) || 20000;
      const persistent = b.persistent === true;
      const remainingMs = persistent ? dur : Math.max(0, (b.expiresAt || (b.startedAt + dur)) - nowMs);
      const remainingSec = Math.max(0, Math.ceil(remainingMs / 1000));
      const frac = persistent ? 1 : Math.max(0, Math.min(1, remainingMs / dur));

      // 1. Sleek glassmorphic container
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(bx, by, slotW, slotH, 6);
      else ctx.rect(bx, by, slotW, slotH);

      const bgGrad = ctx.createLinearGradient(bx, by, bx + slotW, by + slotH);
      bgGrad.addColorStop(0, "rgba(22, 16, 40, 0.92)");
      bgGrad.addColorStop(1, "rgba(10, 6, 20, 0.95)");
      ctx.fillStyle = bgGrad;
      ctx.fill();

      // Border glow matching buff iconColor
      const borderColor = b.iconColor || "#38bdf8";
      ctx.strokeStyle = borderColor;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      // 2. Icon box on the left (28x28)
      const iconBoxX = bx + 3;
      const iconBoxY = by + 3;
      const iconBoxS = 28;
      ctx.fillStyle = "rgba(0, 0, 0, 0.5)";
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(iconBoxX, iconBoxY, iconBoxS, iconBoxS, 4);
      else ctx.rect(iconBoxX, iconBoxY, iconBoxS, iconBoxS);
      ctx.fill();

      // Buff Emoji Icon
      const buffImg = persistent ? null : artIcon(this.gameArt, "skill", b.id);
      if (buffImg) {
        drawIconFit(ctx, buffImg, iconBoxX + 2, iconBoxY + 2, iconBoxS - 4);
      } else {
        ctx.font = "16px sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(b.icon || "✨", iconBoxX + iconBoxS / 2, iconBoxY + iconBoxS / 2 + 1);
      }

      // 3. Name & Remaining seconds text (English)
      const title = t(b.nameEn || b.name || "Buff");
      ctx.font = "bold 11px sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(title.length > 13 ? title.slice(0, 12) + "…" : title, bx + 36, by + 5);

      // Timer readout -- or, for an aura debuff (SOMET-606), what it does.
      ctx.font = "10px monospace";
      if (persistent) {
        ctx.fillStyle = "#fca5a5";
        const d = t(b.detail || "");
        ctx.fillText(d.length > 17 ? d.slice(0, 16) + "…" : d, bx + 36, by + 18);
      } else {
        ctx.fillStyle = remainingSec <= 3 ? "#f87171" : "#fde047";
        ctx.fillText(t("{n}s", { n: remainingSec }), bx + 36, by + 18);
      }

      // 4. Mini progress duration bar at bottom of the slot
      const barX = bx + 36;
      const barY = by + slotH - 4;
      const barW = slotW - 42;
      const barH = 2.5;
      ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = borderColor;
      ctx.fillRect(barX, barY, barW * frac, barH);
    }
    ctx.restore();
  }

  renderHud({
    player, mana = null, maxMana = null, showMana = true,
    stamina = null, maxStamina = null, sprinting = false, progression = null, skills = null, hitAreas = null,
    hoverSlot = null, drag = null, activeForm = null, flashSlot = null, skillCooldowns = null,
    activeBuffs = [], playerStats = null, equippedWeapon = null, keybinds = null,
    hasTrackedQuest = false,
  }) {
    if (!player) return;

    const orbRadius = 48;

    // Bottom-left Life / HP Orb (Path of Exile style).
    //
    // Shows the pools exactly as the server sent them. Bear Form's +60% max HP is
    // applied by the AUTHORITY (skillBalance.js: p.maxHp / p.hp rise with the buff)
    // and arrives in the state frame; this used to add a second, hard-coded +200 on
    // top, so a 300-HP druid read 680/680 instead of 480/480 for the whole form.
    const hpX = orbRadius + 16;
    const hpY = GAME_HEIGHT - orbRadius - 16;
    const effectiveMaxHp = player.maxHp || 100;
    const effectiveHp = player.hp != null ? player.hp : effectiveMaxHp;
    this._drawPoEOrb(hpX, hpY, orbRadius, effectiveHp, effectiveMaxHp, t("HP"), "life");

    // Bottom-right Resource Orb (Path of Exile style): Dual Mana/Stamina or Single Stamina for Cultist
    const mpX = GAME_WIDTH - orbRadius - 16;
    const mpY = GAME_HEIGHT - orbRadius - 16;
    const curStamina = stamina != null ? stamina : (player.stamina != null ? player.stamina : 100);
    const curMaxStamina = maxStamina != null && Number(maxStamina) > 0 ? maxStamina : (player.maxStamina != null ? player.maxStamina : 100);

    if (showMana) {
      this._drawPoEDualOrb(mpX, mpY, orbRadius, mana, maxMana, curStamina, curMaxStamina);
    } else {
      // For Cultist (usesLifeCost === true / showMana === false): show ONLY stamina
      this._drawPoEOrb(mpX, mpY, orbRadius, curStamina, curMaxStamina, t("SP"), "stamina");
    }
    if (sprinting) this._drawSprintBadge(mpX, mpY, orbRadius);

    // Skills panel (slots 1-9) right above the level bar
    this._drawSkillBar(skills, hitAreas, hoverSlot, drag, activeForm, flashSlot, skillCooldowns, playerStats, equippedWeapon, keybinds);

    // Active buffs list panel in top-left (offset below quest tracker if visible)
    // Below the tracker card, whatever height its wrapped text made it (one frame
    // behind: the HUD is drawn before the card). 104 only until the first frame.
    const buffsStartY = hasTrackedQuest ? Math.max(104, Math.ceil(this._trackerBottom || 0) + 8) : 18;
    this._drawActiveBuffs(activeBuffs, buffsStartY);

    // Bottom XP bar connecting HP and MP orbs, with central level emblem
    this._drawXpBar(progression);
  }

  // Canvas-drawn passive tree (SOMET-476). Delegates to
  // systems/passiveTreePanel.js: the spatial-index culling, the three visual
  // states and every rect are pure and unit-tested there, and this method only
  // forwards state, republishes the hit areas and returns the layout for the
  // click/hover handlers -- exactly what renderInventory below does.
  renderPassiveTree(ctx, state, hitAreas) {
    const layout = layoutPassiveTree(state);
    for (const a of layout.hitAreas) hitAreas.push(a);
    drawPassiveTree(ctx, layout, this.gameArt);
    return layout;
  }

  // Canvas-drawn inventory window. Delegates to systems/inventoryPanel.js:
  // the layout is pure and unit-tested there, and this method only forwards
  // state, republishes the hit areas the layout produced (so Game can
  // hit-test this same frame) and returns the layout for the drag handlers.
  renderInventory(ctx, inventory, hitAreas, selectedItemId = null, view = null) {
    const v = view || {};
    const state = {
      inventory,
      selectedItemId,
      tab: v.tab || "all",
      page: v.page || 0,
      gold: v.gold ?? 0,
      drag: v.drag || null,
      hoverX: v.hoverX ?? null,
      hoverY: v.hoverY ?? null,
      // A chest/merchant window beside the inventory shifts it right.
      paired: v.paired === true,
      originX: v.paired === true ? (v.originX ?? INVENTORY_X) : null,
      // SOMET-483. Forwarded, not derived: Game builds the character view from
      // its single-writer progression row and this method stays a pass-through.
      character: v.character || null,
      modPage: v.modPage || 0,
      // The host whose stone take-out awaits its confirming click (systems/itemActions.js).
      unsocketArmedId: v.unsocketArmedId ?? null,
      offeredIds: (this._winLayout && this._winLayout.offeredIds) || null,
      // The server's enchant odds, for the tooltip's real-damage line.
      enchantCfg: v.enchantCfg || null,
      playerImage: this.imageManager ? this.imageManager.get(v.playerImageKey || "player") : null,
    };
    const layout = layoutInventory(state);
    for (const a of layout.hitAreas) hitAreas.push(a);
    drawInventory(ctx, layout, state, this.gameArt);
    return layout;
  }

  // The paired Account Chest / merchant window beside the inventory. Layout is
  // pure (systems/storageWindows.js); this republishes its hit areas for Game
  // and returns the layout. `p` = { kind, inventory, bank, shop, shopView, gold,
  // enchantCfg }.
  renderPairedWindow(ctx, p, hitAreas) {
    const types = p.inventory ? p.inventory.types : new Map();
    if (p.kind === "trade") {
      const v = p.tradeView || {};
      const layout = layoutTradeWindow({
        trade: v.trade, types, goldField: v.goldField, nowMs: v.nowMs ?? 0, theirFlashUntilMs: v.theirFlashUntilMs ?? 0,
      });
      for (const a of layout.hitAreas) hitAreas.push(a);
      drawTradeWindow(ctx, layout, {
        drag: p.drag || null, enchantCfg: p.enchantCfg, blink: Math.floor((v.nowMs ?? 0) / 500) % 2 === 0,
      }, this.gameArt);
      return layout;
    }
    const layout = p.kind === "chest"
      ? layoutChestWindow({ bank: p.bank, types })
      : layoutMerchantWindow({ shop: p.shop, view: p.shopView, gold: p.gold ?? 0, types });
    for (const a of layout.hitAreas) hitAreas.push(a);
    drawItemWindow(ctx, layout, { drag: p.drag || null, enchantCfg: p.enchantCfg }, this.gameArt);
    return layout;
  }

  // Overlay above window AND inventory. The drop preview is computed here, from
  // this frame's two layouts, so the hint can never disagree with what is drawn.
  renderPairedOverlay(ctx, p) {
    const drag = p.drag || null;
    let drop = null;
    if (drag && drag.armed) {
      drop = resolvePairedDrop({
        drag, point: { x: drag.x, y: drag.y }, winLayout: this._winLayout, invLayout: this._invLayout,
        inventory: p.inventory, sellQuotes: p.shop && p.shop.sellQuotes, gold: p.gold ?? 0,
      });
    }
    drawPairedOverlay(ctx, {
      winLayout: this._winLayout, invLayout: this._invLayout, drag,
      hover: p.hoverX != null && p.hoverY != null ? { x: p.hoverX, y: p.hoverY } : null,
      drop, enchantCfg: p.enchantCfg, types: p.inventory ? p.inventory.types : null,
    }, this.gameArt);
  }

}
