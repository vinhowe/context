import { oklchToLinearRgba } from "#lib/color";
import { createCanvas2dRenderer } from "#lib/gpu/canvas2d-renderer";
import type { HoverReticle, SurfaceRenderer } from "#lib/gpu/types";
import { tryCreateWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
import { type GuestAuthError, type ResolvedBootSession, resolveBootSession } from "#lib/guest";
import { CanvasInputController, type PointerDownArgs, type RawKeyEvent, type ToolMode } from "#lib/input";
import { loadUserPrefsJson, setGuestSessionMode } from "#lib/prefs-sync";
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
  onDismissMenu: () => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onCameraMoved: () => void;
  onOverlayChanged: () => void;
  onCommitUi: () => void;
  markDirty: () => void;
}

function updateMoveSideEffects(b: InputBindings, packed: Float64Array): void {
  if (packed.length < 4) return;
  const x = packed[packed.length - 4];
  const y = packed[packed.length - 3];
  if (x === undefined || y === undefined) return;
  const mode = b.getToolMode();
  if (mode === "eraser") b.setHoverPos({ x, y });
  if (mode === "ink") b.getSync()?.sendPresence(x, y, true);
}

function buildPointerCallbacks(b: InputBindings) {
  return {
    onPointerDown: (ev: PointerDownArgs) => {
      b.onDismissMenu();
      const mode = b.getToolMode();
      const drawing = !ev.forcePan && !b.getSpacePanning() && mode === "ink";
      b.setDrawingInk(drawing);
      if (mode === "eraser") b.setHoverPos({ x: ev.x, y: ev.y });
      b.getBridge()?.canvas.pointerDownUnified(ev.x, ev.y, ev.ts, ev.pressure, ev.shift, ev.forcePan);
      if (drawing) b.getSync()?.sendPresence(ev.x, ev.y, true, true);
      b.onOverlayChanged();
      b.markDirty();
    },
    onPointerMoveBatch: (packed: Float64Array, shift: boolean) => {
      b.getBridge()?.canvas.pointerMoveUnifiedBatch(packed, shift);
      updateMoveSideEffects(b, packed);
      b.onOverlayChanged();
      b.markDirty();
    },
    onPointerUp: (x: number, y: number, ts: number, p: number) => {
      b.setDrawingInk(false);
      b.setHoverPos({ x, y });
      b.getBridge()?.canvas.pointerUpUnified(x, y, ts, p);
      b.onCommitUi();
    },
    onPointerCancel: () => {
      b.setDrawingInk(false);
      b.getBridge()?.canvas.pointerCancel();
      b.getSync()?.flushOutbox();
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
    onHover: (x, y) => {
      b.setHoverPos({ x, y });
      b.getSync()?.sendPresence(x, y, true);
      b.getBridge()?.canvas.pointerHoverUnified(x, y);
      b.onOverlayChanged();
      const mode = b.getToolMode();
      if (mode === "ink" || mode === "eraser") b.markDirty();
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

/** Map active tool & Rust-projected selection hover cursor to a CSS cursor value. */
export function resolveCanvasCursor(spacePanning: boolean, toolMode: ToolMode, hoverCursor: string): string {
  if (!spacePanning && (toolMode === "ink" || toolMode === "eraser")) return "none";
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

export interface BootedSession {
  bridge: CanvasBridge;
  renderer: SurfaceRenderer;
  sync: CanvasSyncTransport;
  boot: ResolvedBootSession;
}

interface BootOptions {
  el: HTMLCanvasElement;
  toolMode: ToolMode;
  signal: AbortSignal;
  onSessionResolved: (boot: ResolvedBootSession) => void;
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onRemoteUpdate: () => void;
  onAuthError: (reason: GuestAuthError) => void;
}

/** Resolve guest/owner session, then boot WASM engine, renderer, prefs, and WebSocket sync. */
export async function bootCanvasSession(opts: BootOptions): Promise<BootedSession | null> {
  const boot = await resolveBootSession();
  opts.onSessionResolved(boot);
  setGuestSessionMode(boot.isGuest);
  if (boot.guestError) return null;
  const [bridge, gpuRenderer, savedPrefs] = await Promise.all([
    createCanvasBridge(boot.boardId),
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
  bridge.canvas.setToolMode(boot.readOnly ? "hand" : opts.toolMode);
  const sync = new CanvasSyncTransport(
    bridge,
    boot.boardId,
    {
      onStatusChange: opts.onStatusChange,
      onRemoteUpdate: opts.onRemoteUpdate,
      onAuthError: opts.onAuthError,
    },
    { isGuest: boot.isGuest, displayName: boot.nickname },
  );
  sync.start();
  return { bridge, renderer, sync, boot };
}

interface LoopHooks {
  signal: AbortSignal;
  input: CanvasInputController;
  onDirty: () => void;
  onStep: (dtSecs: number, isDark: boolean) => void;
}

/** Drive the canvas animation frame loop, dark-mode listener, and resize listener. */
export function createCanvasRafLoop(hooks: LoopHooks): { start: () => void; stop: () => void } {
  const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");
  mediaDark.addEventListener("change", hooks.onDirty);
  window.addEventListener("resize", hooks.onDirty);
  let rafId = 0;
  let lastTickMs = performance.now();
  const tick = (nowMs: number): void => {
    if (hooks.signal.aborted) return;
    const dtSecs = Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), 0.1);
    lastTickMs = nowMs;
    if (hooks.input.flushFrame(nowMs)) hooks.onDirty();
    hooks.onStep(dtSecs, mediaDark.matches);
    rafId = requestAnimationFrame(tick);
  };
  return {
    start: () => {
      rafId = requestAnimationFrame(tick);
    },
    stop: () => {
      cancelAnimationFrame(rafId);
      mediaDark.removeEventListener("change", hooks.onDirty);
      window.removeEventListener("resize", hooks.onDirty);
    },
  };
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
  isReadOnly?: () => boolean;
  togglePalette: () => void;
  setSpacePanning: (active: boolean) => void;
  syncUiSlice: () => void;
  markDirty: () => void;
}

const READ_ONLY_SAFE_KEYS = new Set(["Space", "Equal", "Minus", "Digit0", "KeyK", "Slash", "KeyH"]);

/** Route normalized key-down / key-up events through Rust's unified keymap. */
export function createKeyHandlers(cb: KeyActionCallbacks): {
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
} {
  return {
    onKeyDown: (ev) => {
      const bridge = cb.getBridge();
      if (!bridge) return false;
      if (cb.isReadOnly?.() && !READ_ONLY_SAFE_KEYS.has(ev.code)) return false;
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
        cb.syncUiSlice();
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
        cb.syncUiSlice();
        cb.markDirty();
      } else if (out.handled) {
        cb.syncUiSlice();
        cb.markDirty();
      }
    },
  };
}
