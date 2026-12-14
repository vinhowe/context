import { createBoardCameraNavigator } from "#lib/camera-navigation";
import { type BoardSessionDeps, type BoardSessionManager, createBoardSessionManager } from "#lib/board-session";
import {
  type BoardSummary,
  createBoard,
  type FolderSummary,
  listBoards,
  listFolders,
  searchWorkspace,
} from "#lib/boards-api";
import { createCanvasRafLoop } from "#lib/canvas-loop";
import {
  type CanvasEditState,
  CanvasFrameProfiler,
  type CanvasOverlaySnapshot,
  createCameraProjectionScheduler,
  mountCanvasDiagnostics,
} from "#lib/canvas-perf";
import type { InvocationSource } from "#lib/canvas-toast-state";
import { adaptOklchForTheme, oklchToLinearRgba } from "#lib/color";
import { createVirtualStressSync, isVirtualStressBoard } from "#lib/dev-stress-board";
import { observeElementRect } from "#lib/dom-observers";
import { openExternalLink } from "#lib/favicon-loader";
import type { ImagePassOptions } from "#lib/gpu/image-pass";
import { TILE_POOL_CAPACITY_WEBGPU } from "#lib/gpu/tile-atlas";
import type { HoverReticle, SurfaceRenderer } from "#lib/gpu/types";
import { createWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
import { type ResolvedBootSession, resolveBootSession } from "#lib/guest";
import { getCanvasHostConfig } from "#lib/host-config";
import { CanvasInputController, type PointerDownArgs, type RawKeyEvent, type ToolMode } from "#lib/input";
import { createLiveFrameCoordinator, type LiveFrameCoordinator } from "#lib/live-frame-controller";
import type { LiveAppFrameStatus } from "#lib/live-frames";
import { BlobCache } from "#lib/media/blob-cache";
import { attachMediaDropPaste, resetMediaImportUi } from "#lib/media/media-import";
import { PdfRasterizer } from "#lib/media/pdf-rasterizer";
import { loadUserPrefsJson, setGuestSessionMode } from "#lib/prefs-sync";
import { attachViewportPresenceTracker } from "#lib/presence-pointer";
import { isCoarsePrimaryPointer, observePrimaryInputCoarse } from "#lib/selection-overlay";
import { type CanvasSyncHandle, CanvasSyncTransport, type SyncStatus } from "#lib/sync";
import {
  type ActionDescriptor,
  type CanvasBridge,
  canvasCallVoid,
  createCanvasBridge,
  DEFAULT_TOOL_PREFS,
  type PeerCursor,
  type ToolPrefsSnapshot,
} from "#lib/wasm/bridge";

export type { LiveAppFrameStatus, LiveFrameCoordinator };

export const EMPTY_LIVE_FRAME_STATUSES: ReadonlyMap<string, LiveAppFrameStatus> = new Map();

/** Compact runtime contract implemented by `CanvasSessionController` (and lightweight test doubles). */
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
  readonly visible: boolean;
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
  readonly refreshComments?: (() => void) | undefined;
  readonly openDraftCommentAt?: ((screenX: number, screenY: number) => void) | undefined;
  readonly closeCommentPopover?: (() => void) | undefined;
  readonly refreshOverlayProjection: () => void;
  readonly commitAndDirty: () => void;
  readonly setCameraMoving?: ((moving: boolean) => void) | undefined;
  readonly searchPaletteActions: (query: string) => ActionDescriptor[];
  readonly runAction: (actionId: string, source?: InvocationSource) => void;
  readonly selectBoard: (boardId: string) => void;
}

function isDrawTool(mode: ToolMode): boolean {
  return mode === "ink" || mode === "highlighter";
}

function buildInputController(
  el: HTMLCanvasElement,
  s: CanvasRuntimeSession,
  hooks: {
    readonly onCameraMoved: () => void;
    readonly onDragOverlayMoved: () => void;
    readonly onHoverChanged: () => void;
    readonly markDirty: () => void;
    readonly onScheduleFrame: () => void;
  },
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
      if (mode === "comment" && idlePointer && !s.bootSession.readOnly) {
        s.openDraftCommentAt?.(ev.x, ev.y);
        return;
      }
      if (idlePointer) s.closeCommentPopover?.();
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

function activeDrawReticleRadius(toolMode: ToolMode, toolPrefs: ToolPrefsSnapshot, bridge: CanvasBridge): number {
  if (!isDrawTool(toolMode)) return Math.max(bridge.canvas.activeEraserRadius(), 4);
  const hlWidth = (toolPrefs.highlighter_presets ?? [16, 24, 40])[toolPrefs.active_highlighter_preset ?? 1] ?? 24;
  const width = toolMode === "highlighter" ? hlWidth : bridge.canvas.activePenWidth();
  return Math.max(width * 0.45 * bridge.canvas.cameraZoom(), 2);
}

function computeHoverReticle(
  session: CanvasRuntimeSession,
  bridge: CanvasBridge,
  isDark: boolean,
): HoverReticle | null {
  if (session.hideReticle || !session.hoverPos) return null;
  const isDraw = isDrawTool(session.toolMode);
  if (!isDraw && session.toolMode !== "eraser") return null;
  const col =
    session.toolPrefs.color_presets[session.toolPrefs.active_color_index] ?? DEFAULT_TOOL_PREFS.color_presets[0];
  const lin = col ? oklchToLinearRgba(adaptOklchForTheme(col, isDark)) : { r: 0.25, g: 0.45, b: 0.95, a: 1 };
  const radius = activeDrawReticleRadius(session.toolMode, session.toolPrefs, bridge);
  const a = session.toolMode === "highlighter" ? 0.55 : lin.a;
  return { x: session.hoverPos.x, y: session.hoverPos.y, radius, kind: isDraw ? "pen" : "eraser", ...lin, a };
}

function createBrowserBoardDeps(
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

function watchPrimaryPointerModality(getBridge: () => CanvasBridge | null, onChange: () => void): () => void {
  return observePrimaryInputCoarse((coarse) => {
    const b = getBridge();
    if (b) canvasCallVoid(b.canvas, "set_primary_input_coarse", { coarse });
    onChange();
  });
}

function stepCanvasFrame(
  el: HTMLCanvasElement,
  session: CanvasRuntimeSession,
  dtSecs: number,
  isDark: boolean,
  frameStartMs: number | undefined,
  viewportSize: { width: number; height: number },
  profiler: CanvasFrameProfiler,
): boolean {
  const { bridge, renderer } = session;
  if (!bridge) return false;
  const step = bridge.canvas.stepPresence(dtSecs);
  const engineRedraw = bridge.canvas.takeNeedsRedraw();
  if ((step & 1) !== 0) session.setPeers(bridge.readRemotePeers());
  if ((step & 2) !== 0 || engineRedraw) session.refreshOverlayProjection();
  let dirty = session.dirty || (step & 2) !== 0 || engineRedraw;
  if (!dirty || !renderer) {
    session.dirty = dirty;
    return renderer !== null && (dirty || step !== 0);
  }
  dirty = false;
  const tStart = frameStartMs ?? performance.now();
  const reticle = computeHoverReticle(session, bridge, isDark);
  const viewportW = viewportSize.width > 0 ? viewportSize.width : el.clientWidth;
  const viewportH = viewportSize.height > 0 ? viewportSize.height : el.clientHeight;
  const view = bridge.readFrameView({
    viewportW,
    viewportH,
    dpr: window.devicePixelRatio || 1,
    isDark,
    reticle,
  });
  const tAfterWasm = performance.now();
  renderer.render(view);
  const tEnd = performance.now();
  profiler.record({
    nowMs: tEnd,
    wasmPrepMs: tAfterWasm - tStart,
    gpuRenderMs: tEnd - tAfterWasm,
    cpuMs: tEnd - tStart,
    zoom: view.zoom,
    renderPhase: renderer.lastSlowRenderPhase?.(),
  });
  session.dirty = dirty;
  return step !== 0 || bridge.canvas.needsRedraw() || bridge.canvas.stepPresence(0) !== 0;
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
  const vp = observeElementRect(el, abort.signal);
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
    refreshComments: session.refreshComments,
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
    isActive: () => session.visible,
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
    isVisible: () => session.visible,
    input,
    onDirty: markDirty,
    onWake: (scheduledAtMs, idleSleepMs) => profiler.noteWakeFromIdle(scheduledAtMs, idleSleepMs),
    onStep: (dtSecs, isDark, frameStartMs) => {
      const keepGoing = stepCanvasFrame(el, session, dtSecs, isDark, frameStartMs, vp.size, profiler);
      cam.flushDragOverlay();
      const canvas = session.bridge?.canvas;
      if (canvas && typeof canvas.isContentOffscreen === "function") {
        session.setContentOffscreen?.(canvas.isContentOffscreen());
      }
      return keepGoing;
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
