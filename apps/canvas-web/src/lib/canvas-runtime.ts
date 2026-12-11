import { createBoardCameraNavigator } from "#lib/camera-navigation";
import { type BoardSessionManager, createBoardSessionManager } from "#lib/board-session";
import { type BoardSummary, type FolderSummary, searchWorkspace } from "#lib/boards-api";
import {
  buildInputController,
  type CanvasInputSession,
  createBrowserBoardDeps,
  stepCanvasFrame,
  type StepFrameSession,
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
import type { InvocationSource } from "#lib/canvas-toast-state";
import { TILE_POOL_CAPACITY_WEBGPU } from "#lib/gpu/tile-atlas";
import type { SurfaceRenderer } from "#lib/gpu/types";
import type { ResolvedBootSession } from "#lib/guest";
import { getCanvasHostConfig } from "#lib/host-config";
import { createLiveFrameCoordinator, type LiveFrameCoordinator } from "#lib/live-frame-controller";
import type { LiveAppFrameStatus } from "#lib/live-frames";
import { BlobCache } from "#lib/media/blob-cache";
import { attachMediaDropPaste } from "#lib/media/media-import";
import { resetMediaImportUi } from "#lib/media/media-import-ui";
import { PdfRasterizer } from "#lib/media/pdf-rasterizer";
import { attachViewportPresenceTracker } from "#lib/presence-pointer";
import type { CanvasSyncHandle, SyncStatus } from "#lib/sync";
import type { ActionDescriptor, CanvasBridge } from "#lib/wasm/bridge";
import { canvasCallVoid } from "#lib/wasm/client-delegates";

export type { LiveAppFrameStatus, LiveFrameCoordinator };

export const EMPTY_LIVE_FRAME_STATUSES: ReadonlyMap<string, LiveAppFrameStatus> = new Map();

/** Runtime contract implemented by `CanvasSessionController` (and lightweight test doubles). */
export interface CanvasRuntimeSession extends CanvasInputSession, StepFrameSession {
  bridge: CanvasBridge | null;
  renderer: SurfaceRenderer | null;
  syncTransport: CanvasSyncHandle | null;
  sessionManager: BoardSessionManager | null;
  liveFrameCoord: LiveFrameCoordinator | null;
  liveFrameStatuses: ReadonlyMap<string, LiveAppFrameStatus>;
  bootSession: ResolvedBootSession;
  readonly meta: { readonly boards: readonly BoardSummary[] };
  readonly editState: CanvasEditState;
  viewportSize?: { width: number; height: number } | undefined;
  view: CanvasOverlaySnapshot;
  wakeLoop: () => void;
  reportEmbeddedPresence?: ((screenX: number, screenY: number) => void) | undefined;
  importMediaFiles?: (files: readonly File[]) => void;
  setResources(res: {
    bridge: CanvasBridge | null;
    renderer: SurfaceRenderer | null;
    sync: CanvasSyncHandle | null;
  }): void;
  setMetadata(meta: { boards: BoardSummary[]; folders: FolderSummary[]; currentTitle: string }): void;
  setSyncStatus(status: SyncStatus, pending: number): void;
  setZoomPercent(pct: number): void;
  setContentOffscreen?(offscreen: boolean): void;
  onCameraAction?: () => void;
  setBoardDeletedNotice(title: string): void;
  setGpuError(message: string): void;
  readonly resetOverlays: () => void;
  readonly refreshWidgets: () => void;
  readonly setCameraMoving?: ((moving: boolean) => void) | undefined;
  readonly searchPaletteActions: (query: string) => ActionDescriptor[];
  readonly runAction: (actionId: string, source?: InvocationSource) => void;
  readonly selectBoard: (boardId: string) => void;
}

function configureTilePool(bridge: CanvasBridge | null, renderer: SurfaceRenderer | null): void {
  const canvas = bridge?.canvas;
  if (canvas && typeof canvas.setTilePoolCapacity === "function") {
    canvas.setTilePoolCapacity(renderer ? TILE_POOL_CAPACITY_WEBGPU : 0);
  }
  renderer?.setOnTilePoolInvalidated?.(() => {
    if (canvas && typeof canvas.invalidateTilePool === "function") canvas.invalidateTilePool();
  });
}

function syncMediaContext(
  session: CanvasRuntimeSession,
  renderer: SurfaceRenderer | null,
  markDirty: () => void,
): void {
  const boot = session.bootSession;
  renderer?.setMediaContext?.({
    boardId: boot.boardId,
    isGuest: boot.isGuest,
    onAssetReady: markDirty,
    onAssetStatusChange: (sha256, pageIndex, status) =>
      canvasCallVoid(session.bridge?.canvas, "set_media_asset_status", { sha256, page_index: pageIndex, status }),
    getImageAssetDataUrl: (textureId) => session.bridge?.readImageAssetDataUrl(textureId) ?? null,
  });
}

/** Attach canvas input, RAF render loop, media drop/paste, and multi-board session manager; returns unmount cleanup. */
export function mountCanvasRuntime(el: HTMLCanvasElement, session: CanvasRuntimeSession): () => void {
  const abort = new AbortController();
  const media = { blobCache: new BlobCache(), pdfRasterizer: new PdfRasterizer() };
  const profiler = new CanvasFrameProfiler();
  const vp = observeCanvasViewportSize(el);
  session.viewportSize = vp.size;
  let loop: ReturnType<typeof createCanvasRafLoop> | null = null;
  const markDirty = (): void => {
    session.dirty = true;
    loop?.schedule();
  };
  const getVp = () => vp.size;

  const camNav = createBoardCameraNavigator({
    getBridge: () => session.bridge,
    getViewportSize: getVp,
    onCameraRestored: () => {
      session.commitAndDirty();
      markDirty();
    },
  });
  session.onCameraAction = () => {
    camNav.onUserCameraMoved();
    camNav.persistCurrentCamera();
  };

  const cam = createCameraProjectionScheduler({
    getBridge: () => session.bridge,
    getCanvasEl: () => el,
    getViewportSize: getVp,
    getView: () => session.view,
    setView: (next) => void (session.view = next),
    setZoomPercent: (pct) => session.setZoomPercent(pct),
    getEditState: () => session.editState,
    refreshWidgets: session.refreshWidgets,
    refreshFullOverlay: session.refreshOverlayProjection,
    onCameraMovingChange: session.setCameraMoving,
    onCameraSettled: () => camNav.persistCurrentCamera(),
  });

  const input = buildInputController(el, session, {
    onCameraMoved: () => {
      camNav.onUserCameraMoved();
      cam.onCameraMoved();
      markDirty();
    },
    onDragOverlayMoved: () => cam.onDragMoved(),
    onHoverChanged: () => cam.onHoverChanged(),
    markDirty,
    onScheduleFrame: () => loop?.schedule(),
  });

  const liveFrameCoord = createLiveFrameCoordinator({
    getRenderer: () => session.renderer,
    getViewportSize: getVp,
    updateWidgetRuntime: (commit) => session.bridge?.updateWidgetRuntime(commit) ?? false,
    onStatusChange: (next) => void (session.liveFrameStatuses = next),
    onCommitUi: session.commitAndDirty,
  });
  session.liveFrameCoord = liveFrameCoord;

  const paletteHost = getCanvasHostConfig().paletteHost;
  paletteHost?.registerSource({
    getActions: session.searchPaletteActions,
    runAction: (id) => session.runAction(id, "palette"),
    getBoards: () => session.meta.boards,
    getActiveBoardId: () => session.bootSession.boardId,
    selectBoard: session.selectBoard,
    searchWorkspace: (query, signal) =>
      searchWorkspace(query, { includeArchived: false }, signal).then((res) => res.results),
    isGuest: () => session.bootSession.isGuest,
  });

  const presenceTracker = attachViewportPresenceTracker(el, {
    getSync: () => session.syncTransport,
    isActive: () => session.active,
  });
  session.reportEmbeddedPresence = (x, y) => presenceTracker.reportEmbeddedPoint(x, y);

  const detachMedia = attachMediaDropPaste(el, {
    getBridge: () => session.bridge,
    isReadOnly: () => session.bootSession.readOnly,
    isGuest: () => session.bootSession.isGuest,
    isActive: () => session.active,
    blobCache: media.blobCache,
    pdfRasterizer: media.pdfRasterizer,
    onCommitted: () => {
      session.commitAndDirty();
      markDirty();
    },
    onReady: (importFiles) => void (session.importMediaFiles = importFiles),
  });

  const cleanups = [
    () => {
      camNav.dispose();
      session.onCameraAction = () => undefined;
    },
    () => cam.dispose(),
    () => vp.dispose(),
    () => {
      liveFrameCoord.dispose();
      session.liveFrameCoord = null;
    },
    () => paletteHost?.registerSource(null),
    () => {
      presenceTracker.dispose();
      session.reportEmbeddedPresence = undefined;
    },
    mountCanvasDiagnostics(() => session.bridge, profiler, {
      el,
      getBoot: () => session.bootSession,
      getToolMode: () => session.toolMode,
      getRenderer: () => session.renderer,
    }),
    watchPrimaryPointerModality(() => session.bridge, session.commitAndDirty),
    () => {
      session.importMediaFiles = () => undefined;
      detachMedia();
    },
    resetMediaImportUi,
    () => media.pdfRasterizer.dispose(),
    () => media.blobCache.dispose(),
  ];

  input.attach();
  const mgr = createBoardSessionManager(
    createBrowserBoardDeps(media, () => {
      session.commitAndDirty();
      markDirty();
    }),
    {
      getToolMode: () => session.toolMode,
      onSessionResolved: (boot) => {
        session.bootSession = boot;
        syncMediaContext(session, session.renderer, markDirty);
      },
      onResourcesChanged: (res) => {
        canvasCallVoid(res.bridge?.canvas, "set_html_in_canvas_enabled", {
          enabled: Boolean(res.renderer?.supportsHtmlInCanvas),
        });
        configureTilePool(res.bridge, res.renderer);
        res.renderer?.setGpuExecCallback?.((ms) => profiler.noteGpuExec(ms));
        syncMediaContext(session, res.renderer, markDirty);
        session.setResources(res);
      },
      onBoardReady: () => {
        camNav.onBoardActivated(session.bootSession.boardId);
        session.commitAndDirty();
      },
      onMetadataChanged: (m) => session.setMetadata(m),
      onStatusChange: (status, pending) => session.setSyncStatus(status, pending),
      onRemoteUpdate: () => {
        camNav.onContentHydrated();
        session.commitAndDirty();
      },
      onBoardDeletedNotice: (title) => session.setBoardDeletedNotice(title),
      onRendererError: (msg) => session.setGpuError(msg),
      onRendererRecovered: () => {
        session.resetOverlays();
        session.commitAndDirty();
      },
      resetOverlays: () => {
        camNav.persistCurrentCamera();
        resetMediaImportUi();
        session.resetOverlays();
      },
      resetInput: () => input.resetForBoardSwitch(),
    },
  );
  session.sessionManager = mgr;

  loop = createCanvasRafLoop({
    signal: abort.signal,
    targetEl: el,
    isActive: () => session.active,
    input,
    onDirty: markDirty,
    onWake: (scheduledAtMs, idleSleepMs) => profiler.noteWakeFromIdle(scheduledAtMs, idleSleepMs),
    onStep: (dtSecs, isDark, frameStartMs) => {
      const res = stepCanvasFrame(el, session, { dtSecs, isDark, frameStartMs, viewportSize: vp.size, profiler });
      cam.flushDragOverlay();
      const canvas = session.bridge?.canvas;
      if (canvas && typeof canvas.isContentOffscreen === "function") {
        session.setContentOffscreen?.(canvas.isContentOffscreen());
      }
      session.dirty = res.dirty;
      return session.renderer !== null && (res.dirty || res.presenceActive);
    },
  });
  session.wakeLoop = () => loop.schedule();
  void mgr.start(el).then((ok) => {
    if (ok && !abort.signal.aborted) loop.start();
  });
  return () => {
    abort.abort();
    for (const stop of cleanups) stop();
    loop.stop();
    input.detach();
    mgr.destroy();
    Object.assign(session, { viewportSize: undefined, wakeLoop: () => undefined, sessionManager: null });
  };
}
