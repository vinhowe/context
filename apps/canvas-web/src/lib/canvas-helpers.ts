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

export interface InputBindings {
  getBridge: () => CanvasBridge | null;
  getSync: () => CanvasSyncHandle | null;
  getToolMode: () => ToolMode;
  getSpacePanning: () => boolean;
  setSpacePanning: (active: boolean) => void;
  setHoverPos: (pos: { x: number; y: number } | null) => void;
  setDrawingInk: (drawing: boolean) => void;
  onDismissMenu: () => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onCameraMoved: () => void;
  onOverlayChanged: () => void;
  onDragOverlayMoved?: (() => void) | undefined;
  onHoverChanged?: (() => void) | undefined;
  onCommitUi: () => void;
  markDirty: () => void;
  isActive?: (() => boolean) | undefined;
  onScheduleFrame?: (() => void) | undefined;
}

function updateMoveSideEffects(b: InputBindings, packed: Float64Array): void {
  if (packed.length < 4) return;
  const x = packed[packed.length - 4];
  const y = packed[packed.length - 3];
  if (x === undefined || y === undefined) return;
  if (b.getToolMode() === "eraser") b.setHoverPos({ x, y });
  b.getSync()?.sendPresence(x, y, true);
}

function isDrawTool(mode: ToolMode): boolean {
  return mode === "ink" || mode === "highlighter";
}

function buildPointerCallbacks(b: InputBindings) {
  let pendingLinkDown: { x: number; y: number } | null = null;
  return {
    onPointerDown: (ev: PointerDownArgs) => {
      b.onDismissMenu();
      const mode = b.getToolMode();
      const idlePointer = !ev.forcePan && !b.getSpacePanning();
      pendingLinkDown = mode === "select" && idlePointer && ev.mods === 0 ? { x: ev.x, y: ev.y } : null;
      b.setDrawingInk(idlePointer && isDrawTool(mode));
      if (mode === "eraser") b.setHoverPos({ x: ev.x, y: ev.y });
      b.getBridge()?.canvas.pointerDownUnified(ev.x, ev.y, ev.ts, ev.pressure, ev.mods, ev.forcePan);
      b.getSync()?.sendPresence(ev.x, ev.y, true, true);
      b.onOverlayChanged();
      b.markDirty();
    },
    onPointerMoveBatch: (packed: Float64Array, mods: number) => {
      b.getBridge()?.canvas.pointerMoveUnifiedBatch(packed, mods);
      updateMoveSideEffects(b, packed);
      const mode = b.getToolMode();
      if (b.getSpacePanning() || (mode !== "ink" && mode !== "eraser")) {
        if (b.onDragOverlayMoved) b.onDragOverlayMoved();
        else b.onOverlayChanged();
      }
      b.markDirty();
    },
    onPointerUp: (x: number, y: number, ts: number, p: number) => {
      const down = pendingLinkDown;
      pendingLinkDown = null;
      b.setDrawingInk(false);
      b.setHoverPos({ x, y });
      const bridge = b.getBridge();
      bridge?.canvas.pointerUpUnified(x, y, ts, p);
      if (down && Math.hypot(x - down.x, y - down.y) <= 4 && bridge) {
        const hitUrl = bridge.hitTestLinkAt(x, y);
        if (hitUrl) openExternalLink(hitUrl);
      }
      b.getSync()?.sendPresence(x, y, true, true);
      b.onCommitUi();
    },
    onPointerCancel: () => {
      pendingLinkDown = null;
      b.setDrawingInk(false);
      b.getBridge()?.canvas.pointerCancel();
      b.getSync()?.sendPresence(0, 0, false, true);
      b.onOverlayChanged();
      b.markDirty();
    },
  };
}

/** Build the platform input controller forwarding unified pointers straight into Rust. */
export function buildInputController(el: HTMLCanvasElement, b: InputBindings): CanvasInputController {
  return new CanvasInputController(el, {
    onPan: (dx, dy) => {
      b.getBridge()?.canvas.pan(dx, dy);
      b.onCameraMoved();
    },
    onZoom: (ax, ay, factor) => {
      b.getBridge()?.canvas.zoom(ax, ay, factor);
      b.onCameraMoved();
    },
    onKeyDown: b.onKeyDown,
    onKeyUp: b.onKeyUp,
    ...buildPointerCallbacks(b),
    onResetModifiers: () => {
      if (b.getSpacePanning()) {
        b.setSpacePanning(false);
        b.getBridge()?.handleKeyUp("Space", performance.now());
        b.onOverlayChanged();
        b.markDirty();
      }
    },
    onHover: (x, y, mods) => {
      b.setHoverPos({ x, y });
      const bridge = b.getBridge();
      bridge?.canvas.pointerHoverUnified(x, y, mods);
      if (b.onHoverChanged) b.onHoverChanged();
      else b.onOverlayChanged();
      const mode = b.getToolMode();
      if (mode === "ink" || mode === "highlighter" || mode === "eraser" || bridge?.canvas.needsRedraw()) b.markDirty();
    },
    onHoverEnd: (enteredWidgetOverlay) => {
      b.setHoverPos(null);
      const bridge = b.getBridge();
      if (!enteredWidgetOverlay) {
        bridge?.canvas.clearHover();
        if (b.onHoverChanged) b.onHoverChanged();
        else b.onOverlayChanged();
      }
      b.markDirty();
    },
    isActive: b.isActive,
    onScheduleFrame: b.onScheduleFrame,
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

interface RenderFrameArgs {
  el: HTMLCanvasElement;
  viewportSize?: { width: number; height: number } | undefined;
  profiler?: CanvasFrameProfiler | undefined;
  frameStartMs?: number | undefined;
  bridge: CanvasBridge;
  renderer: SurfaceRenderer;
  isDark: boolean;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  hideReticle: boolean;
}

function renderCanvasFrame(args: RenderFrameArgs): void {
  const tStart = args.frameStartMs ?? performance.now();
  const reticle = computeHoverReticle({
    bridge: args.bridge,
    hoverPos: args.hoverPos,
    toolMode: args.toolMode,
    toolPrefs: args.toolPrefs,
    isDark: args.isDark,
    hidden: args.hideReticle,
  });
  const viewportW = args.viewportSize && args.viewportSize.width > 0 ? args.viewportSize.width : args.el.clientWidth;
  const viewportH = args.viewportSize && args.viewportSize.height > 0 ? args.viewportSize.height : args.el.clientHeight;
  const view = args.bridge.readFrameView({
    viewportW,
    viewportH,
    dpr: window.devicePixelRatio || 1,
    isDark: args.isDark,
    reticle,
  });
  const tAfterWasm = performance.now();
  args.renderer.render(view);
  const tEnd = performance.now();
  args.profiler?.record({
    nowMs: tEnd,
    wasmPrepMs: tAfterWasm - tStart,
    gpuRenderMs: tEnd - tAfterWasm,
    cpuMs: tEnd - tStart,
    zoom: view.zoom,
    renderPhase: args.renderer.lastSlowRenderPhase?.(),
  });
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

interface StepFrameArgs {
  el: HTMLCanvasElement;
  viewportSize?: { width: number; height: number } | undefined;
  profiler?: CanvasFrameProfiler | undefined;
  frameStartMs?: number | undefined;
  dtSecs: number;
  isDark: boolean;
  dirty: boolean;
  bridge: CanvasBridge | null;
  renderer: SurfaceRenderer | null;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  hideReticle: boolean;
  onPeers: (peers: PeerCursor[]) => void;
  onOverlayChanged?: (() => void) | undefined;
}

function isPostRenderActive(step: number, bridge: CanvasBridge): boolean {
  return step !== 0 || bridge.canvas.needsRedraw() || bridge.canvas.stepPresence(0) !== 0;
}

/** Step presence interpolation and render one dirty canvas frame; returns remaining dirty & active-presence flags. */
export function stepCanvasFrame(args: StepFrameArgs): { dirty: boolean; presenceActive: boolean } {
  if (!args.bridge) return { dirty: args.dirty, presenceActive: false };
  const step = args.bridge.canvas.stepPresence(args.dtSecs);
  const engineRedraw = args.bridge.canvas.takeNeedsRedraw();
  if ((step & 1) !== 0) args.onPeers(args.bridge.readRemotePeers());
  if ((step & 2) !== 0 || engineRedraw) args.onOverlayChanged?.();
  let dirty = args.dirty || (step & 2) !== 0 || engineRedraw;
  if (!dirty || !args.renderer) return { dirty, presenceActive: step !== 0 };
  dirty = false;
  renderCanvasFrame({ ...args, bridge: args.bridge, renderer: args.renderer });
  return { dirty, presenceActive: isPostRenderActive(step, args.bridge) };
}
