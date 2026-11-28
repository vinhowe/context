import { bootCanvasSession, buildInputController, createCanvasRafLoop, stepCanvasFrame } from "#lib/canvas-helpers";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { GuestAuthError, ResolvedBootSession } from "#lib/guest";
import type { RawKeyEvent, ToolMode } from "#lib/input";
import type { CanvasSyncTransport, SyncStatus } from "#lib/sync";
import type { CanvasBridge, PeerCursor, ToolPrefsSnapshot } from "#lib/wasm/bridge";

export interface CanvasRuntimeHost {
  getBridge: () => CanvasBridge | null;
  getRenderer: () => SurfaceRenderer | null;
  getSync: () => CanvasSyncTransport | null;
  getToolMode: () => ToolMode;
  getSpacePanning: () => boolean;
  setSpacePanning: (active: boolean) => void;
  getHoverPos: () => { x: number; y: number } | null;
  setHoverPos: (pos: { x: number; y: number } | null) => void;
  getHideReticle: () => boolean;
  setDrawingInk: (drawing: boolean) => void;
  getDirty: () => boolean;
  setDirty: (dirty: boolean) => void;
  getToolPrefs: () => ToolPrefsSnapshot;
  onSessionResolved: (boot: ResolvedBootSession) => void;
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onAuthError: (reason: GuestAuthError) => void;
  onPeers: (peers: PeerCursor[]) => void;
  onSessionReady: (session: { bridge: CanvasBridge; renderer: SurfaceRenderer; sync: CanvasSyncTransport }) => void;
  onDisposeSession: () => void;
  onDismissMenu: () => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onCameraMoved: () => void;
  onOverlayChanged: () => void;
  onCommitUi: () => void;
}

function stepHostFrame(
  el: HTMLCanvasElement,
  frame: { dtSecs: number; isDark: boolean },
  host: CanvasRuntimeHost,
): void {
  const remaining = stepCanvasFrame({
    el,
    dtSecs: frame.dtSecs,
    isDark: frame.isDark,
    dirty: host.getDirty(),
    bridge: host.getBridge(),
    renderer: host.getRenderer(),
    hoverPos: host.getHoverPos(),
    toolMode: host.getToolMode(),
    toolPrefs: host.getToolPrefs(),
    hideReticle: host.getHideReticle(),
    onPeers: host.onPeers,
  });
  host.setDirty(remaining);
}

/** Attach canvas input, RAF render loop, and async WASM/WebGPU/sync boot; returns unmount cleanup. */
export function mountCanvasRuntime(el: HTMLCanvasElement, host: CanvasRuntimeHost): () => void {
  const abort = new AbortController();
  const markDirty = (): void => host.setDirty(true);
  const input = buildInputController(el, {
    getBridge: host.getBridge,
    getSync: host.getSync,
    getToolMode: host.getToolMode,
    getSpacePanning: host.getSpacePanning,
    setSpacePanning: host.setSpacePanning,
    setHoverPos: host.setHoverPos,
    setDrawingInk: host.setDrawingInk,
    onDismissMenu: host.onDismissMenu,
    onKeyDown: host.onKeyDown,
    onKeyUp: host.onKeyUp,
    onCameraMoved: host.onCameraMoved,
    onOverlayChanged: host.onOverlayChanged,
    onCommitUi: host.onCommitUi,
    markDirty,
  });
  input.attach();
  const loop = createCanvasRafLoop({
    signal: abort.signal,
    input,
    onDirty: markDirty,
    onStep: (dtSecs, isDark) => stepHostFrame(el, { dtSecs, isDark }, host),
  });
  void bootCanvasSession({
    el,
    toolMode: host.getToolMode(),
    signal: abort.signal,
    onSessionResolved: host.onSessionResolved,
    onStatusChange: host.onStatusChange,
    onRemoteUpdate: host.onCommitUi,
    onAuthError: host.onAuthError,
  }).then((session) => {
    if (!session) return;
    host.onSessionReady(session);
    loop.start();
  });
  return () => {
    abort.abort();
    loop.stop();
    input.detach();
    host.onDisposeSession();
  };
}
