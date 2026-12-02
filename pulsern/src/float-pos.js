/* Where the floating 🧪 button sits. Deterministic plain code.

   The student can drag the button anywhere. What we remember is an
   anchor — which edge it was dropped nearest, and how far down the usable
   band it sat — so the spot survives rotation and different screens.
   Wherever the anchor lands, the button then settles on the nearest spot
   along that edge that covers no button, answer option, card, nav row, or
   the tab bar ("chat-head" edge snap). If one edge is crowded it may hop
   to the other edge when that is a much shorter move. */

export const FAB_SIZE = 52;
/* The labelled "AI Tutor" pill is wider than it is tall. A square button
   passes only a size; the pill also passes its width. */
export const PILL_W = 132;
export const PILL_H = 48;
export const FAB_MARGIN = 10;
/* When a full-size button has no clear edge, a short tab still has to
   stay off every control. It can hang halfway off the screen. */
/* Half the parked button hangs off the nearest edge. The half that stays
   on screen is a 44px hit target, so it can still be tapped and dragged. */
export const PARK_HIT = 44;
export const PARK_W = PARK_HIT * 2;
export const PARK_H = 44;
export const FAB_STORE_KEY = "pulsern-labfab-v1";
export const DEFAULT_ANCHOR = Object.freeze({ side: "right", y: 0.62 });
const SIDE_SWITCH_COST = 140;

export function clamp(n, lo, hi) {
  if (hi < lo) return lo;
  return Math.min(hi, Math.max(lo, n));
}

/* view: { vw, vh, top, bottom } — top/bottom bound the usable band
   (under the header, above the tab bar). */
export function band(view, size = FAB_SIZE, margin = FAB_MARGIN, width = size) {
  const top = Math.max(margin, view.top ?? margin);
  const bottom = Math.min(view.vh - margin, view.bottom ?? view.vh - margin);
  return { top, maxY: Math.max(top, bottom - size), minX: margin, maxX: Math.max(margin, view.vw - width - margin) };
}

export function clampPos(pos, view, size = FAB_SIZE, margin = FAB_MARGIN, width = size) {
  const b = band(view, size, margin, width);
  return { x: clamp(Math.round(pos.x), b.minX, b.maxX), y: clamp(Math.round(pos.y), b.top, b.maxY) };
}

export function rectsOverlap(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function hitsAny(rect, blocks, pad = 0) {
  const r = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
  return (blocks ?? []).some((b) => rectsOverlap(r, b));
}

export function sideX(side, view, size = FAB_SIZE, margin = FAB_MARGIN, width = size) {
  const b = band(view, size, margin, width);
  return side === "left" ? b.minX : b.maxX;
}

export function anchorToPx(anchor, view, size = FAB_SIZE, margin = FAB_MARGIN, width = size) {
  const a = normalizeAnchor(anchor);
  const b = band(view, size, margin, width);
  return { x: sideX(a.side, view, size, margin, width), y: Math.round(b.top + a.y * (b.maxY - b.top)), side: a.side };
}

export function pxToAnchor(pos, view, size = FAB_SIZE, margin = FAB_MARGIN, width = size) {
  const b = band(view, size, margin, width);
  const side = pos.x + width / 2 < view.vw / 2 ? "left" : "right";
  const span = b.maxY - b.top;
  const y = span > 0 ? clamp((pos.y - b.top) / span, 0, 1) : 0;
  return { side, y: Math.round(y * 1000) / 1000 };
}

export function normalizeAnchor(a) {
  if (!a || typeof a !== "object") return { ...DEFAULT_ANCHOR };
  const side = a.side === "left" ? "left" : a.side === "right" ? "right" : DEFAULT_ANCHOR.side;
  const y = typeof a.y === "number" && Number.isFinite(a.y) ? clamp(a.y, 0, 1) : DEFAULT_ANCHOR.y;
  return { side, y };
}

/* Nearest clear spot to the anchor, edge-snapped. blocks are rects
   ({x,y,w,h}) the button must not cover; pad keeps a small gap. */
export function findClearSpot(anchor, view, blocks, { size = FAB_SIZE, margin = FAB_MARGIN, pad = 6, step = 4, width = size, park = true } = {}) {
  const start = anchor && typeof anchor.x === "number" ? anchor : anchorToPx(anchor, view, size, margin, width);
  const side = start.side ?? (start.x + width / 2 < view.vw / 2 ? "left" : "right");
  const b = band(view, size, margin, width);
  /* A band shorter than the button has no full-size spot. Parking uses the
     header and tab bar as blockers, so the button cannot sit on them. */
  const room = Math.min(view.vh - margin, view.bottom ?? view.vh - margin) - size;
  if (room < b.top) return park ? parkTab(start.y, view, guardChrome(view, blocks), side) : null;
  const ay = clamp(start.y, b.top, b.maxY);
  let best = null;
  for (const s of [side, side === "left" ? "right" : "left"]) {
    const x = sideX(s, view, size, margin, width);
    const penalty = s === side ? 0 : SIDE_SWITCH_COST;
    for (let d = 0; d <= b.maxY - b.top + step; d += step) {
      if (best && d + penalty >= best.cost) break;
      let found = null;
      for (const y of d === 0 ? [ay] : [ay - d, ay + d]) {
        if (y < b.top || y > b.maxY) continue;
        if (!hitsAny({ x, y, w: width, h: size }, blocks, pad)) { found = y; break; }
      }
      if (found != null) {
        const cost = d + penalty;
        if (!best || cost < best.cost) best = { x, y: Math.round(found), side: s, cost };
        break;
      }
    }
  }
  if (best) return { x: best.x, y: best.y, w: width, h: size, side: best.side, clear: true, parked: false };
  return park ? parkTab(ay, view, guardChrome(view, blocks), side) : null;
}

/* The header and the tab bar are not in the caller's block list (the
   usable band keeps a full-size button out of them). A parked tab has to
   be told about them or it will sit on Home, the menu, or a tab. */
function guardChrome(view, blocks) {
  const extra = [];
  if ((view.top ?? 0) > 0) extra.push({ x: 0, y: 0, w: view.vw, h: view.top });
  const bottom = view.bottom ?? view.vh;
  if (bottom < view.vh) extra.push({ x: 0, y: bottom, w: view.vw, h: view.vh - bottom });
  return [...(blocks ?? []), ...extra];
}

function overlapArea(rect, block) {
  const x = Math.max(rect.x, block.x);
  const y = Math.max(rect.y, block.y);
  const r = Math.min(rect.x + rect.w, block.x + block.w);
  const b = Math.min(rect.y + rect.h, block.y + block.h);
  if (r <= x || b <= y) return 0;
  return (r - x) * (b - y);
}

/* A place the button can occupy without covering any control. Prefer a
   visible edge tab; if the whole screen is blocked, hang fully outside
   rather than sit on a button. Primary controls (Next, Check, grades,
   the tab bar) are never covered, same as every other control. */
function tucked(side, view, onScreen, y) {
  const w = onScreen * 2;
  const h = PARK_H;
  const x = side === "left" ? -onScreen : view.vw - onScreen;
  return { x, y, w, h, side };
}

function overlapsAny(rect, blocks) {
  return (blocks ?? []).some((b) => overlapArea(rect, b) > 0);
}

/* Half off the requested edge, with `onScreen` pixels kept inside. The
   nearest edge is tried first. A shorter tuck is used only when a 44px
   target would still cover something. */
function parkTab(preferY, view, blocks, side) {
  const preferred = side === "left" ? "left" : "right";
  const sides = [preferred, preferred === "left" ? "right" : "left"];
  const maxY = Math.max(0, view.vh - PARK_H);
  const ay = clamp(preferY, 0, maxY);
  const search = (onScreen, allowed) => {
    let best = null;
    for (const s of allowed) {
      for (let d = 0; d <= maxY; d += 4) {
        for (const y of d === 0 ? [ay] : [ay - d, ay + d]) {
          if (y < 0 || y > maxY) continue;
          const rect = tucked(s, view, onScreen, Math.round(y));
          if (overlapsAny(rect, blocks)) continue;
          const cost = Math.abs(rect.y - ay) + (s === preferred ? 0 : 10000);
          if (!best || cost < best.cost) best = { ...rect, cost };
          break;
        }
        if (best && best.side === s && Math.abs(best.y - ay) <= d) break;
      }
      if (best?.side === preferred) break;
    }
    return best;
  };
  const full = search(PARK_HIT, sides);
  if (full) return { x: full.x, y: full.y, w: full.w, h: full.h, side: full.side, clear: true, parked: true };
  for (let on = PARK_HIT - 4; on >= 0; on -= 4) {
    const shorter = search(on, [preferred]);
    if (shorter) return { x: shorter.x, y: shorter.y, w: shorter.w, h: shorter.h, side: shorter.side, clear: true, parked: true };
  }
  return { x: preferred === "left" ? -PARK_W : view.vw, y: 0, w: PARK_W, h: PARK_H, side: preferred, clear: true, parked: true };
}

/* Where the floating button goes. The labelled pill ("AI Tutor") when a clear
   spot exists along an edge; otherwise the round icon-only button, which can
   also tuck half off the edge, exactly as the old button did. `dropped` is
   where a drag ended (pixels), or null to place from the remembered anchor. */
export function resolveSpot(anchor, view, blocks, dropped = null) {
  const a = normalizeAnchor(anchor);
  const pillStart = dropped
    ? clampPos(dropped, view, PILL_H, FAB_MARGIN, PILL_W)
    : anchorToPx(a, view, PILL_H, FAB_MARGIN, PILL_W);
  const pill = findClearSpot({ ...pillStart, side: a.side }, view, blocks, { size: PILL_H, width: PILL_W, park: false });
  if (pill) return { ...pill, compact: false };
  const sqStart = dropped ? clampPos(dropped, view) : anchorToPx(a, view);
  return { ...findClearSpot({ ...sqStart, side: a.side }, view, blocks), compact: true };
}

export function loadAnchor(storage) {
  try {
    const raw = storage?.getItem?.(FAB_STORE_KEY);
    if (!raw) return { ...DEFAULT_ANCHOR };
    return normalizeAnchor(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_ANCHOR };
  }
}

export function saveAnchor(storage, anchor) {
  try { storage?.setItem?.(FAB_STORE_KEY, JSON.stringify(normalizeAnchor(anchor))); } catch { /* private mode */ }
}

export function clearAnchor(storage) {
  try { storage?.removeItem?.(FAB_STORE_KEY); } catch { /* private mode */ }
}

/* A press becomes a drag only after it travels this far, so a slightly
   wobbly tap still opens the toolkit. */
export const DRAG_THRESHOLD = 6;
export function isDrag(dx, dy, threshold = DRAG_THRESHOLD) {
  return Math.hypot(dx, dy) > threshold;
}
