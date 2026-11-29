import type { PillAnchor, PillOffset } from "./feedback.svelte";

type HorizontalEdge = "left" | "right";
type VerticalEdge = "top" | "bottom";

export interface PillEdgeAnchor {
  hEdge: HorizontalEdge;
  hOffset: number;
  vEdge: VerticalEdge;
  vOffset: number;
}

interface PillCoords {
  x: number;
  y: number;
}

export interface BoxSize {
  width: number;
  height: number;
}

interface PillStyleOptions {
  saved: PillEdgeAnchor | null;
  anchor: PillAnchor;
  offset?: PillOffset | undefined;
  viewport: BoxSize;
  pill: BoxSize;
}

interface ParsedAnchorResult {
  anchor: PillEdgeAnchor;
  migrated: boolean;
}

const MARGIN = 8;
const DEFAULT_OFFSET = 16;
const DEFAULT_VIEWPORT: BoxSize = { width: 1280, height: 800 };
export const DEFAULT_PILL_SIZE: BoxSize = { width: 96, height: 36 };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function clampEdgeOffset(offset: number, viewportSpan: number, pillSpan: number, minOffset = MARGIN): number {
  const maxOffset = Math.max(minOffset, viewportSpan - pillSpan - MARGIN);
  return clamp(offset, minOffset, maxOffset);
}

function isHorizontalEdge(v: unknown): v is HorizontalEdge {
  return v === "left" || v === "right";
}

function isVerticalEdge(v: unknown): v is VerticalEdge {
  return v === "top" || v === "bottom";
}

function isFiniteNonNegative(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseEdgeAnchor(record: Record<string, unknown>): PillEdgeAnchor | null {
  if (!isHorizontalEdge(record.hEdge) || !isVerticalEdge(record.vEdge)) return null;
  if (!isFiniteNonNegative(record.hOffset) || !isFiniteNonNegative(record.vOffset)) return null;
  return {
    hEdge: record.hEdge,
    hOffset: Math.max(MARGIN, Math.round(record.hOffset)),
    vEdge: record.vEdge,
    vOffset: Math.max(MARGIN, Math.round(record.vOffset)),
  };
}

function parseLegacyCoords(record: Record<string, unknown>): PillCoords | null {
  if (typeof record.x !== "number" || typeof record.y !== "number") return null;
  if (!Number.isFinite(record.x) || !Number.isFinite(record.y)) return null;
  return { x: record.x, y: record.y };
}

export function readViewportSize(): BoxSize {
  if (typeof window === "undefined") return DEFAULT_VIEWPORT;
  return {
    width: window.innerWidth > 0 ? window.innerWidth : DEFAULT_VIEWPORT.width,
    height: window.innerHeight > 0 ? window.innerHeight : DEFAULT_VIEWPORT.height,
  };
}

export function readPillSize(el: HTMLElement | undefined): BoxSize {
  return {
    width: el && el.offsetWidth > 0 ? el.offsetWidth : DEFAULT_PILL_SIZE.width,
    height: el && el.offsetHeight > 0 ? el.offsetHeight : DEFAULT_PILL_SIZE.height,
  };
}

export function defaultEdgeAnchor(anchor: PillAnchor, offset?: PillOffset): PillEdgeAnchor {
  return {
    hEdge: anchor.endsWith("left") ? "left" : "right",
    hOffset: offset?.x ?? DEFAULT_OFFSET,
    vEdge: anchor.startsWith("top") ? "top" : "bottom",
    vOffset: offset?.y ?? DEFAULT_OFFSET,
  };
}

export function clampPillCoords(coords: PillCoords, viewport: BoxSize, pill: BoxSize): PillCoords {
  const maxX = Math.max(MARGIN, viewport.width - pill.width - MARGIN);
  const maxY = Math.max(MARGIN, viewport.height - pill.height - MARGIN);
  return {
    x: clamp(coords.x, MARGIN, maxX),
    y: clamp(coords.y, MARGIN, maxY),
  };
}

/** Convert top-left coordinates in a viewport into an anchor relative to the nearest horizontal and vertical edges. */
export function anchorFromCoords(coords: PillCoords, viewport: BoxSize, pill: BoxSize): PillEdgeAnchor {
  const clamped = clampPillCoords(coords, viewport, pill);
  const leftOffset = clamped.x;
  const rightOffset = Math.max(MARGIN, viewport.width - (clamped.x + pill.width));
  const topOffset = clamped.y;
  const bottomOffset = Math.max(MARGIN, viewport.height - (clamped.y + pill.height));
  const hEdge: HorizontalEdge = leftOffset <= rightOffset ? "left" : "right";
  const vEdge: VerticalEdge = topOffset <= bottomOffset ? "top" : "bottom";
  return {
    hEdge,
    hOffset: Math.round(hEdge === "left" ? leftOffset : rightOffset),
    vEdge,
    vOffset: Math.round(vEdge === "top" ? topOffset : bottomOffset),
  };
}

/** Compute effective rendered top-left coordinates for an edge anchor, clamped safely inside the current viewport. */
export function resolvePillCoords(anchor: PillEdgeAnchor, viewport: BoxSize, pill: BoxSize): PillCoords {
  const hOffset = clampEdgeOffset(anchor.hOffset, viewport.width, pill.width);
  const vOffset = clampEdgeOffset(anchor.vOffset, viewport.height, pill.height);
  const x = anchor.hEdge === "left" ? hOffset : Math.max(MARGIN, viewport.width - pill.width - hOffset);
  const y = anchor.vEdge === "top" ? vOffset : Math.max(MARGIN, viewport.height - pill.height - vOffset);
  return { x, y };
}

/** Parse persisted pill position JSON, migrating legacy `{ x, y }` absolute coordinates into nearest-edge anchors. */
export function parsePillAnchor(raw: string | null, viewport: BoxSize, pill: BoxSize): ParsedAnchorResult | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const edge = parseEdgeAnchor(parsed);
  if (edge) return { anchor: edge, migrated: false };
  const legacy = parseLegacyCoords(parsed);
  if (legacy) return { anchor: anchorFromCoords(legacy, viewport, pill), migrated: true };
  return null;
}

export function loadPillAnchor(storageKey: string, viewport: BoxSize, pill: BoxSize): PillEdgeAnchor | null {
  try {
    const result = parsePillAnchor(localStorage.getItem(storageKey), viewport, pill);
    if (!result) return null;
    if (result.migrated) savePillAnchor(storageKey, result.anchor);
    return result.anchor;
  } catch {
    return null;
  }
}

export function savePillAnchor(storageKey: string, anchor: PillEdgeAnchor | null): void {
  try {
    if (anchor) localStorage.setItem(storageKey, JSON.stringify(anchor));
    else localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

/** Build inline CSS edge positioning for the pill without mutating its stored anchor when clamping. */
export function buildPillStyle(opts: PillStyleOptions): string {
  if (opts.saved) {
    const hOffset = clampEdgeOffset(opts.saved.hOffset, opts.viewport.width, opts.pill.width);
    const vOffset = clampEdgeOffset(opts.saved.vOffset, opts.viewport.height, opts.pill.height);
    const xProp = opts.saved.hEdge === "left" ? `left: ${hOffset}px; right: auto;` : `right: ${hOffset}px; left: auto;`;
    const yProp = opts.saved.vEdge === "top" ? `top: ${vOffset}px; bottom: auto;` : `bottom: ${vOffset}px; top: auto;`;
    return `${xProp} ${yProp}`;
  }
  const fallback = defaultEdgeAnchor(opts.anchor, opts.offset);
  const minX = Math.max(0, Math.min(MARGIN, fallback.hOffset));
  const minY = Math.max(0, Math.min(MARGIN, fallback.vOffset));
  const hOffset = clampEdgeOffset(fallback.hOffset, opts.viewport.width, opts.pill.width, minX);
  const vOffset = clampEdgeOffset(fallback.vOffset, opts.viewport.height, opts.pill.height, minY);
  const xProp = fallback.hEdge === "left" ? `left: ${hOffset}px;` : `right: ${hOffset}px;`;
  const yProp = fallback.vEdge === "top" ? `top: ${vOffset}px;` : `bottom: ${vOffset}px;`;
  return `${xProp} ${yProp}`;
}
