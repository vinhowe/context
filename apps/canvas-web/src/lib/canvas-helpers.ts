import type { CanvasFrameProfiler } from "#lib/canvas-perf";
import type { BoardSessionDeps } from "#lib/board-session";
import { createBoard, listBoards, listFolders } from "#lib/boards-api";
import { adaptOklchForTheme, oklchToLinearRgba } from "#lib/color";
import { openExternalLink } from "#lib/favicon-loader";
import { createVirtualStressSync, isVirtualStressBoard } from "#lib/dev-stress-board";
import type { ImagePassOptions } from "#lib/gpu/image-pass";
import type { HoverReticle, SurfaceRenderer } from "#lib/gpu/types";
import { createWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
import { resolveBootSession } from "#lib/guest";
import { CanvasInputController, type PointerDownArgs, type RawKeyEvent, type ToolMode } from "#lib/input";
import { loadUserPrefsJson, setGuestSessionMode } from "#lib/prefs-sync";
import { formatCanvasCursor, isCoarsePrimaryPointer, observePrimaryInputCoarse } from "#lib/selection-overlay";
import { type CanvasSyncHandle, CanvasSyncTransport } from "#lib/sync";
import {
  type CanvasBridge,
  canvasCallVoid,
  createCanvasBridge,
  DEFAULT_TOOL_PREFS,
  type PeerCursor,
  type ToolPrefsSnapshot,
} from "#lib/wasm/bridge";

export interface CanvasInputSession {
  readonly bridge: CanvasBridge | null;
  readonly syncTransport: CanvasSyncHandle | null;
  readonly toolMode: ToolMode;
  readonly active: boolean;
  spacePanning: boolean;
  hoverPos: { x: number; y: number } | null;
  isDrawingInk: boolean;
  readonly closeContextMenu: () => void;
  readonly onKeyDown: (ev: RawKeyEvent) => boolean;
  readonly onKeyUp: (code: string, nowMs: number) => void;
  readonly refreshOverlayProjection: () => void;
  readonly commitAndDirty: () => void;
}

export interface CanvasInputHooks {
  readonly onCameraMoved: () => void;
  readonly onDragOverlayMoved: () => void;
  readonly onHoverChanged: () => void;
  readonly markDirty: () => void;
  readonly onScheduleFrame: () => void;
}

function isDrawTool(mode: ToolMode): boolean {
  return mode === "ink" || mode === "highlighter";
}

/** Build the platform input controller forwarding unified pointers straight into Rust. */
export function buildInputController(
  el: HTMLCanvasElement,
  s: CanvasInputSession,
  hooks: CanvasInputHooks,
): CanvasInputController {
  let pendingLinkDown: { x: number; y: number } | null = null;
  return new CanvasInputController(el, {
    onPan: (dx, dy) => {
      s.bridge?.canvas.pan(dx, dy);
      hooks.onCameraMoved();
    },
    onZoom: (ax, ay, factor) => {
      s.bridge?.canvas.zoom(ax, ay, factor);
      hooks.onCameraMoved();
    },
    onKeyDown: s.onKeyDown,
    onKeyUp: s.onKeyUp,
    onPointerDown: (ev: PointerDownArgs) => {
      s.closeContextMenu();
      const mode = s.toolMode;
      const idlePointer = !ev.forcePan && !s.spacePanning;
      pendingLinkDown = mode === "select" && idlePointer && ev.mods === 0 ? { x: ev.x, y: ev.y } : null;
      s.isDrawingInk = idlePointer && isDrawTool(mode);
      if (mode === "eraser") s.hoverPos = { x: ev.x, y: ev.y };
      s.bridge?.canvas.pointerDownUnified(ev.x, ev.y, ev.ts, ev.pressure, ev.mods, ev.forcePan);
      s.syncTransport?.sendPresence(ev.x, ev.y, true, true);
      s.refreshOverlayProjection();
      hooks.markDirty();
    },
    onPointerMoveBatch: (packed: Float64Array, mods: number) => {
      s.bridge?.canvas.pointerMoveUnifiedBatch(packed, mods);
      if (packed.length >= 4) {
        const x = packed[packed.length - 4];
        const y = packed[packed.length - 3];
        if (x !== undefined && y !== undefined) {
          if (s.toolMode === "eraser") s.hoverPos = { x, y };
          s.syncTransport?.sendPresence(x, y, true);
        }
      }
      if (s.spacePanning || (s.toolMode !== "ink" && s.toolMode !== "eraser")) hooks.onDragOverlayMoved();
      hooks.markDirty();
    },
    onPointerUp: (x: number, y: number, ts: number, p: number) => {
      const down = pendingLinkDown;
      pendingLinkDown = null;
      s.isDrawingInk = false;
      s.hoverPos = { x, y };
      s.bridge?.canvas.pointerUpUnified(x, y, ts, p);
      if (down && Math.hypot(x - down.x, y - down.y) <= 4 && s.bridge) {
        const hitUrl = s.bridge.hitTestLinkAt(x, y);
        if (hitUrl) openExternalLink(hitUrl);
      }
      s.syncTransport?.sendPresence(x, y, true, true);
      s.commitAndDirty();
    },
    onPointerCancel: () => {
      pendingLinkDown = null;
      s.isDrawingInk = false;
      s.bridge?.canvas.pointerCancel();
      s.syncTransport?.sendPresence(0, 0, false, true);
      s.refreshOverlayProjection();
      hooks.markDirty();
    },
    onResetModifiers: () => {
      if (!s.spacePanning) return;
      s.spacePanning = false;
      s.bridge?.handleKeyUp("Space", performance.now());
      s.refreshOverlayProjection();
      hooks.markDirty();
    },
    onHover: (x, y, mods) => {
      s.hoverPos = { x, y };
      s.bridge?.canvas.pointerHoverUnified(x, y, mods);
      hooks.onHoverChanged();
      if (
        s.toolMode === "ink" ||
        s.toolMode === "highlighter" ||
        s.toolMode === "eraser" ||
        s.bridge?.canvas.needsRedraw()
      ) {
        hooks.markDirty();
      }
    },
    onHoverEnd: (enteredWidgetOverlay) => {
      s.hoverPos = null;
      if (!enteredWidgetOverlay) {
        s.bridge?.canvas.clearHover();
        hooks.onHoverChanged();
      }
      hooks.markDirty();
    },
    isActive: () => s.active,
    onScheduleFrame: hooks.onScheduleFrame,
  });
}

interface ReticleContext {
  bridge: CanvasBridge | null;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  isDark: boolean;
  hidden: boolean;
}

function activeDrawReticleRadius(ctx: ReticleContext, bridge: CanvasBridge): number {
  if (!isDrawTool(ctx.toolMode)) return Math.max(bridge.canvas.activeEraserRadius(), 4);
  const hlWidth =
    (ctx.toolPrefs.highlighter_presets ?? [16, 24, 40])[ctx.toolPrefs.active_highlighter_preset ?? 1] ?? 24;
  const width = ctx.toolMode === "highlighter" ? hlWidth : bridge.canvas.activePenWidth();
  return Math.max(width * 0.45 * bridge.canvas.cameraZoom(), 2);
}

function computeHoverReticle(ctx: ReticleContext): HoverReticle | null {
  if (ctx.hidden || !ctx.hoverPos || !ctx.bridge) return null;
  const isDraw = isDrawTool(ctx.toolMode);
  if (!isDraw && ctx.toolMode !== "eraser") return null;
  const col = ctx.toolPrefs.color_presets[ctx.toolPrefs.active_color_index] ?? DEFAULT_TOOL_PREFS.color_presets[0];
  const lin = col ? oklchToLinearRgba(adaptOklchForTheme(col, ctx.isDark)) : { r: 0.25, g: 0.45, b: 0.95, a: 1 };
  const radius = activeDrawReticleRadius(ctx, ctx.bridge);
  const a = ctx.toolMode === "highlighter" ? 0.55 : lin.a;
  return { x: ctx.hoverPos.x, y: ctx.hoverPos.y, radius, kind: isDraw ? "pen" : "eraser", ...lin, a };
}

const VALID_TOOL_MODES = new Set<ToolMode>([
  "select",
  "hand",
  "text",
  "card",
  "ink",
  "highlighter",
  "eraser",
  "lasso",
  "section",
  "connector",
]);

/** Validate a WASM tool mode string against the known `ToolMode` union. */
export function parseToolMode(raw: string): ToolMode | null {
  return VALID_TOOL_MODES.has(raw as ToolMode) ? (raw as ToolMode) : null;
}

/** Map active tool & Rust-projected selection hover cursor to a CSS cursor value. */
export function resolveCanvasCursor(spacePanning: boolean, toolMode: ToolMode, hoverCursor: string): string {
  if (!spacePanning && (toolMode === "ink" || toolMode === "highlighter" || toolMode === "eraser")) return "none";
  return formatCanvasCursor(hoverCursor);
}

/** Build browser runtime dependencies for `createBoardSessionManager`. */
export function createBrowserBoardDeps(
  mediaOptions?: ImagePassOptions,
  onFontsUpdated?: () => void,
): BoardSessionDeps<CanvasBridge, SurfaceRenderer, CanvasSyncHandle> {
  return {
    resolveSession: resolveBootSession,
    setGuestMode: setGuestSessionMode,
    createRenderer: (el) => createWebGpuRenderer(el, mediaOptions),
    createBridge: async (boardId) => {
      const bridge = await createCanvasBridge(boardId, onFontsUpdated ? { onFontsUpdated } : undefined);
      canvasCallVoid(bridge.canvas, "set_primary_input_coarse", { coarse: isCoarsePrimaryPointer() });
      return bridge;
    },
    loadPrefs: loadUserPrefsJson,
    createSync: (bridge, boardId, callbacks, opts) =>
      isVirtualStressBoard(boardId)
        ? createVirtualStressSync(bridge, callbacks, { boardId, blobCache: mediaOptions?.blobCache })
        : new CanvasSyncTransport(bridge, boardId, callbacks, opts),
    listBoards,
    listFolders,
    createBoard: (input) => createBoard(input ?? {}),
  };
}

/** Observe primary pointer modality changes (mouse/trackpad vs touch) and forward to the active bridge. */
export function watchPrimaryPointerModality(getBridge: () => CanvasBridge | null, onChange: () => void): () => void {
  return observePrimaryInputCoarse((coarse) => {
    const b = getBridge();
    if (b) canvasCallVoid(b.canvas, "set_primary_input_coarse", { coarse });
    onChange();
  });
}

export interface StepFrameSession {
  readonly bridge: CanvasBridge | null;
  readonly renderer: SurfaceRenderer | null;
  hoverPos: { x: number; y: number } | null;
  readonly toolMode: ToolMode;
  readonly toolPrefs: ToolPrefsSnapshot;
  readonly hideReticle: boolean;
  dirty: boolean;
  readonly setPeers: (peers: PeerCursor[]) => void;
  readonly refreshOverlayProjection: () => void;
}

/** Step presence interpolation and render one dirty canvas frame; returns remaining dirty & active-presence flags. */
export function stepCanvasFrame(
  el: HTMLCanvasElement,
  session: StepFrameSession,
  frame: {
    dtSecs: number;
    isDark: boolean;
    frameStartMs?: number | undefined;
    viewportSize?: { width: number; height: number } | undefined;
    profiler?: CanvasFrameProfiler | undefined;
  },
): { dirty: boolean; presenceActive: boolean } {
  const { bridge, renderer } = session;
  if (!bridge) return { dirty: session.dirty, presenceActive: false };
  const step = bridge.canvas.stepPresence(frame.dtSecs);
  const engineRedraw = bridge.canvas.takeNeedsRedraw();
  if ((step & 1) !== 0) session.setPeers(bridge.readRemotePeers());
  if ((step & 2) !== 0 || engineRedraw) session.refreshOverlayProjection();
  let dirty = session.dirty || (step & 2) !== 0 || engineRedraw;
  if (!dirty || !renderer) return { dirty, presenceActive: step !== 0 };
  dirty = false;
  const tStart = frame.frameStartMs ?? performance.now();
  const reticle = computeHoverReticle({
    bridge,
    hoverPos: session.hoverPos,
    toolMode: session.toolMode,
    toolPrefs: session.toolPrefs,
    isDark: frame.isDark,
    hidden: session.hideReticle,
  });
  const viewportW = frame.viewportSize && frame.viewportSize.width > 0 ? frame.viewportSize.width : el.clientWidth;
  const viewportH = frame.viewportSize && frame.viewportSize.height > 0 ? frame.viewportSize.height : el.clientHeight;
  const view = bridge.readFrameView({
    viewportW,
    viewportH,
    dpr: window.devicePixelRatio || 1,
    isDark: frame.isDark,
    reticle,
  });
  const tAfterWasm = performance.now();
  renderer.render(view);
  const tEnd = performance.now();
  frame.profiler?.record({
    nowMs: tEnd,
    wasmPrepMs: tAfterWasm - tStart,
    gpuRenderMs: tEnd - tAfterWasm,
    cpuMs: tEnd - tStart,
    zoom: view.zoom,
    renderPhase: renderer.lastSlowRenderPhase?.(),
  });
  return {
    dirty,
    presenceActive: step !== 0 || bridge.canvas.needsRedraw() || bridge.canvas.stepPresence(0) !== 0,
  };
}
