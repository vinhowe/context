import {
  type BoardArchiveController,
  buildBoardArchivePaletteActions,
  createBoardArchiveController,
  isBoardArchiveActionId,
} from "#lib/board-archive";
import { type BoardMetaState, type BoardSessionManager, EMPTY_BOARD_META } from "#lib/board-session";
import type { BoardSummary, FolderSummary } from "#lib/boards-api";
import {
  applyCardTextSplice,
  type CanvasHudState,
  createKeyHandlers,
  createPrefsActions,
  createSelectionStyleActions,
  DEFAULT_HUD_STATE,
  executeCanvasAction,
  filterPaletteActions,
  panCanvasViewport,
  type PrefsActions,
  type SelectionStyleActions,
} from "#lib/canvas-actions";
import { CanvasInlineEditController } from "#lib/canvas-inline-edit.svelte";
import { resolveCanvasCursor } from "#lib/canvas-helpers";
import type { CanvasEditState } from "#lib/canvas-perf";
import {
  buildContextMenuState,
  type CanvasOverlaySnapshot,
  EMPTY_OVERLAY_SNAPSHOT,
  readOverlaySnapshot,
  readSyncUiSlice,
  runCanvasDoubleClick,
} from "#lib/canvas-projection";
import {
  type CanvasRuntimeSession,
  EMPTY_LIVE_FRAME_STATUSES,
  type LiveAppFrameStatus,
  type LiveFrameCoordinator,
  mountCanvasRuntime,
} from "#lib/canvas-runtime";
import type { InvocationSource } from "#lib/canvas-toast-state";
import { type CanvasWidgetBindings, createCanvasWidgetBindings } from "#lib/canvas-widget-bindings";
import { supportsLiveHtmlInCanvas } from "#lib/gpu/html-in-canvas-live";
import type { SurfaceRenderer } from "#lib/gpu/types";
import { DEFAULT_BOOT_SESSION, type ResolvedBootSession } from "#lib/guest";
import { hasNonSameOriginWsOverride, openHostPalette } from "#lib/host-config";
import type { RawKeyEvent, ToolMode } from "#lib/input";
import type { VimSubMode } from "#lib/live-preview";
import { saveUserPrefs } from "#lib/prefs-sync";
import type { CanvasSyncHandle, SyncStatus } from "#lib/sync";
import type { VisibleWidget } from "#lib/wasm/widget-types";
import { projectWidgetPointToCanvas, type WidgetPointerPayload } from "#lib/widget-live-budget";
import {
  type ActionDescriptor,
  type CanvasBridge,
  type CanvasContextMenuState,
  DEFAULT_TOOL_PREFS,
  type MathLayout,
  type PeerCursor,
  type TextSpliceInput,
  type ToolPrefsSnapshot,
} from "#lib/wasm/bridge";
import { EMPTY_WIDGET_VIEW, type WidgetLayerActions, type WidgetViewState } from "#lib/widget-session";

/** Cohesive Svelte 5 state + action controller for an active `CanvasApp` session. */
export class CanvasSessionController implements CanvasRuntimeSession {
  toolMode = $state<ToolMode>("select");
  toolPrefs = $state<ToolPrefsSnapshot>(DEFAULT_TOOL_PREFS);
  spacePanning = $state(false);
  canvasPointerDown = $state(false);
  canLiveHtmlInCanvas = $state(false);
  paletteOpen = $state(false);
  uiHidden = $state(false);
  switcherOpen = $state(false);
  shareOpen = $state(false);
  isApple = $state(false);
  contextMenu = $state<CanvasContextMenuState | null>(null);
  vimSubMode = $state<VimSubMode | null>(null);
  hud = $state<CanvasHudState>(DEFAULT_HUD_STATE);
  view = $state<CanvasOverlaySnapshot>(EMPTY_OVERLAY_SNAPSHOT);
  widgetView = $state<WidgetViewState>(EMPTY_WIDGET_VIEW);
  liveFrameStatuses = $state.raw<ReadonlyMap<string, LiveAppFrameStatus>>(EMPTY_LIVE_FRAME_STATUSES);
  bootSession = $state<ResolvedBootSession>(DEFAULT_BOOT_SESSION);
  meta = $state<BoardMetaState>(EMPTY_BOARD_META);
  active = $state(true);

  canvasEl: HTMLCanvasElement | undefined = undefined;
  bridge: CanvasBridge | null = null;
  renderer: SurfaceRenderer | null = null;
  syncTransport: CanvasSyncHandle | null = null;
  sessionManager: BoardSessionManager | null = null;
  liveFrameCoord: LiveFrameCoordinator | null = null;
  hoverPos: { x: number; y: number } | null = null;
  isDrawingInk = $state(false);
  cameraMoving = $state(false);
  dirty = true;
  viewportSize: { width: number; height: number } | undefined = undefined;
  wakeLoop: () => void = () => undefined;
  reportEmbeddedPresence?: ((screenX: number, screenY: number) => void) | undefined;
  importMediaFiles: (files: readonly File[]) => void = () => undefined;

  readonly onWidgetPointer = (widget: VisibleWidget, pt: WidgetPointerPayload): void => {
    const projected = projectWidgetPointToCanvas(widget, pt.x, pt.y);
    this.reportEmbeddedPresence?.(projected.x, projected.y);
  };

  readonly prefsActions: PrefsActions;
  readonly styleActions: SelectionStyleActions;
  readonly inlineEdit = new CanvasInlineEditController({
    getBridge: () => this.bridge,
    getStyleActions: () => this.styleActions,
    markDirty: () => this.markDirty(),
  });
  readonly archiveCtrl: BoardArchiveController;
  readonly widgetBindings: CanvasWidgetBindings;
  readonly widgetActions: WidgetLayerActions;
  readonly widgetTap: CanvasWidgetBindings["widgetTap"];
  readonly updateWidgetState: (id: string, json: string, sum?: string | null) => void;
  readonly resizeWidgetNode: (id: string, width: number, height: number) => void;
  readonly onKeyDown: (ev: RawKeyEvent) => boolean;
  readonly onKeyUp: (code: string, nowMs: number) => void;

  private readonly widgetCtrl: CanvasWidgetBindings["widgetCtrl"];

  constructor(initialActive = true) {
    this.active = initialActive;
    const widgetBindings = this.initWidgetBindings();
    this.widgetBindings = widgetBindings;
    this.widgetCtrl = widgetBindings.widgetCtrl;
    this.widgetActions = widgetBindings.widgetActions;
    this.widgetTap = widgetBindings.widgetTap;
    this.updateWidgetState = widgetBindings.updateWidgetState;
    this.resizeWidgetNode = widgetBindings.resizeWidgetNode;

    this.prefsActions = createPrefsActions((fn) => {
      if (!this.bridge) return;
      fn(this.bridge.canvas);
      const prefs = this.bridge.readToolPrefs();
      this.toolPrefs = prefs;
      saveUserPrefs(prefs);
      this.markDirty();
    });

    this.styleActions = createSelectionStyleActions((fn) => {
      if (!this.bridge || this.bootSession.readOnly) return;
      fn(this.bridge.canvas);
      this.syncUiSlice();
      this.markDirty();
    });

    this.archiveCtrl = createBoardArchiveController({
      getActiveBoardId: () => this.bootSession.boardId,
      getBoards: () => this.meta.boards,
      getNotice: () => this.meta.archiveNotice,
      setNotice: (archiveNotice) => void (this.meta = { ...this.meta, archiveNotice }),
      closeSwitcher: () => void (this.switcherOpen = false),
      switchBoard: (id) => this.sessionManager?.switchBoard(id),
      refreshMetadata: () => this.refreshMetadata(),
    });

    const keyHandlers = createKeyHandlers({
      getBridge: () => this.bridge,
      togglePalette: () => this.togglePalette(),
      toggleUi: this.toggleUi,
      onEditConnectorLabel: this.editSelectedConnectorLabel,
      setSpacePanning: (on) => void (this.spacePanning = on),
      syncUiSlice: this.syncUiSlice,
      markDirty: this.markDirty,
    });
    this.onKeyDown = keyHandlers.onKeyDown;
    this.onKeyUp = keyHandlers.onKeyUp;
  }

  private initWidgetBindings(): CanvasWidgetBindings {
    return createCanvasWidgetBindings({
      getBridge: () => this.bridge,
      getCanvasEl: () => this.canvasEl,
      getViewportSize: () => this.viewportSize,
      getRenderer: () => this.renderer,
      getLiveFrames: () => this.liveFrameCoord,
      isActive: () => this.active,
      isReadOnly: () => this.bootSession.readOnly,
      isApple: () => this.isApple,
      isSelectReady: () => !this.bootSession.readOnly && this.toolMode === "select",
      isCaptureBusy: () => this.cameraMoving || this.canvasPointerDown || this.isDrawingInk,
      isCameraMoving: () => this.cameraMoving,
      getSelectedIds: () => this.view.selectionOverlay.selected_ids,
      setWidgetView: (next) => void (this.widgetView = next),
      onCanvasPointerActive: (down) => {
        this.canvasPointerDown = down;
        if (down) {
          this.renderer?.setLiveWidgetsYielded?.(true);
          this.widgetCtrl.noteActivity();
        } else this.widgetCtrl.noteIdle();
      },
      onOverlayChanged: this.refreshAndDirty,
      onCommitUi: this.commitAndDirty,
    });
  }

  readonly activeVimSubMode = $derived<VimSubMode | null>(
    this.toolPrefs.vim_mode && (this.view.editSession !== null || this.inlineEdit.isActive)
      ? (this.vimSubMode ?? (this.view.editSession !== null ? "normal" : null))
      : null,
  );

  readonly widgetsInteractive = $derived(
    !this.bootSession.readOnly && this.toolMode === "select" && !this.spacePanning && !this.canvasPointerDown,
  );

  readonly liveHtmlInCanvas = $derived(
    this.canLiveHtmlInCanvas &&
      !this.bootSession.isGuest &&
      !this.bootSession.readOnly &&
      !hasNonSameOriginWsOverride(),
  );
  readonly liveWidgetsYielded = $derived(
    !this.active || this.cameraMoving || this.canvasPointerDown || this.isDrawingInk || this.spacePanning,
  );

  readonly isEditingAny = $derived(
    this.view.editSession !== null || this.inlineEdit.isActive || this.widgetView.active !== null,
  );

  readonly activeBoard = $derived<BoardSummary | null>(
    this.bootSession.isGuest ? null : (this.meta.boards.find((b) => b.id === this.bootSession.boardId) ?? null),
  );

  readonly canvasCursor = $derived(
    resolveCanvasCursor(this.spacePanning, this.toolMode, this.view.selectionOverlay.hover_cursor),
  );

  get hideReticle(): boolean {
    return this.spacePanning || this.isDrawingInk || this.paletteOpen || this.switcherOpen || this.isEditingAny;
  }

  get editState(): CanvasEditState {
    const hasDomWidget =
      this.widgetView.liveIds.size > 0 &&
      (!this.liveHtmlInCanvas ||
        this.widgetView.widgets.some((w) => w.untrusted && this.widgetView.liveIds.has(w.node_id)));
    return {
      isEditingAny: this.isEditingAny,
      editingSectionId: this.inlineEdit.sectionId,
      editingConnectorId: this.inlineEdit.connectorId,
      hasActiveWidget: this.widgetView.active !== null || this.inlineEdit.widgetId !== null || hasDomWidget,
    };
  }

  mount(el: HTMLCanvasElement): () => void {
    this.canvasEl = el;
    this.isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    this.widgetBindings.attachGestureRoot(el.closest<HTMLElement>("[data-canvas-root]"));
    const unmount = mountCanvasRuntime(el, this);
    return () => {
      this.archiveCtrl.dispose();
      this.widgetBindings.resetGestures();
      this.widgetBindings.attachGestureRoot(null);
      unmount();
      if (this.canvasEl === el) this.canvasEl = undefined;
    };
  }
  setActive(isActive: boolean): void {
    this.active = isActive;
    if (isActive) {
      this.refreshOverlayProjection();
      this.markDirty();
    } else {
      this.contextMenu = null;
      this.spacePanning = false;
      this.widgetBindings.resetGestures();
      this.widgetCtrl.refresh();
    }
    this.liveFrameCoord?.syncWidgets(
      this.widgetView.widgets,
      this.widgetView.active?.node_id ?? null,
      isActive,
      this.cameraMoving,
    );
  }

  readonly markDirty = (): void => {
    this.dirty = true;
    this.wakeLoop();
  };

  readonly commitAndDirty = (): void => {
    this.syncUiSlice();
    this.markDirty();
  };

  readonly refreshAndDirty = (): void => {
    this.refreshOverlayProjection();
    this.markDirty();
  };

  readonly refreshWidgets = (): void => {
    this.widgetCtrl.refresh();
  };

  readonly setCameraMoving = (moving: boolean): void => {
    this.cameraMoving = moving;
    if (moving) {
      this.renderer?.setLiveWidgetsYielded?.(true);
      this.widgetCtrl.noteActivity();
    } else this.widgetCtrl.noteIdle();
  };

  readonly refreshOverlayProjection = (): void => {
    if (!this.bridge || !this.canvasEl) return;
    this.view = readOverlaySnapshot(this.bridge, this.canvasEl, this.view.semanticNodes, this.viewportSize);
    this.widgetCtrl.refresh();
  };

  readonly syncUiSlice = (): void => {
    if (!this.bridge || !this.canvasEl) return;
    const next = readSyncUiSlice(
      this.bridge,
      this.canvasEl,
      {
        hud: this.hud,
        toolMode: this.toolMode,
        semanticNodes: this.view.semanticNodes,
      },
      this.viewportSize,
    );
    this.toolMode = next.toolMode;
    this.hud = next.hud;
    this.toolPrefs = next.toolPrefs;
    this.view = next.view;
    this.widgetCtrl.refresh();
    this.syncTransport?.flushOutbox();
  };

  readonly resetOverlays = (): void => {
    this.widgetBindings.resetGestures();
    this.widgetCtrl.reset();
    this.widgetView = EMPTY_WIDGET_VIEW;
    this.inlineEdit.reset();
    this.contextMenu = null;
    this.hoverPos = null;
    this.vimSubMode = null;
    this.paletteOpen = false;
    this.switcherOpen = false;
    this.shareOpen = false;
    this.isDrawingInk = false;
    this.spacePanning = false;
    this.view = EMPTY_OVERLAY_SNAPSHOT;
  };
  readonly togglePalette = (open?: boolean): void => {
    if (!openHostPalette(open)) this.paletteOpen = open ?? !this.paletteOpen;
  };
  readonly toggleUi = (): void => {
    this.uiHidden = !this.uiHidden;
  };
  readonly openPalette = (): void => this.togglePalette(true);
  readonly closePalette = (): void => this.togglePalette(false);
  readonly openSwitcher = (): void => void (this.switcherOpen = true);
  readonly closeSwitcher = (): void => void (this.switcherOpen = false);
  readonly openShare = (): void => void (this.shareOpen = true);
  readonly closeShare = (): void => void (this.shareOpen = false);

  readonly runMenuAction = (actionId: string): void => this.runAction(actionId, "menu");
  readonly runPaletteAction = (actionId: string): void => this.runAction(actionId, "palette");
  readonly editConnectorLabelAction = (): void => this.runAction("connector.edit_label");

  readonly closeContextMenu = (): void => void (this.contextMenu = null);
  readonly dismissDeletedNotice = (): void => void (this.meta = { ...this.meta, deletedNotice: null });

  readonly selectBoard = (boardId: string): void => {
    this.archiveCtrl.dismiss();
    this.meta = { ...this.meta, deletedNotice: null };
    void this.sessionManager?.switchBoard(boardId);
  };

  readonly handleDeletedActiveBoard = (boardId: string): void => void this.sessionManager?.handleDeletedBoard(boardId);
  readonly refreshMetadata = (): Promise<void> => this.sessionManager?.refreshMetadata() ?? Promise.resolve();

  readonly searchPaletteActions = (query: string): ActionDescriptor[] => [
    ...filterPaletteActions(this.bridge, query, this.isApple),
    ...buildBoardArchivePaletteActions({
      query,
      isGuest: this.bootSession.isGuest,
      readOnly: this.bootSession.readOnly,
      activeBoard: this.activeBoard,
    }),
  ];

  readonly editSelectedConnectorLabel = (): void => {
    const id = this.view.selectionOverlay.selected_ids[0];
    if (id) this.inlineEdit.set("connector", id);
  };

  readonly runAction = (actionId: string, source: InvocationSource = "toolbar"): void => {
    this.contextMenu = null;
    if (isBoardArchiveActionId(actionId)) {
      if (!this.bootSession.isGuest && !this.bootSession.readOnly) void this.archiveCtrl.toggleActiveBoard();
      return;
    }
    if (!this.bridge || !this.canvasEl) return;
    executeCanvasAction(
      actionId,
      {
        bridge: this.bridge,
        viewportW: this.canvasEl.clientWidth,
        viewportH: this.canvasEl.clientHeight,
        getPrefs: () => this.toolPrefs,
        togglePalette: () => this.togglePalette(),
        toggleUi: () => this.toggleUi(),
        onEditConnectorLabel: this.editSelectedConnectorLabel,
        syncUiSlice: this.syncUiSlice,
        markDirty: this.markDirty,
      },
      source,
    );
    if (actionId.startsWith("view.zoom_")) this.onCameraAction();
    if (actionId === "insert.live_frame") {
      const insertedId = this.view.selectionOverlay.selected_ids[0];
      if (insertedId) this.widgetCtrl.activateNode(insertedId);
    }
  };

  readonly handleDblClick = (e: MouseEvent): void => {
    if (!this.bridge || !this.canvasEl) return;
    runCanvasDoubleClick({
      e,
      canvasEl: this.canvasEl,
      bridge: this.bridge,
      onEditSection: (id) => this.inlineEdit.set("section", id),
      onEditConnector: (id) => this.inlineEdit.set("connector", id),
      onEditWidgetTitle: (id) => this.inlineEdit.set("widget", id),
      onActivateWidget: (nodeId) => this.widgetCtrl.activateNode(nodeId),
      onEditSession: (editSession) => {
        this.view = { ...this.view, editSession };
      },
      refreshProjection: this.refreshOverlayProjection,
    });
  };

  readonly handleContextMenu = (e: MouseEvent): void => {
    if (this.bootSession.readOnly || !this.bridge || !this.canvasEl) return;
    e.preventDefault();
    this.contextMenu = buildContextMenuState(this.bridge, this.canvasEl, e, this.isApple);
    this.refreshOverlayProjection();
  };

  readonly closeEditor = (): void => {
    if (!this.bridge || !this.view.editSession) return;
    this.bridge.canvas.callJson('{"op":"end_editing"}');
    this.vimSubMode = null;
    this.view = { ...this.view, editSession: null };
    this.syncUiSlice();
    this.markDirty();
  };

  readonly applyTextSplice = (splice: TextSpliceInput): void =>
    applyCardTextSplice(this.bridge, this.bootSession.readOnly, splice, this.commitAndDirty);

  readonly panViewportBy = (dx: number, dy: number): void =>
    panCanvasViewport(this.bridge, dx, dy, this.refreshAndDirty);

  readonly layoutMath = (latex: string, display: boolean): MathLayout | null =>
    this.bridge?.layoutMath(latex, display) ?? null;

  readonly setVimSubMode = (mode: VimSubMode | null): void => void (this.vimSubMode = mode);

  setResources(res: {
    bridge: CanvasBridge | null;
    renderer: SurfaceRenderer | null;
    sync: CanvasSyncHandle | null;
  }): void {
    this.bridge = res.bridge;
    this.renderer = res.renderer;
    this.syncTransport = res.sync;
    this.canLiveHtmlInCanvas = Boolean(res.renderer?.supportsHtmlInCanvas && supportsLiveHtmlInCanvas(this.canvasEl));
    res.renderer?.setLiveWidgetsYielded?.(this.liveWidgetsYielded);
    this.widgetBindings.syncOverlayCanvas(res.renderer);
  }

  readonly setMetadata = (m: { boards: BoardSummary[]; folders: FolderSummary[]; currentTitle: string }): void =>
    void (this.meta = { ...this.meta, boards: m.boards, folders: m.folders, title: m.currentTitle });
  readonly setSyncStatus = (syncStatus: SyncStatus, syncPending: number): void =>
    void (this.hud = { ...this.hud, syncStatus, syncPending });
  readonly setZoomPercent = (zoomPercent: number): void => void (this.hud = { ...this.hud, zoomPercent });
  readonly setContentOffscreen = (contentOffscreen: boolean): void => {
    if (this.hud.contentOffscreen !== contentOffscreen) this.hud = { ...this.hud, contentOffscreen };
  };
  onCameraAction: () => void = () => undefined;
  readonly setBoardDeletedNotice = (deletedNotice: string): void => void (this.meta = { ...this.meta, deletedNotice });
  readonly setGpuError = (gpuError: string): void => void (this.meta = { ...this.meta, gpuError });
  readonly setPeers = (remotePeers: PeerCursor[]): void => void (this.view = { ...this.view, remotePeers });
}
