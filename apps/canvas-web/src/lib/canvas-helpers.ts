import { oklchToLinearRgba } from "#lib/color";
import { createCanvas2dRenderer } from "#lib/gpu/canvas2d-renderer";
import type { HoverReticle, SurfaceRenderer } from "#lib/gpu/types";
import { tryCreateWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
import { CanvasInputController, type RawKeyEvent, type ToolMode } from "#lib/input";
import { loadUserPrefsJson } from "#lib/prefs-sync";
import { CanvasSyncTransport, type SyncStatus } from "#lib/sync";
import { type CanvasBridge, createCanvasBridge, DEFAULT_TOOL_PREFS, type ToolPrefsSnapshot } from "#lib/wasm/bridge";

export interface InputBindings {
  getBridge: () => CanvasBridge | null;
  getSync: () => CanvasSyncTransport | null;
  getToolMode: () => ToolMode;
  getSpacePanning: () => boolean;
  setSpacePanning: (active: boolean) => void;
  setHoverPos: (pos: { x: number; y: number } | null) => void;
  setDrawingInk: (drawing: boolean) => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onCameraMoved: () => void;
  onSelectChanged: () => void;
  onCommitUi: () => void;
  markDirty: () => void;
}

function sendInkMovePresence(b: InputBindings, packed: Float64Array): void {
  if (b.getToolMode() !== "ink" || packed.length < 4) return;
  const x = packed[packed.length - 4];
  const y = packed[packed.length - 3];
  if (x !== undefined && y !== undefined) b.getSync()?.sendPresence(x, y, true);
}

function buildInkCallbacks(b: InputBindings) {
  return {
    onPointerDown: (x: number, y: number, ts: number, p: number) => {
      const drawing = b.getToolMode() === "ink";
      b.setDrawingInk(drawing);
      if (b.getToolMode() === "eraser") b.setHoverPos({ x, y });
      b.getBridge()?.canvas.pointerDown(x, y, ts, p);
      if (drawing) b.getSync()?.sendPresence(x, y, true, true);
      b.markDirty();
    },
    onPointerMoveBatch: (packed: Float64Array) => {
      b.getBridge()?.canvas.pointerMoveBatch(packed);
      sendInkMovePresence(b, packed);
      b.markDirty();
    },
    onPointerUp: (x: number, y: number, ts: number, p: number) => {
      b.setDrawingInk(false);
      b.setHoverPos({ x, y });
      b.getBridge()?.canvas.pointerUp(x, y, ts, p);
      b.onCommitUi();
    },
    onPointerCancel: () => {
      b.setDrawingInk(false);
      b.getBridge()?.canvas.pointerCancel();
      b.getSync()?.flushOutbox();
      b.markDirty();
    },
  };
}

/** Build the platform input controller bound to the WASM engine and sync transport. */
export function buildInputController(el: HTMLCanvasElement, b: InputBindings): CanvasInputController {
  return new CanvasInputController(el, {
    getToolMode: b.getToolMode,
    isSpacePanning: b.getSpacePanning,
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
    onSelectPointerDown: (x, y, shift) => {
      b.getBridge()?.canvas.selectPointerDown(x, y, shift);
      b.onSelectChanged();
      b.markDirty();
    },
    onSelectPointerMove: (x, y, shift) => {
      b.getBridge()?.canvas.selectPointerMove(x, y, shift);
      b.onSelectChanged();
      b.markDirty();
    },
    onSelectPointerUp: (x, y) => {
      b.getBridge()?.canvas.selectPointerUp(x, y);
      b.onCommitUi();
    },
    ...buildInkCallbacks(b),
    onResetModifiers: () => {
      if (b.getSpacePanning()) {
        b.setSpacePanning(false);
        b.getBridge()?.handleKeyUp("Space", performance.now());
        b.markDirty();
      }
    },
    onHover: (x, y) => {
      b.setHoverPos({ x, y });
      b.getSync()?.sendPresence(x, y, true);
      const mode = b.getToolMode();
      if (mode === "select" || mode === "text") {
        b.getBridge()?.canvas.updateHoverScreen(x, y);
        b.onSelectChanged();
      } else if (mode === "ink" || mode === "eraser") {
        b.markDirty();
      }
    },
    onHoverEnd: () => {
      b.setHoverPos(null);
      b.getSync()?.sendPresence(0, 0, false);
      b.markDirty();
    },
  });
}

interface ReticleContext {
  bridge: CanvasBridge | null;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  hidden: boolean;
}

/** Compute the active hover reticle geometry & linear color from current tool state. */
function computeHoverReticle(ctx: ReticleContext): HoverReticle | null {
  if (ctx.hidden || !ctx.hoverPos || !ctx.bridge) return null;
  if (ctx.toolMode !== "ink" && ctx.toolMode !== "eraser") return null;
  const col = ctx.toolPrefs.color_presets[ctx.toolPrefs.active_color_index] ?? DEFAULT_TOOL_PREFS.color_presets[0];
  const lin = col ? oklchToLinearRgba(col) : { r: 0.25, g: 0.45, b: 0.95, a: 1 };
  const isPen = ctx.toolMode === "ink";
  const radius = isPen
    ? Math.max(ctx.bridge.canvas.activePenWidth() * 0.45 * ctx.bridge.canvas.cameraZoom(), 2)
    : Math.max(ctx.bridge.canvas.activeEraserRadius(), 4);
  return { x: ctx.hoverPos.x, y: ctx.hoverPos.y, radius, kind: isPen ? "pen" : "eraser", ...lin };
}

const VALID_TOOL_MODES = new Set<ToolMode>(["select", "hand", "text", "ink", "eraser"]);

/** Validate a WASM tool mode string against the known `ToolMode` union. */
export function parseToolMode(raw: string): ToolMode | null {
  return VALID_TOOL_MODES.has(raw as ToolMode) ? (raw as ToolMode) : null;
}

/** Map active tool & Rust-projected selection hover cursor to a Tailwind/CSS cursor value. */
export function resolveCanvasCursor(spacePanning: boolean, toolMode: ToolMode, hoverCursor: string): string {
  if (spacePanning || toolMode === "hand") return "grab";
  if (toolMode === "ink" || toolMode === "eraser") return "none";
  if (toolMode === "text") return "text";
  return hoverCursor || "default";
}

interface RenderFrameArgs {
  el: HTMLCanvasElement;
  bridge: CanvasBridge;
  renderer: SurfaceRenderer;
  isDark: boolean;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  hideReticle: boolean;
}

/** Read a zero-copy GPU frame view from WASM and render it onto the active surface. */
export function renderCanvasFrame(args: RenderFrameArgs): void {
  const reticle = computeHoverReticle({
    bridge: args.bridge,
    hoverPos: args.hoverPos,
    toolMode: args.toolMode,
    toolPrefs: args.toolPrefs,
    hidden: args.hideReticle,
  });
  const view = args.bridge.readFrameView({
    viewportW: args.el.clientWidth,
    viewportH: args.el.clientHeight,
    dpr: window.devicePixelRatio || 1,
    isDark: args.isDark,
    reticle,
  });
  args.renderer.render(view);
}

interface BootedSession {
  bridge: CanvasBridge;
  renderer: SurfaceRenderer;
  sync: CanvasSyncTransport;
}

interface BootOptions {
  el: HTMLCanvasElement;
  toolMode: ToolMode;
  signal: AbortSignal;
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
}

/** Boot WASM engine, WebGPU/Canvas2D renderer, user prefs, and WebSocket sync transport. */
export async function bootCanvasSession(opts: BootOptions): Promise<BootedSession | null> {
  const boardId = new URLSearchParams(window.location.search).get("board") ?? "home";
  const [bridge, gpuRenderer, savedPrefs] = await Promise.all([
    createCanvasBridge(boardId),
    tryCreateWebGpuRenderer(opts.el),
    loadUserPrefsJson(),
  ]);
  if (opts.signal.aborted) {
    bridge.dispose();
    gpuRenderer?.dispose();
    return null;
  }
  if (savedPrefs) bridge.canvas.applyToolPrefsJson(savedPrefs);
  const renderer = gpuRenderer ?? createCanvas2dRenderer(opts.el);
  bridge.canvas.setToolMode(opts.toolMode);
  const sync = new CanvasSyncTransport(bridge, boardId, {
    onStatusChange: opts.onStatusChange,
    onRemoteUpdate: opts.onRemoteUpdate,
  });
  sync.start();
  return { bridge, renderer, sync };
}

/** Trigger a browser download of the Flight Recorder JSON trace. */
export function downloadFlightTrace(bridge: CanvasBridge | null): void {
  if (!bridge) return;
  const json = bridge.canvas.exportFlightTraceJson();
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `flight-trace-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export interface KeyActionCallbacks {
  getBridge: () => CanvasBridge | null;
  togglePalette: () => void;
  setSpacePanning: (active: boolean) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

/** Route normalized key-down / key-up events through Rust's unified keymap. */
export function createKeyHandlers(cb: KeyActionCallbacks): {
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
} {
  return {
    onKeyDown: (ev) => {
      const bridge = cb.getBridge();
      if (!bridge) return false;
      const out = bridge.handleKeyDown(ev);
      if (out.effect === "open_palette") {
        cb.togglePalette();
        return true;
      }
      if (out.effect === "export_trace") {
        downloadFlightTrace(bridge);
        return true;
      }
      if (out.space_pan !== null) {
        cb.setSpacePanning(out.space_pan);
        cb.markDirty();
        return true;
      }
      if (out.handled) {
        cb.syncUiSlice();
        cb.markDirty();
      }
      return out.handled;
    },
    onKeyUp: (code, nowMs) => {
      const bridge = cb.getBridge();
      if (!bridge) return;
      const out = bridge.handleKeyUp(code, nowMs);
      if (out.space_pan !== null) {
        cb.setSpacePanning(out.space_pan);
        cb.markDirty();
      } else if (out.handled) {
        cb.syncUiSlice();
        cb.markDirty();
      }
    },
  };
}
