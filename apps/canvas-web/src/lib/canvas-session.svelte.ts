import {
  type BoardArchiveController,
  buildBoardArchivePaletteActions,
  createBoardArchiveController,
  isBoardArchiveActionId,
} from "#lib/board-archive";
import { type BoardMetaState, type BoardSessionManager, EMPTY_BOARD_META } from "#lib/board-session";
import type { BoardSummary, FolderSummary } from "#lib/boards-api";
import {
  type CanvasHudState,
  createKeyHandlers,
  createPrefsActions,
  createSelectionStyleActions,
  DEFAULT_HUD_STATE,
  executeCanvasAction,
  type PrefsActions,
  type SelectionStyleActions,
} from "#lib/canvas-actions";
import {
  type CanvasEditState,
  type CanvasOverlaySnapshot,
  EMPTY_OVERLAY_SNAPSHOT,
  type InlineEditKind,
  readOverlaySnapshot,
  syncInlineEdit,
} from "#lib/canvas-perf";
import {
  type CanvasRuntimeSession,
  EMPTY_LIVE_FRAME_STATUSES,
  type LiveAppFrameStatus,
  type LiveFrameCoordinator,
  mountCanvasRuntime,
} from "#lib/canvas-runtime";
import type { InvocationSource } from "#lib/canvas-toast-state";
import { type CanvasWidgetBindings, createCanvasWidgetBindings } from "#lib/canvas-widget-bindings";
import { buildCommentCursorCss } from "#lib/comments";
import { CommentsSessionController } from "#lib/comments-session.svelte";
import { supportsLiveHtmlInCanvas } from "#lib/gpu/html-in-canvas-live";
import type { SurfaceRenderer } from "#lib/gpu/types";
import { DEFAULT_BOOT_SESSION, type ResolvedBootSession } from "#lib/guest";
import { hasNonSameOriginWsOverride, openHostPalette } from "#lib/host-config";
import type { RawKeyEvent, ToolMode } from "#lib/input";
import type { VimSubMode } from "#lib/live-preview";
import { saveUserPrefs } from "#lib/prefs-sync";
import { formatCanvasCursor } from "#lib/selection-overlay";
import type { CanvasSyncHandle, SyncStatus } from "#lib/sync";
import type { VisibleWidget } from "#lib/wasm/widget-types";
import { projectWidgetPointToCanvas, type WidgetPointerPayload } from "#lib/widget-live-budget";
import {
  type ActionDescriptor,
  type CanvasBridge,
  canvasCall,
  canvasCallVoid,
  type CanvasContextMenuState,
  DEFAULT_TOOL_PREFS,
  type MathLayout,
  type PeerCursor,
  type TextSpliceInput,
  type ToolPrefsSnapshot,
} from "#lib/wasm/bridge";
import { EMPTY_WIDGET_VIEW, type WidgetLayerActions, type WidgetViewState } from "#lib/widget-session";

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
  "comment",
]);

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
  visible = $state(true);
  editingSectionId = $state<string | null>(null);
  editingConnectorId = $state<string | null>(null);
  editingWidgetId = $state<string | null>(null);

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
  readonly archiveCtrl: BoardArchiveController;
  readonly commentsCtrl: CommentsSessionController;
  readonly widgetBindings: CanvasWidgetBindings;
  readonly widgetActions: WidgetLayerActions;
  readonly widgetTap: CanvasWidgetBindings["widgetTap"];
  readonly updateWidgetState: (id: string, json: string, sum?: string | null) => void;
  readonly resizeWidgetNode: (id: string, width: number, height: number) => void;
  readonly onKeyDown: (ev: RawKeyEvent) => boolean;
  readonly onKeyUp: (code: string, nowMs: number) => void;

  private readonly widgetCtrl: CanvasWidgetBindings["widgetCtrl"];

  constructor(initialActive = true, initialVisible = true) {
    this.active = initialActive;
    this.visible = initialVisible;
    const widgetBindings = createCanvasWidgetBindings(this);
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

    const keyHandlers = createKeyHandlers(this);
    this.onKeyDown = keyHandlers.onKeyDown;
    this.onKeyUp = keyHandlers.onKeyUp;

    this.commentsCtrl = new CommentsSessionController({
      getBridge: () => this.bridge,
      getViewport: () => ({
        width: this.viewportSize?.width ?? this.canvasEl?.clientWidth ?? 1280,
        height: this.viewportSize?.height ?? this.canvasEl?.clientHeight ?? 800,
      }),
      isReadOnly: () => this.bootSession.readOnly,
      onMutated: () => this.commitAndDirty(),
      onSelectCommentTool: () => this.runAction("tool.comment"),
      onReturnToSelectTool: () => this.runAction("tool.select"),
    });
  }

  readonly onCanvasPointerActive = (down: boolean): void => {
    this.canvasPointerDown = down;
    if (down) {
      this.renderer?.setLiveWidgetsYielded?.(true);
      this.widgetCtrl.noteActivity();
    } else this.widgetCtrl.noteIdle();
  };

  get isInlineEditing(): boolean {
    return this.editingSectionId !== null || this.editingConnectorId !== null || this.editingWidgetId !== null;
  }

  readonly setInlineEdit = (kind: InlineEditKind, id: string | null, shouldMarkDirty = true): void => {
    const next = syncInlineEdit(this.bridge, kind, id, shouldMarkDirty ? this.markDirty : undefined);
    if (kind === "section") this.editingSectionId = next;
    else if (kind === "connector") this.editingConnectorId = next;
    else this.editingWidgetId = next;
  };

  readonly commitInlineEdit = (kind: InlineEditKind, id: string, value: string): void => {
    const cur =
      kind === "section"
        ? this.editingSectionId
        : kind === "connector"
          ? this.editingConnectorId
          : this.editingWidgetId;
    if (cur !== id) return;
    this.setInlineEdit(kind, null);
    if (kind === "section") this.styleActions.setSectionTitle(id, value);
    else if (kind === "connector") this.styleActions.setConnectorLabel(id, value);
    else this.styleActions.setWidgetTitle(id, value);
  };

  readonly activeVimSubMode = $derived<VimSubMode | null>(
    this.toolPrefs.vim_mode && (this.view.editSession !== null || this.isInlineEditing)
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
    !this.visible || this.cameraMoving || this.canvasPointerDown || this.isDrawingInk || this.spacePanning,
  );

  readonly isEditingAny = $derived(
    this.view.editSession !== null || this.isInlineEditing || this.widgetView.active !== null,
  );

  readonly activeBoard = $derived<BoardSummary | null>(
    this.bootSession.isGuest ? null : (this.meta.boards.find((b) => b.id === this.bootSession.boardId) ?? null),
  );

  readonly canvasCursor = $derived(
    !this.spacePanning && (this.toolMode === "ink" || this.toolMode === "highlighter" || this.toolMode === "eraser")
      ? "none"
      : !this.spacePanning && this.toolMode === "comment"
        ? buildCommentCursorCss()
        : formatCanvasCursor(this.view.selectionOverlay.hover_cursor),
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
      editingSectionId: this.editingSectionId,
      editingConnectorId: this.editingConnectorId,
      hasActiveWidget: this.widgetView.active !== null || this.editingWidgetId !== null || hasDomWidget,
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
      this.markDirty();
    } else {
      this.contextMenu = null;
      this.spacePanning = false;
    }
  }

  setVisible(isVisible: boolean): void {
    this.visible = isVisible;
    if (isVisible) {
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
      isVisible,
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

  readonly refreshComments = (): void => {
    this.commentsCtrl.refreshPins();
  };

  readonly openDraftCommentAt = (screenX: number, screenY: number): void => {
    this.commentsCtrl.openDraftAt(screenX, screenY);
  };

  readonly closeCommentPopover = (): void => {
    if (this.commentsCtrl.hasOpenComposerOrPopover) {
      this.commentsCtrl.closePopover();
    }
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
    this.commentsCtrl.refreshPins();
  };

  readonly syncUiSlice = (): void => {
    if (!this.bridge || !this.canvasEl) return;
    const c = this.bridge.canvas;
    const rawTool = canvasCall<string>(c, "tool_mode", undefined, "");
    if (VALID_TOOL_MODES.has(rawTool as ToolMode)) this.toolMode = rawTool as ToolMode;
    this.hud = {
      ...this.hud,
      zoomPercent: Math.round(c.cameraZoom() * 100),
      nodeCount: canvasCall<number>(c, "node_count", undefined, 0),
      contentOffscreen: typeof c.isContentOffscreen === "function" ? c.isContentOffscreen() : false,
      canUndo: canvasCall<boolean>(c, "can_undo", undefined, false),
      canRedo: canvasCall<boolean>(c, "can_redo", undefined, false),
    };
    this.toolPrefs = this.bridge.readToolPrefs();
    this.view = readOverlaySnapshot(
      this.bridge,
      this.canvasEl,
      this.bridge.readSemanticNodesIfChanged(this.view.semanticNodes),
      this.viewportSize,
    );
    this.widgetCtrl.refresh();
    this.commentsCtrl.refreshAll();
    this.syncTransport?.flushOutbox();
  };

  readonly resetOverlays = (): void => {
    this.widgetBindings.resetGestures();
    this.widgetCtrl.reset();
    this.commentsCtrl.reset();
    this.widgetView = EMPTY_WIDGET_VIEW;
    this.setInlineEdit("section", null, false);
    this.setInlineEdit("connector", null, false);
    this.setInlineEdit("widget", null, false);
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

  readonly closeContextMenu = (): void => void (this.contextMenu = null);

  readonly selectBoard = (boardId: string): void => {
    this.archiveCtrl.dismiss();
    this.meta = { ...this.meta, deletedNotice: null };
    void this.sessionManager?.switchBoard(boardId);
  };

  readonly handleDeletedActiveBoard = (boardId: string): void => void this.sessionManager?.handleDeletedBoard(boardId);
  readonly refreshMetadata = (): Promise<void> => this.sessionManager?.refreshMetadata() ?? Promise.resolve();

  readonly searchPaletteActions = (query: string): ActionDescriptor[] => [
    ...(this.bridge ? this.bridge.searchActions(query, this.isApple) : []),
    ...buildBoardArchivePaletteActions({
      query,
      isGuest: this.bootSession.isGuest,
      readOnly: this.bootSession.readOnly,
      activeBoard: this.activeBoard,
    }),
  ];

  readonly editSelectedConnectorLabel = (): void => {
    const id = this.view.selectionOverlay.selected_ids[0];
    if (id) this.setInlineEdit("connector", id);
  };

  readonly runAction = (actionId: string, source: InvocationSource = "toolbar"): void => {
    this.contextMenu = null;
    if (isBoardArchiveActionId(actionId)) {
      if (!this.bootSession.isGuest && !this.bootSession.readOnly) void this.archiveCtrl.toggleActiveBoard();
      return;
    }
    if (!this.bridge || !this.canvasEl) return;
    executeCanvasAction(actionId, this, source);
    if (actionId.startsWith("view.zoom_")) this.onCameraAction();
    if (actionId === "insert.live_frame") {
      const insertedId = this.view.selectionOverlay.selected_ids[0];
      if (insertedId) this.widgetCtrl.activateNode(insertedId);
    }
  };

  readonly handleDblClick = (e: MouseEvent): void => {
    if (!this.bridge || !this.canvasEl) return;
    const rect = this.canvasEl.getBoundingClientRect();
    const hit = this.bridge.resolveDoubleClickAt(e.clientX - rect.left, e.clientY - rect.top);
    switch (hit.kind) {
      case "edit_section":
        this.setInlineEdit("section", hit.node_id);
        return;
      case "edit_connector":
        this.setInlineEdit("connector", hit.node_id);
        return;
      case "edit_widget_title":
        this.setInlineEdit("widget", hit.node_id);
        return;
      case "activate_widget":
        this.widgetCtrl.activateNode(hit.node_id);
        return;
      case "edit_card":
        this.view = { ...this.view, editSession: hit.session };
        this.refreshOverlayProjection();
        return;
      case "entered_group":
        this.refreshOverlayProjection();
        return;
      case "none":
        return;
    }
  };

  readonly handleContextMenu = (e: MouseEvent): void => {
    if (this.bootSession.readOnly || !this.bridge || !this.canvasEl) return;
    e.preventDefault();
    const rect = this.canvasEl.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const actions = this.bridge.prepareContextMenuAt(x, y, this.isApple);
    this.contextMenu = actions.length > 0 ? { x, y, actions } : null;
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

  readonly applyTextSplice = (splice: TextSpliceInput): void => {
    if (this.bootSession.readOnly || !this.bridge) return;
    canvasCallVoid(this.bridge.canvas, "apply_text_splice", {
      node_id: splice.nodeId,
      utf16_start: splice.start,
      utf16_delete_len: splice.delLen,
      insert_text: splice.insert,
      next_caret: splice.nextCaret,
    });
    this.commitAndDirty();
  };

  readonly panViewportBy = (dx: number, dy: number): void => {
    if (!this.bridge || !Number.isFinite(dx) || !Number.isFinite(dy)) return;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    this.bridge.canvas.pan(dx, dy);
    this.refreshAndDirty();
  };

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
