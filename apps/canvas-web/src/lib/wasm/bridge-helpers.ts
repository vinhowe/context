import type { WasmCanvas } from "$canvas-wasm";
import type { ActionOutcome, ActionToast } from "#lib/canvas-toast-state";
import type { FrameView, HoverReticle } from "#lib/gpu/types";
import { ensureFallbackFonts } from "#lib/wasm/fallback-fonts";
import type { CanvasViewportInspection } from "#lib/wasm/inspect-types";
import type { ImageAssetDescriptor, ToolPrefsSnapshot } from "#lib/wasm/types";
import {
  parseActiveWidgetSession,
  parseVisibleWidgets,
  type VisibleWidget,
  type WidgetRuntimeCommit,
} from "#lib/wasm/widget-types";

export interface KeyOutcome {
  handled: boolean;
  effect: string;
  action_id: string | null;
  space_pan: boolean | null;
  prefs_changed: boolean;
  toast?: ActionToast | null;
}

export interface KeyDownInput {
  key: string;
  code: string;
  mods: number;
  nowMs: number;
}

export interface FrameQuery {
  viewportW: number;
  viewportH: number;
  dpr: number;
  isDark: boolean;
  reticle: HoverReticle | null;
}

export const DEFAULT_TOOL_PREFS: ToolPrefsSnapshot = {
  pen_presets: [2, 4, 8],
  active_pen_preset: 1,
  eraser_presets: [8, 16, 32],
  active_eraser_preset: 1,
  eraser_mode: "vector_split",
  color_presets: [
    { l: 0.62, c: 0.19, h: 255, a: 1 },
    { l: 0.54, c: 0, h: 0, a: 1 },
    { l: 0.62, c: 0.21, h: 25, a: 1 },
    { l: 0.64, c: 0.17, h: 155, a: 1 },
    { l: 0.74, c: 0.16, h: 78, a: 1 },
  ],
  active_color_index: 0,
  vim_mode: false,
};

export const IGNORED_ACTION: ActionOutcome = { effect: "ignored", handled: false, prefs_changed: false, toast: null };

export const IGNORED_KEY: KeyOutcome = {
  handled: false,
  effect: "ignored",
  action_id: null,
  space_pan: null,
  prefs_changed: false,
  toast: null,
};

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function parseJsonCall(read: () => string): unknown {
  try {
    return JSON.parse(read()) as unknown;
  } catch {
    return null;
  }
}

function sliceF32(buf: ArrayBuffer, ptr: number, count: number): Float32Array {
  return count > 0 ? new Float32Array(buf, ptr, count) : new Float32Array(0);
}

function sliceU32(buf: ArrayBuffer, ptr: number, count: number): Uint32Array {
  return count > 0 ? new Uint32Array(buf, ptr, count) : new Uint32Array(0);
}

export interface ImageAssetsCache {
  readonly bridgeSeq: bigint;
  epoch: bigint | null;
  assets: ImageAssetDescriptor[];
  lastDpr: number;
  isDisposed?: (() => boolean) | undefined;
  onFontsUpdated?: (() => void) | undefined;
}

function readImageAssets(
  canvas: WasmCanvas,
  quadLen: number,
  epoch: bigint,
  cache: ImageAssetsCache,
): readonly ImageAssetDescriptor[] {
  if (quadLen === 0 && epoch === 0n) return [];
  if (epoch > 0n && epoch === cache.epoch) return cache.assets;
  const raw = parseJsonCall(() => canvas.imageAssetsJson());
  const parsed = Array.isArray(raw) ? (raw as ImageAssetDescriptor[]) : [];
  cache.epoch = epoch;
  cache.assets = parsed;
  return parsed;
}

/**
 * Phase 2 (pure read-only): borrow all zero-copy linear-memory views from a single `memory.buffer`
 * snapshot using scalar pointer/length getters only. Never call any allocating WASM method here
 * (e.g. `*Json()` or `prepareFrame`), or `memory.grow()` will detach the returned views.
 */
function sliceFrameBuffers(canvas: WasmCanvas, memory: WebAssembly.Memory, imageQuadCount: number) {
  const buf = memory.buffer;
  const drawOps = sliceF32(buf, canvas.drawOpDataPtr(), canvas.drawOpFloatCount());
  return {
    rects: sliceF32(buf, canvas.rectDataPtr(), canvas.rectFloatCount()),
    inkSegments: sliceF32(buf, canvas.inkDataPtr(), canvas.inkFloatCount()),
    drawOps,
    overlayDrawOpStart: canvas.overlayDrawOpStart?.() ?? drawOps.length,
    glyphs: sliceF32(buf, canvas.glyphDataPtr(), canvas.glyphFloatCount()),
    slugCurves: sliceF32(buf, canvas.slugCurveDataPtr(), canvas.slugCurveFloatCount()),
    slugBands: sliceU32(buf, canvas.slugBandDataPtr(), canvas.slugBandU32Count()),
    imageQuads: sliceF32(buf, canvas.imageQuadDataPtr(), imageQuadCount),
  };
}

export function buildFrameView(
  canvas: WasmCanvas,
  memory: WebAssembly.Memory,
  query: FrameQuery,
  assetCache: ImageAssetsCache,
): FrameView {
  // Phase 1: run all mutating / allocating WASM calls (any of which may trigger `memory.grow()`).
  if (Number.isFinite(query.dpr) && query.dpr > 0 && query.dpr !== assetCache.lastDpr) {
    assetCache.lastDpr = query.dpr;
    canvas.setDpr(query.dpr);
  }
  canvas.setThemeDark(query.isDark);
  canvas.prepareFrame(query.viewportW, query.viewportH);
  if (typeof canvas.neededFallbackScripts === "function" && canvas.neededFallbackScripts() !== 0) {
    void ensureFallbackFonts(canvas, {
      ...(assetCache.isDisposed ? { isDisposed: assetCache.isDisposed } : {}),
      ...(assetCache.onFontsUpdated ? { onFontsUpdated: assetCache.onFontsUpdated } : {}),
    });
  }
  const imageQuadCount = canvas.imageQuadFloatCount();
  const imageAssetsEpoch = canvas.imageAssetsEpoch();
  const imageAssets = readImageAssets(canvas, imageQuadCount, imageAssetsEpoch, assetCache);

  // Phase 2: pure read-only linear-memory slicing after all WASM allocations have completed.
  const buffers = sliceFrameBuffers(canvas, memory, imageQuadCount);
  return {
    originX: canvas.cameraOriginX(),
    originY: canvas.cameraOriginY(),
    zoom: canvas.cameraZoom(),
    viewportW: query.viewportW,
    viewportH: query.viewportH,
    dpr: query.dpr,
    isDark: query.isDark,
    ...buffers,
    slugEpoch: (assetCache.bridgeSeq << 32n) | (canvas.slugEpoch() & 0xffff_ffffn),
    imageAssets,
    imageAssetsEpoch,
    reticle: query.reticle,
  };
}

export function readViewportInspection(
  canvas: WasmCanvas,
  assetCache: ImageAssetsCache,
  dpr?: number,
): CanvasViewportInspection {
  const resolvedDpr = dpr ?? (typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  if (Number.isFinite(resolvedDpr) && resolvedDpr > 0) {
    assetCache.lastDpr = resolvedDpr;
    canvas.setDpr(resolvedDpr);
  }
  return JSON.parse(canvas.inspectViewportJson()) as CanvasViewportInspection;
}

export function buildWidgetMethods(canvas: WasmCanvas): {
  readVisibleWidgets: (viewportW: number, viewportH: number) => VisibleWidget[];
  readWidgetHtml: (nodeId: string) => string | null;
  readImageAssetDataUrl: (textureId: number) => string | null;
  readActiveWidgetSession: () => VisibleWidget | null;
  beginWidgetInteraction: (nodeId: string) => VisibleWidget | null;
  beginWidgetInteractionAt: (screenX: number, screenY: number) => VisibleWidget | null;
  endWidgetInteraction: () => void;
  setWidgetPaused: (nodeId: string, paused: boolean) => boolean;
  toggleWidgetPaused: (nodeId: string) => boolean;
  setWidgetTitle: (nodeId: string, title: string) => boolean;
  createWidget: (specJson: string) => string | null;
  resizeNode: (nodeId: string, width: number, height: number) => boolean;
  updateWidgetState: (nodeId: string, stateJson: string, summary?: string | null) => boolean;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
} {
  return {
    readVisibleWidgets: (viewportW, viewportH) =>
      parseVisibleWidgets(parseJsonCall(() => canvas.visibleWidgetsJson(viewportW, viewportH))),
    readWidgetHtml: (nodeId) => (typeof canvas.widgetHtml === "function" ? (canvas.widgetHtml(nodeId) ?? null) : null),
    readImageAssetDataUrl: (textureId) =>
      typeof canvas.imageAssetDataUrl === "function" ? (canvas.imageAssetDataUrl(textureId) ?? null) : null,
    readActiveWidgetSession: () => parseActiveWidgetSession(parseJsonCall(() => canvas.activeWidgetSessionJson())),
    beginWidgetInteraction: (nodeId) =>
      parseActiveWidgetSession(parseJsonCall(() => canvas.beginWidgetInteraction(nodeId))),
    beginWidgetInteractionAt: (screenX, screenY) => {
      const z = Math.min(Math.max(canvas.cameraZoom(), 0.02), 32.0);
      const worldX = canvas.cameraOriginX() + screenX / z;
      const worldY = canvas.cameraOriginY() + screenY / z;
      return parseActiveWidgetSession(parseJsonCall(() => canvas.beginWidgetInteractionAt(worldX, worldY)));
    },
    endWidgetInteraction: () => {
      canvas.endWidgetInteraction();
    },
    setWidgetPaused: (nodeId, paused) => canvas.setWidgetPaused(nodeId, paused),
    toggleWidgetPaused: (nodeId) => canvas.toggleWidgetPaused(nodeId),
    setWidgetTitle: (nodeId, title) => canvas.setWidgetTitle(nodeId, title),
    createWidget: (specJson) => {
      try {
        return canvas.createWidgetJson(specJson);
      } catch {
        return null;
      }
    },
    resizeNode: (nodeId, width, height) => canvas.resizeNode(nodeId, width, height),
    updateWidgetState: (nodeId, stateJson, summary) => canvas.updateWidgetState(nodeId, stateJson, summary ?? null),
    updateWidgetRuntime: (commit) =>
      canvas.updateWidgetRuntime(commit.nodeId, commit.snapshotDataUrl ?? null, commit.errorMessage ?? null),
  };
}
