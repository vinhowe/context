import type { WasmCanvas } from "$canvas-wasm";
import type { ActionOutcome, ActionToast } from "#lib/canvas-toast-state";
import type { FrameView, HoverReticle, TileBakeFrameView } from "#lib/gpu/types";
import { canvasCall, canvasCallRaw, canvasCallVoid } from "./client-delegates.ts";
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
  highlighter_presets: [16, 24, 40],
  active_highlighter_preset: 1,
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

export { canvasCall, canvasCallRaw, canvasCallVoid };

export function parseJson<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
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
  const raw = canvasCall<unknown>(canvas, "image_assets", undefined, []);
  const parsed = Array.isArray(raw) ? (raw as ImageAssetDescriptor[]) : [];
  cache.epoch = epoch;
  cache.assets = parsed;
  return parsed;
}

function copyF32(buf: ArrayBuffer, ptr: number, count: number): Float32Array {
  return count > 0 ? new Float32Array(buf, ptr, count).slice() : new Float32Array(0);
}

interface StagedTileBake {
  readonly layer: number;
  readonly tilePx: number;
  readonly originX: number;
  readonly originY: number;
  readonly viewportW: number;
  readonly viewportH: number;
  readonly zoom: number;
  readonly dpr: number;
  readonly isDark: boolean;
  readonly rects: Float32Array;
  readonly inkSegments: Float32Array;
  readonly drawOps: Float32Array;
  readonly glyphs: Float32Array;
  readonly imageQuads: Float32Array;
  readonly imageAssets: readonly ImageAssetDescriptor[];
  readonly imageAssetsEpoch: bigint;
  readonly tileCompositeQuads?: Float32Array | undefined;
}

function collectPendingTileBakes(canvas: WasmCanvas, memory: WebAssembly.Memory): StagedTileBake[] {
  if (typeof canvas.pendingTileBakeCount !== "function") return [];
  const count = canvas.pendingTileBakeCount();
  if (count <= 0) return [];
  const bakes: StagedTileBake[] = [];
  for (let i = 0; i < count; i++) {
    if (!canvas.prepareTileBakeFrame(i)) continue;
    const imageQuadCount = canvas.tileBakeImageQuadFloatCount();
    const imageAssets =
      imageQuadCount > 0 ? parseJson<ImageAssetDescriptor[]>(canvas.tileBakeImageAssetsJson(), []) : [];
    const buf = memory.buffer;
    const compCount =
      typeof canvas.tileBakeCompositeFloatCount === "function" ? canvas.tileBakeCompositeFloatCount() : 0;
    const tileCompositeQuads = compCount > 0 ? copyF32(buf, canvas.tileBakeCompositeDataPtr(), compCount) : undefined;
    bakes.push({
      layer: canvas.tileBakeLayer(),
      tilePx: canvas.tileBakeTilePx(),
      originX: canvas.tileBakeOriginX(),
      originY: canvas.tileBakeOriginY(),
      viewportW: canvas.tileBakeViewportW(),
      viewportH: canvas.tileBakeViewportH(),
      zoom: canvas.tileBakeZoom(),
      dpr: canvas.tileBakeDpr(),
      isDark: canvas.tileBakeIsDark(),
      rects: copyF32(buf, canvas.tileBakeRectDataPtr(), canvas.tileBakeRectFloatCount()),
      inkSegments: copyF32(buf, canvas.tileBakeInkDataPtr(), canvas.tileBakeInkFloatCount()),
      drawOps: copyF32(buf, canvas.tileBakeDrawOpDataPtr(), canvas.tileBakeDrawOpFloatCount()),
      glyphs: copyF32(buf, canvas.tileBakeGlyphDataPtr(), canvas.tileBakeGlyphFloatCount()),
      imageQuads: copyF32(buf, canvas.tileBakeImageQuadDataPtr(), imageQuadCount),
      imageAssets,
      imageAssetsEpoch: canvas.tileBakeImageAssetsEpoch(),
      ...(tileCompositeQuads ? { tileCompositeQuads } : {}),
    });
  }
  return bakes;
}

/**
 * Phase 2 (pure read-only): borrow all zero-copy linear-memory views from a single `memory.buffer`
 * snapshot using scalar pointer/length getters only. Never call any allocating WASM method here
 * (e.g. `*Json()` or `prepareFrame`), or `memory.grow()` will detach the returned views.
 */
function sliceFrameBuffers(canvas: WasmCanvas, memory: WebAssembly.Memory, imageQuadCount: number) {
  const buf = memory.buffer;
  const drawOps = sliceF32(buf, canvas.drawOpDataPtr(), canvas.drawOpFloatCount());
  const tileCompositeQuads =
    typeof canvas.tileCompositeFloatCount === "function"
      ? sliceF32(buf, canvas.tileCompositeDataPtr(), canvas.tileCompositeFloatCount())
      : undefined;
  return {
    rects: sliceF32(buf, canvas.rectDataPtr(), canvas.rectFloatCount()),
    inkSegments: sliceF32(buf, canvas.inkDataPtr(), canvas.inkFloatCount()),
    drawOps,
    overlayDrawOpStart: canvas.overlayDrawOpStart?.() ?? drawOps.length,
    glyphs: sliceF32(buf, canvas.glyphDataPtr(), canvas.glyphFloatCount()),
    slugCurves: sliceF32(buf, canvas.slugCurveDataPtr(), canvas.slugCurveFloatCount()),
    slugBands: sliceU32(buf, canvas.slugBandDataPtr(), canvas.slugBandU32Count()),
    imageQuads: sliceF32(buf, canvas.imageQuadDataPtr(), imageQuadCount),
    ...(tileCompositeQuads && tileCompositeQuads.length > 0 ? { tileCompositeQuads } : {}),
  };
}

const EMPTY_RETAINED_META = {
  anchorOffsetRelX: 0,
  anchorOffsetRelY: 0,
  staticEpoch: 0n,
  staticRectFloats: 0,
  staticInkFloats: 0,
  staticGlyphFloats: 0,
  staticImageQuadFloats: 0,
};

function readRetainedFrameMeta(canvas: WasmCanvas, bridgeSeq: bigint) {
  if (typeof canvas.staticEpoch !== "function") return EMPTY_RETAINED_META;
  const rawStaticEpoch = canvas.staticEpoch();
  const staticEpoch = rawStaticEpoch > 0n ? (bridgeSeq << 32n) | (rawStaticEpoch & 0xffff_ffffn) : 0n;
  return {
    anchorOffsetRelX: canvas.anchorOffsetRelX(),
    anchorOffsetRelY: canvas.anchorOffsetRelY(),
    staticEpoch,
    staticRectFloats: canvas.staticRectFloatCount(),
    staticInkFloats: canvas.staticInkFloatCount(),
    staticGlyphFloats: canvas.staticGlyphFloatCount(),
    staticImageQuadFloats: canvas.staticImageQuadFloatCount(),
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
  const stagedBakes = collectPendingTileBakes(canvas, memory);

  // Phase 2: pure read-only linear-memory slicing after all WASM allocations have completed.
  const buffers = sliceFrameBuffers(canvas, memory, imageQuadCount);
  const slugEpoch = (assetCache.bridgeSeq << 32n) | (canvas.slugEpoch() & 0xffff_ffffn);
  const tileBakeFrames: readonly TileBakeFrameView[] | undefined =
    stagedBakes.length > 0
      ? stagedBakes.map((b) => ({ ...b, slugCurves: buffers.slugCurves, slugBands: buffers.slugBands, slugEpoch }))
      : undefined;
  return {
    originX: canvas.cameraOriginX(),
    originY: canvas.cameraOriginY(),
    zoom: canvas.cameraZoom(),
    viewportW: query.viewportW,
    viewportH: query.viewportH,
    dpr: query.dpr,
    isDark: query.isDark,
    ...readRetainedFrameMeta(canvas, assetCache.bridgeSeq),
    ...buffers,
    ...(tileBakeFrames ? { tileBakeFrames } : {}),
    slugEpoch,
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
  return JSON.parse(canvasCallRaw(canvas, "inspect_viewport")) as CanvasViewportInspection;
}

export function buildWidgetMethods(canvas: WasmCanvas): {
  readVisibleWidgets: (viewportW: number, viewportH: number) => VisibleWidget[];
  readWidgetHtml: (nodeId: string) => string | null;
  readImageAssetDataUrl: (textureId: number) => string | null;
  readActiveWidgetSession: () => VisibleWidget | null;
  beginWidgetInteraction: (nodeId: string) => VisibleWidget | null;
  beginWidgetInteractionAt: (screenX: number, screenY: number) => VisibleWidget | null;
  updateWidgetRuntime: (commit: WidgetRuntimeCommit) => boolean;
} {
  return {
    readVisibleWidgets: (viewportW, viewportH) =>
      parseVisibleWidgets(
        canvasCall<unknown>(canvas, "visible_widgets", { viewport_w: viewportW, viewport_h: viewportH }, []),
      ),
    readWidgetHtml: (nodeId) => canvasCall<string | null>(canvas, "widget_html", { node_id: nodeId }, null),
    readImageAssetDataUrl: (textureId) =>
      canvasCall<string | null>(canvas, "image_asset_data_url", { texture_id: textureId }, null),
    readActiveWidgetSession: () =>
      parseActiveWidgetSession(canvasCall<unknown>(canvas, "active_widget_session", undefined, null)),
    beginWidgetInteraction: (nodeId) =>
      parseActiveWidgetSession(canvasCall<unknown>(canvas, "begin_widget_interaction", { node_id: nodeId }, null)),
    beginWidgetInteractionAt: (screenX, screenY) => {
      const z = Math.min(Math.max(canvas.cameraZoom(), 0.02), 32.0);
      const worldX = canvas.cameraOriginX() + screenX / z;
      const worldY = canvas.cameraOriginY() + screenY / z;
      return parseActiveWidgetSession(
        canvasCall<unknown>(canvas, "begin_widget_interaction_at", { world_x: worldX, world_y: worldY }, null),
      );
    },
    updateWidgetRuntime: (commit) =>
      canvasCall<boolean>(
        canvas,
        "update_widget_runtime",
        {
          node_id: commit.nodeId,
          snapshot_data_url: commit.snapshotDataUrl ?? null,
          error_message: commit.errorMessage ?? null,
        },
        false,
      ),
  };
}
