import { type BoardSessionManager, createBoardSessionManager } from "#lib/board-session";
import type { BoardSummary, FolderSummary } from "#lib/boards-api";
import {
  buildInputController,
  createBrowserBoardDeps,
  createCanvasRafLoop,
  stepCanvasFrame,
} from "#lib/canvas-helpers";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { ResolvedBootSession } from "#lib/guest";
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
  onResourcesChanged: (res: {
    bridge: CanvasBridge | null;
    renderer: SurfaceRenderer | null;
    sync: CanvasSyncTransport | null;
  }) => void;
  onBoardReady: () => void;
  onMetadataChanged: (meta: { boards: BoardSummary[]; folders: FolderSummary[]; currentTitle: string }) => void;
  onStatusChange: (status: SyncStatus, pending: number) => void;
  onBoardDeletedNotice: (fallbackTitle: string) => void;
  onPeers: (peers: PeerCursor[]) => void;
  onSessionManagerReady: (mgr: BoardSessionManager | null) => void;
  onResetOverlays: () => void;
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

/** Attach canvas input, RAF render loop, and multi-board session manager; returns unmount cleanup. */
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
  const mgr = createBoardSessionManager(createBrowserBoardDeps(), {
    getToolMode: host.getToolMode,
    onSessionResolved: host.onSessionResolved,
    onResourcesChanged: host.onResourcesChanged,
    onBoardReady: host.onBoardReady,
    onMetadataChanged: host.onMetadataChanged,
    onStatusChange: host.onStatusChange,
    onRemoteUpdate: host.onCommitUi,
    onBoardDeletedNotice: host.onBoardDeletedNotice,
    resetOverlays: host.onResetOverlays,
    resetInput: () => input.resetForBoardSwitch(),
  });
  host.onSessionManagerReady(mgr);
  const loop = createCanvasRafLoop({
    signal: abort.signal,
    input,
    onDirty: markDirty,
    onStep: (dtSecs, isDark) => stepHostFrame(el, { dtSecs, isDark }, host),
  });
  void mgr.start(el).then((ok) => {
    if (ok && !abort.signal.aborted) loop.start();
  });
  return () => {
    abort.abort();
    loop.stop();
    input.detach();
    mgr.destroy();
    host.onSessionManagerReady(null);
  };
}
