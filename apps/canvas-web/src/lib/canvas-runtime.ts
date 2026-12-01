import { type BoardSessionManager, createBoardSessionManager } from "#lib/board-session";
import { type BoardSummary, type FolderSummary, searchWorkspace } from "#lib/boards-api";
import {
  buildInputController,
  createBrowserBoardDeps,
  stepCanvasFrame,
  watchPrimaryPointerModality,
} from "#lib/canvas-helpers";
import { createCanvasRafLoop } from "#lib/canvas-loop";
import {
  type CanvasEditState,
  CanvasFrameProfiler,
  createCameraProjectionScheduler,
  mountCanvasDiagnostics,
  observeCanvasViewportSize,
} from "#lib/canvas-perf";
import type { CanvasOverlaySnapshot } from "#lib/canvas-projection";
import type { SurfaceRenderer } from "#lib/gpu/types";
import { DEFAULT_BOOT_SESSION, type ResolvedBootSession } from "#lib/guest";
import { getCanvasHostConfig } from "#lib/host-config";
import type { RawKeyEvent, ToolMode } from "#lib/input";
import { createLiveFrameCoordinator, type LiveFrameCoordinator } from "#lib/live-frame-controller";
import type { LiveAppFrameStatus } from "#lib/live-frames";
import { BlobCache } from "#lib/media/blob-cache";
import { attachMediaDropPaste } from "#lib/media/media-import";
import { resetMediaImportUi } from "#lib/media/media-import-ui";
import { PdfRasterizer } from "#lib/media/pdf-rasterizer";
import type { CanvasSyncTransport, SyncStatus } from "#lib/sync";
import type { ActionDescriptor, CanvasBridge, PeerCursor, ToolPrefsSnapshot } from "#lib/wasm/bridge";

export type { LiveAppFrameStatus, LiveFrameCoordinator };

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
  onRendererError?: (message: string) => void;
  onPeers: (peers: PeerCursor[]) => void;
  onSessionManagerReady: (mgr: BoardSessionManager | null) => void;
  onResetOverlays: () => void;
  onDismissMenu: () => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  getView: () => CanvasOverlaySnapshot;
  setView: (next: CanvasOverlaySnapshot) => void;
  setZoomPercent: (pct: number) => void;
  getEditState: () => CanvasEditState;
  refreshWidgets: () => void;
  onOverlayChanged: () => void;
  onCommitUi: () => void;
  isActive?: (() => boolean) | undefined;
  onWakeReady?: ((wake: () => void) => void) | undefined;
  onLiveFrameStatuses?: ((statuses: ReadonlyMap<string, LiveAppFrameStatus>) => void) | undefined;
  onLiveFramesReady?: ((coord: LiveFrameCoordinator | null) => void) | undefined;
  onWidgetMessage?: ((nodeId: string, raw: unknown) => boolean) | undefined;
  paletteBinding?:
    | {
        getActions: (query: string) => ActionDescriptor[];
        runAction: (actionId: string) => void;
        getBoards: () => readonly BoardSummary[];
        selectBoard: (boardId: string) => void;
      }
    | undefined;
}

function stepHostFrame(
  el: HTMLCanvasElement,
  frame: { dtSecs: number; isDark: boolean },
  host: CanvasRuntimeHost,
  perf: { viewportSize: { width: number; height: number }; profiler: CanvasFrameProfiler },
): boolean {
  const res = stepCanvasFrame({
    el,
    viewportSize: perf.viewportSize,
    profiler: perf.profiler,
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
    onOverlayChanged: host.onOverlayChanged,
  });
  host.setDirty(res.dirty);
  return host.getRenderer() !== null && (res.dirty || res.presenceActive);
}

function createRuntimeInput(
  el: HTMLCanvasElement,
  host: CanvasRuntimeHost,
  hooks: { cam: ReturnType<typeof createCameraProjectionScheduler>; markDirty: () => void; schedule: () => void },
) {
  return buildInputController(el, {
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
    onCameraMoved: () => {
      hooks.cam.onCameraMoved();
      hooks.markDirty();
    },
    onOverlayChanged: host.onOverlayChanged,
    onHoverChanged: () => hooks.cam.onHoverChanged(),
    onCommitUi: host.onCommitUi,
    markDirty: hooks.markDirty,
    isActive: host.isActive,
    onScheduleFrame: hooks.schedule,
  });
}

function createRuntimeSession(
  host: CanvasRuntimeHost,
  media: { blobCache: BlobCache; pdfRasterizer: PdfRasterizer },
  getBoot: () => ResolvedBootSession,
  setBoot: (boot: ResolvedBootSession) => void,
) {
  const syncMedia = (renderer: SurfaceRenderer | null, markDirty: () => void): void => {
    const boot = getBoot();
    renderer?.setMediaContext?.({
      boardId: boot.boardId,
      isGuest: boot.isGuest,
      onAssetReady: markDirty,
      onAssetStatusChange: (sha256, pageIndex, status) => {
        host.getBridge()?.canvas.setMediaAssetStatus(sha256, pageIndex, status);
      },
    });
  };
  return (markDirty: () => void, resetInput: () => void) => {
    const onFontsUpdated = (): void => {
      host.onCommitUi();
      markDirty();
    };
    return createBoardSessionManager(createBrowserBoardDeps(media, onFontsUpdated), {
      getToolMode: host.getToolMode,
      onSessionResolved: (boot) => {
        setBoot(boot);
        syncMedia(host.getRenderer(), markDirty);
        host.onSessionResolved(boot);
      },
      onResourcesChanged: (res) => {
        res.bridge?.canvas.setHtmlInCanvasEnabled(Boolean(res.renderer?.supportsHtmlInCanvas));
        res.bridge?.canvas.setLiveWidgetsInCanvas?.(getCanvasHostConfig().liveFrames !== null);
        syncMedia(res.renderer, markDirty);
        host.onResourcesChanged(res);
      },
      onBoardReady: host.onBoardReady,
      onMetadataChanged: host.onMetadataChanged,
      onStatusChange: host.onStatusChange,
      onRemoteUpdate: host.onCommitUi,
      onBoardDeletedNotice: host.onBoardDeletedNotice,
      ...(host.onRendererError ? { onRendererError: host.onRendererError } : {}),
      resetOverlays: () => {
        resetMediaImportUi();
        host.onResetOverlays();
      },
      resetInput,
    });
  };
}

function mountLiveFrames(host: CanvasRuntimeHost): () => void {
  if (!host.onLiveFramesReady) return () => undefined;
  const coord = createLiveFrameCoordinator({
    getRenderer: host.getRenderer,
    updateWidgetRuntime: (commit) => host.getBridge()?.updateWidgetRuntime(commit) ?? false,
    onWidgetMessage: host.onWidgetMessage,
    onStatusChange: (next) => host.onLiveFrameStatuses?.(next),
    onCommitUi: host.onCommitUi,
  });
  host.onLiveFramesReady(coord);
  return () => {
    coord.dispose();
    host.onLiveFramesReady?.(null);
  };
}

function attachRuntimeMedia(
  el: HTMLCanvasElement,
  host: CanvasRuntimeHost,
  media: { blobCache: BlobCache; pdfRasterizer: PdfRasterizer },
  ctx: { getBoot: () => ResolvedBootSession; markDirty: () => void },
): () => void {
  return attachMediaDropPaste(el, {
    getBridge: host.getBridge,
    isReadOnly: () => ctx.getBoot().readOnly,
    isGuest: () => ctx.getBoot().isGuest,
    isActive: host.isActive,
    blobCache: media.blobCache,
    pdfRasterizer: media.pdfRasterizer,
    onCommitted: () => {
      host.onCommitUi();
      ctx.markDirty();
    },
  });
}

function mountPaletteHost(host: CanvasRuntimeHost, getBoot: () => ResolvedBootSession): () => void {
  const paletteHost = getCanvasHostConfig().paletteHost;
  const binding = host.paletteBinding;
  if (!paletteHost || !binding) return () => undefined;
  paletteHost.registerSource({
    getActions: binding.getActions,
    runAction: binding.runAction,
    getBoards: binding.getBoards,
    getActiveBoardId: () => getBoot().boardId,
    selectBoard: binding.selectBoard,
    searchWorkspace: (query, signal) =>
      searchWorkspace(query, { includeArchived: false }, signal).then((res) => res.results),
    isGuest: () => getBoot().isGuest,
  });
  return () => paletteHost.registerSource(null);
}

function createHostCameraScheduler(el: HTMLCanvasElement, host: CanvasRuntimeHost) {
  return createCameraProjectionScheduler({
    getBridge: host.getBridge,
    getCanvasEl: () => el,
    getView: host.getView,
    setView: host.setView,
    setZoomPercent: host.setZoomPercent,
    getEditState: host.getEditState,
    refreshWidgets: host.refreshWidgets,
    refreshFullOverlay: host.onOverlayChanged,
  });
}

/** Attach canvas input, RAF render loop, media drop/paste, and multi-board session manager; returns unmount cleanup. */
export function mountCanvasRuntime(el: HTMLCanvasElement, host: CanvasRuntimeHost): () => void {
  const abort = new AbortController();
  const media = { blobCache: new BlobCache(), pdfRasterizer: new PdfRasterizer() };
  const profiler = new CanvasFrameProfiler();
  const vp = observeCanvasViewportSize(el);
  const cam = createHostCameraScheduler(el, host);
  let currentBoot: ResolvedBootSession = DEFAULT_BOOT_SESSION;
  let loop: ReturnType<typeof createCanvasRafLoop> | null = null;
  const markDirty = (): void => {
    host.setDirty(true);
    loop?.schedule();
  };
  const input = createRuntimeInput(el, host, { cam, markDirty, schedule: () => loop?.schedule() });
  const cleanups = [
    mountLiveFrames(host),
    mountPaletteHost(host, () => currentBoot),
    mountCanvasDiagnostics(host.getBridge, profiler),
    watchPrimaryPointerModality(host.getBridge, host.onCommitUi),
    attachRuntimeMedia(el, host, media, { getBoot: () => currentBoot, markDirty }),
  ];
  input.attach();
  const mgr = createRuntimeSession(
    host,
    media,
    () => currentBoot,
    (boot) => (currentBoot = boot),
  )(markDirty, () => input.resetForBoardSwitch());
  host.onSessionManagerReady(mgr);
  loop = createCanvasRafLoop({
    signal: abort.signal,
    targetEl: el,
    isActive: host.isActive,
    input,
    onDirty: markDirty,
    onStep: (dtSecs, isDark) => stepHostFrame(el, { dtSecs, isDark }, host, { viewportSize: vp.size, profiler }),
  });
  host.onWakeReady?.(() => loop.schedule());
  void mgr.start(el).then((ok) => ok && !abort.signal.aborted && loop.start());
  return () => {
    abort.abort();
    cam.dispose();
    vp.dispose();
    for (const stop of cleanups) stop();
    resetMediaImportUi();
    loop.stop();
    input.detach();
    mgr.destroy();
    media.pdfRasterizer.dispose();
    media.blobCache.dispose();
    host.onWakeReady?.(() => undefined);
    host.onSessionManagerReady(null);
  };
}
