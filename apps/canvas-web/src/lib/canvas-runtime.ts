import { type BoardCameraNavigator, createBoardCameraNavigator } from "#lib/camera-navigation";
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
import type { InvocationSource } from "#lib/canvas-toast-state";
import { TILE_POOL_CAPACITY_WEBGPU } from "#lib/gpu/tile-atlas";
import type { SurfaceRenderer } from "#lib/gpu/types";
import { DEFAULT_BOOT_SESSION, type ResolvedBootSession } from "#lib/guest";
import { getCanvasHostConfig } from "#lib/host-config";
import type { RawKeyEvent, ToolMode } from "#lib/input";
import { createLiveFrameCoordinator, type LiveFrameCoordinator } from "#lib/live-frame-controller";
import type { LiveAppFrameStatus } from "#lib/live-frames";
import { BlobCache } from "#lib/media/blob-cache";
import { canvasCallVoid } from "#lib/wasm/client-delegates";
import { attachMediaDropPaste } from "#lib/media/media-import";
import { resetMediaImportUi } from "#lib/media/media-import-ui";
import { PdfRasterizer } from "#lib/media/pdf-rasterizer";
import { attachViewportPresenceTracker } from "#lib/presence-pointer";
import type { CanvasSyncHandle, SyncStatus } from "#lib/sync";
import type { ActionDescriptor, CanvasBridge, PeerCursor, ToolPrefsSnapshot } from "#lib/wasm/bridge";

export type { LiveAppFrameStatus, LiveFrameCoordinator };

export const EMPTY_LIVE_FRAME_STATUSES: ReadonlyMap<string, LiveAppFrameStatus> = new Map();

/** Runtime contract implemented by `CanvasSessionController` (and lightweight test doubles). */
export interface CanvasRuntimeSession {
  bridge: CanvasBridge | null;
  renderer: SurfaceRenderer | null;
  syncTransport: CanvasSyncHandle | null;
  sessionManager: BoardSessionManager | null;
  liveFrameCoord: LiveFrameCoordinator | null;
  liveFrameStatuses: ReadonlyMap<string, LiveAppFrameStatus>;
  bootSession: ResolvedBootSession;
  readonly meta: { readonly boards: readonly BoardSummary[] };
  readonly toolMode: ToolMode;
  readonly toolPrefs: ToolPrefsSnapshot;
  readonly active: boolean;
  readonly hideReticle: boolean;
  readonly editState: CanvasEditState;
  spacePanning: boolean;
  hoverPos: { x: number; y: number } | null;
  isDrawingInk: boolean;
  dirty: boolean;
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
  readonly setPeers: (peers: PeerCursor[]) => void;
  readonly resetOverlays: () => void;
  readonly closeContextMenu: () => void;
  readonly onKeyDown: (ev: RawKeyEvent) => boolean;
  readonly onKeyUp: (code: string, nowMs: number) => void;
  readonly refreshWidgets: () => void;
  readonly refreshOverlayProjection: () => void;
  readonly setCameraMoving?: ((moving: boolean) => void) | undefined;
  readonly commitAndDirty: () => void;
  readonly searchPaletteActions: (query: string) => ActionDescriptor[];
  readonly runAction: (actionId: string, source?: InvocationSource) => void;
  readonly selectBoard: (boardId: string) => void;
}

function stepHostFrame(
  el: HTMLCanvasElement,
  frame: { dtSecs: number; isDark: boolean; frameStartMs?: number | undefined },
  session: CanvasRuntimeSession,
  perf: {
    viewportSize: { width: number; height: number };
    profiler: CanvasFrameProfiler;
    cam: ReturnType<typeof createCameraProjectionScheduler>;
  },
): boolean {
  const res = stepCanvasFrame({
    el,
    viewportSize: perf.viewportSize,
    profiler: perf.profiler,
    frameStartMs: frame.frameStartMs,
    dtSecs: frame.dtSecs,
    isDark: frame.isDark,
    dirty: session.dirty,
    bridge: session.bridge,
    renderer: session.renderer,
    hoverPos: session.hoverPos,
    toolMode: session.toolMode,
    toolPrefs: session.toolPrefs,
    hideReticle: session.hideReticle,
    onPeers: session.setPeers,
    onOverlayChanged: session.refreshOverlayProjection,
  });
  perf.cam.flushDragOverlay();
  const canvas = session.bridge?.canvas;
  if (canvas && typeof canvas.isContentOffscreen === "function") {
    session.setContentOffscreen?.(canvas.isContentOffscreen());
  }
  session.dirty = res.dirty;
  return session.renderer !== null && (res.dirty || res.presenceActive);
}

function createRuntimeInput(
  el: HTMLCanvasElement,
  session: CanvasRuntimeSession,
  hooks: {
    cam: ReturnType<typeof createCameraProjectionScheduler>;
    camNav: BoardCameraNavigator;
    markDirty: () => void;
    schedule: () => void;
  },
) {
  return buildInputController(el, {
    getBridge: () => session.bridge,
    getSync: () => session.syncTransport,
    getToolMode: () => session.toolMode,
    getSpacePanning: () => session.spacePanning,
    setSpacePanning: (active) => {
      session.spacePanning = active;
    },
    setHoverPos: (pos) => {
      session.hoverPos = pos;
    },
    setDrawingInk: (drawing) => {
      session.isDrawingInk = drawing;
    },
    onDismissMenu: session.closeContextMenu,
    onKeyDown: session.onKeyDown,
    onKeyUp: session.onKeyUp,
    onCameraMoved: () => {
      hooks.camNav.onUserCameraMoved();
      hooks.cam.onCameraMoved();
      hooks.markDirty();
    },
    onOverlayChanged: session.refreshOverlayProjection,
    onDragOverlayMoved: () => hooks.cam.onDragMoved(),
    onHoverChanged: () => hooks.cam.onHoverChanged(),
    onCommitUi: session.commitAndDirty,
    markDirty: hooks.markDirty,
    isActive: () => session.active,
    onScheduleFrame: hooks.schedule,
  });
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
  getBoot: () => ResolvedBootSession,
  renderer: SurfaceRenderer | null,
  markDirty: () => void,
): void {
  const boot = getBoot();
  renderer?.setMediaContext?.({
    boardId: boot.boardId,
    isGuest: boot.isGuest,
    onAssetReady: markDirty,
    onAssetStatusChange: (sha256, pageIndex, status) =>
      canvasCallVoid(session.bridge?.canvas, "set_media_asset_status", { sha256, page_index: pageIndex, status }),
    getImageAssetDataUrl: (textureId) => session.bridge?.readImageAssetDataUrl(textureId) ?? null,
  });
}

function createRuntimeSession(
  session: CanvasRuntimeSession,
  media: { blobCache: BlobCache; pdfRasterizer: PdfRasterizer },
  hooks: {
    getBoot: () => ResolvedBootSession;
    setBoot: (boot: ResolvedBootSession) => void;
    camNav: BoardCameraNavigator;
    onGpuExec?: (execMs: number) => void;
  },
) {
  return (markDirty: () => void, resetInput: () => void) => {
    const onFontsUpdated = (): void => {
      session.commitAndDirty();
      markDirty();
    };
    return createBoardSessionManager(createBrowserBoardDeps(media, onFontsUpdated), {
      getToolMode: () => session.toolMode,
      onSessionResolved: (boot) => {
        hooks.setBoot(boot);
        syncMediaContext(session, hooks.getBoot, session.renderer, markDirty);
        session.bootSession = boot;
      },
      onResourcesChanged: (res) => {
        canvasCallVoid(res.bridge?.canvas, "set_html_in_canvas_enabled", {
          enabled: Boolean(res.renderer?.supportsHtmlInCanvas),
        });
        configureTilePool(res.bridge, res.renderer);
        res.renderer?.setGpuExecCallback?.(hooks.onGpuExec ?? null);
        syncMediaContext(session, hooks.getBoot, res.renderer, markDirty);
        session.setResources(res);
      },
      onBoardReady: () => {
        hooks.camNav.onBoardActivated(hooks.getBoot().boardId);
        session.commitAndDirty();
      },
      onMetadataChanged: (m) => session.setMetadata(m),
      onStatusChange: (status, pending) => session.setSyncStatus(status, pending),
      onRemoteUpdate: () => {
        hooks.camNav.onContentHydrated();
        session.commitAndDirty();
      },
      onBoardDeletedNotice: (title) => session.setBoardDeletedNotice(title),
      onRendererError: (msg) => session.setGpuError(msg),
      onRendererRecovered: () => {
        session.resetOverlays();
        session.commitAndDirty();
      },
      resetOverlays: () => {
        hooks.camNav.persistCurrentCamera();
        resetMediaImportUi();
        session.resetOverlays();
      },
      resetInput,
    });
  };
}

function mountLiveFrames(
  session: CanvasRuntimeSession,
  getViewportSize: () => { width: number; height: number },
): () => void {
  const coord = createLiveFrameCoordinator({
    getRenderer: () => session.renderer,
    getViewportSize,
    updateWidgetRuntime: (commit) => session.bridge?.updateWidgetRuntime(commit) ?? false,
    onStatusChange: (next) => {
      session.liveFrameStatuses = next;
    },
    onCommitUi: session.commitAndDirty,
  });
  session.liveFrameCoord = coord;
  return () => {
    coord.dispose();
    session.liveFrameCoord = null;
  };
}

function attachRuntimeMedia(
  el: HTMLCanvasElement,
  session: CanvasRuntimeSession,
  media: { blobCache: BlobCache; pdfRasterizer: PdfRasterizer },
  ctx: { getBoot: () => ResolvedBootSession; markDirty: () => void },
): () => void {
  const detach = attachMediaDropPaste(el, {
    getBridge: () => session.bridge,
    isReadOnly: () => ctx.getBoot().readOnly,
    isGuest: () => ctx.getBoot().isGuest,
    isActive: () => session.active,
    blobCache: media.blobCache,
    pdfRasterizer: media.pdfRasterizer,
    onCommitted: () => {
      session.commitAndDirty();
      ctx.markDirty();
    },
    onReady: (importFiles) => {
      session.importMediaFiles = importFiles;
    },
  });
  return () => {
    session.importMediaFiles = () => undefined;
    detach();
  };
}

function mountPaletteHost(session: CanvasRuntimeSession, getBoot: () => ResolvedBootSession): () => void {
  const paletteHost = getCanvasHostConfig().paletteHost;
  if (!paletteHost) return () => undefined;
  paletteHost.registerSource({
    getActions: session.searchPaletteActions,
    runAction: (id) => session.runAction(id, "palette"),
    getBoards: () => session.meta.boards,
    getActiveBoardId: () => getBoot().boardId,
    selectBoard: session.selectBoard,
    searchWorkspace: (query, signal) =>
      searchWorkspace(query, { includeArchived: false }, signal).then((res) => res.results),
    isGuest: () => getBoot().isGuest,
  });
  return () => paletteHost.registerSource(null);
}

function createHostCameraScheduler(
  el: HTMLCanvasElement,
  session: CanvasRuntimeSession,
  getViewportSize: () => { width: number; height: number },
  onCameraSettled: () => void,
) {
  return createCameraProjectionScheduler({
    getBridge: () => session.bridge,
    getCanvasEl: () => el,
    getViewportSize,
    getView: () => session.view,
    setView: (next) => {
      session.view = next;
    },
    setZoomPercent: (pct) => session.setZoomPercent(pct),
    getEditState: () => session.editState,
    refreshWidgets: session.refreshWidgets,
    refreshFullOverlay: session.refreshOverlayProjection,
    onCameraMovingChange: session.setCameraMoving,
    onCameraSettled,
  });
}

function mountViewportPresence(el: HTMLCanvasElement, session: CanvasRuntimeSession): () => void {
  const tracker = attachViewportPresenceTracker(el, {
    getSync: () => session.syncTransport,
    isActive: () => session.active,
  });
  session.reportEmbeddedPresence = (x, y) => tracker.reportEmbeddedPoint(x, y);
  return () => {
    tracker.dispose();
    session.reportEmbeddedPresence = undefined;
  };
}

function mountRuntimeCleanups(
  el: HTMLCanvasElement,
  session: CanvasRuntimeSession,
  media: { blobCache: BlobCache; pdfRasterizer: PdfRasterizer },
  ctx: {
    profiler: CanvasFrameProfiler;
    getBoot: () => ResolvedBootSession;
    getViewportSize: () => { width: number; height: number };
    markDirty: () => void;
  },
): (() => void)[] {
  return [
    mountLiveFrames(session, ctx.getViewportSize),
    mountPaletteHost(session, ctx.getBoot),
    mountViewportPresence(el, session),
    mountCanvasDiagnostics(() => session.bridge, ctx.profiler, {
      el,
      getBoot: ctx.getBoot,
      getToolMode: () => session.toolMode,
      getRenderer: () => session.renderer,
    }),
    watchPrimaryPointerModality(() => session.bridge, session.commitAndDirty),
    attachRuntimeMedia(el, session, media, { getBoot: ctx.getBoot, markDirty: ctx.markDirty }),
    resetMediaImportUi,
    () => media.pdfRasterizer.dispose(),
    () => media.blobCache.dispose(),
  ];
}

function mountCameraNavigation(
  session: CanvasRuntimeSession,
  getViewportSize: () => { width: number; height: number },
  markDirty: () => void,
): { camNav: BoardCameraNavigator; dispose: () => void } {
  const camNav = createBoardCameraNavigator({
    getBridge: () => session.bridge,
    getViewportSize,
    onCameraRestored: () => {
      session.commitAndDirty();
      markDirty();
    },
  });
  session.onCameraAction = () => {
    camNav.onUserCameraMoved();
    camNav.persistCurrentCamera();
  };
  return {
    camNav,
    dispose: () => {
      camNav.dispose();
      session.onCameraAction = () => undefined;
    },
  };
}

/** Attach canvas input, RAF render loop, media drop/paste, and multi-board session manager; returns unmount cleanup. */
export function mountCanvasRuntime(el: HTMLCanvasElement, session: CanvasRuntimeSession): () => void {
  const abort = new AbortController();
  const media = { blobCache: new BlobCache(), pdfRasterizer: new PdfRasterizer() };
  const profiler = new CanvasFrameProfiler();
  const vp = observeCanvasViewportSize(el);
  session.viewportSize = vp.size;
  let currentBoot: ResolvedBootSession = DEFAULT_BOOT_SESSION;
  let loop: ReturnType<typeof createCanvasRafLoop> | null = null;
  const markDirty = (): void => {
    session.dirty = true;
    loop?.schedule();
  };
  const getVp = () => vp.size;
  const { camNav, dispose: disposeCamNav } = mountCameraNavigation(session, getVp, markDirty);
  const cam = createHostCameraScheduler(el, session, getVp, () => camNav.persistCurrentCamera());
  const input = createRuntimeInput(el, session, { cam, camNav, markDirty, schedule: () => loop?.schedule() });
  const cleanups = [
    disposeCamNav,
    () => cam.dispose(),
    () => vp.dispose(),
    ...mountRuntimeCleanups(el, session, media, {
      profiler,
      getBoot: () => currentBoot,
      getViewportSize: getVp,
      markDirty,
    }),
  ];
  input.attach();
  const mgr = createRuntimeSession(session, media, {
    getBoot: () => currentBoot,
    setBoot: (boot) => (currentBoot = boot),
    camNav,
    onGpuExec: (ms) => profiler.noteGpuExec(ms),
  })(markDirty, () => input.resetForBoardSwitch());
  session.sessionManager = mgr;
  loop = createCanvasRafLoop({
    signal: abort.signal,
    targetEl: el,
    isActive: () => session.active,
    input,
    onDirty: markDirty,
    onWake: (scheduledAtMs, idleSleepMs) => profiler.noteWakeFromIdle(scheduledAtMs, idleSleepMs),
    onStep: (dtSecs, isDark, frameStartMs) =>
      stepHostFrame(el, { dtSecs, isDark, frameStartMs }, session, { viewportSize: vp.size, profiler, cam }),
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
