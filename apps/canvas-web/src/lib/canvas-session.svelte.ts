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
  type PrefsActions,
  type SelectionStyleActions,
} from "#lib/canvas-actions";
import { resolveCanvasCursor } from "#lib/canvas-helpers";
import type { CanvasEditState } from "#lib/canvas-perf";
import {
  buildContextMenuState,
  type CanvasOverlaySnapshot,
  EMPTY_OVERLAY_SNAPSHOT,
  readOverlaySnapshot,
  readSyncUiSlice,
  runCanvasDoubleClick,
  syncInlineEdit,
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
  editingSectionId = $state<string | null>(null);
  editingConnectorId = $state<string | null>(null);
  editingWidgetId = $state<string | null>(null);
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
  wakeLoop: () => void = () => undefined;
  reportEmbeddedPresence?: ((screenX: number, screenY: number) => void) | undefined;
  importMediaFiles: (files: readonly File[]) => void = () => undefined;

  readonly onWidgetPointer = (widget: VisibleWidget, pt: WidgetPointerPayload): void => {
    const projected = projectWidgetPointToCanvas(widget, pt.x, pt.y);
    this.reportEmbeddedPresence?.(projected.x, projected.y);
  };

  readonly prefsActions: PrefsActions;
  readonly styleActions: SelectionStyleActions;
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

    const widgetBindings = createCanvasWidgetBindings({
      getBridge: () => this.bridge,
      getCanvasEl: () => this.canvasEl,
      getRenderer: () => this.renderer,
      getLiveFrames: () => this.liveFrameCoord,
      isActive: () => this.active,
      isReadOnly: () => this.bootSession.readOnly,
      isApple: () => this.isApple,
      isSelectReady: () => !this.bootSession.readOnly && this.toolMode === "select",
      isCaptureBusy: () => this.cameraMoving || this.canvasPointerDown || this.isDrawingInk,
      isCameraMoving: () => this.cameraMoving,
      getSelectedIds: () => this.view.selectionOverlay.selected_ids,
      setWidgetView: (next) => {
        this.widgetView = next;
      },
      onCanvasPointerActive: (down) => {
        this.canvasPointerDown = down;
        if (down) {
          this.renderer?.setLiveWidgetsYielded?.(true);
          this.widgetCtrl.noteActivity();
        } else this.widgetCtrl.noteIdle();
      },
      onOverlayChanged: () => {
        this.refreshOverlayProjection();
        this.markDirty();
      },
      onCommitUi: this.commitAndDirty,
    });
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

    const keyHandlers = this.buildKeyHandlers();
    this.onKeyDown = keyHandlers.onKeyDown;
    this.onKeyUp = keyHandlers.onKeyUp;
  }

  private buildKeyHandlers(): ReturnType<typeof createKeyHandlers> {
    return createKeyHandlers({
      getBridge: () => this.bridge,
      togglePalette: () => this.togglePalette(),
      toggleUi: this.toggleUi,
      onEditConnectorLabel: this.editSelectedConnectorLabel,
      setSpacePanning: (on) => {
        this.spacePanning = on;
      },
      syncUiSlice: this.syncUiSlice,
      markDirty: this.markDirty,
    });
  }

  readonly activeVimSubMode = $derived<VimSubMode | null>(
    this.toolPrefs.vim_mode &&
      (this.view.editSession !== null ||
        this.editingSectionId !== null ||
        this.editingConnectorId !== null ||
        this.editingWidgetId !== null)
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
    this.view.editSession !== null ||
      this.editingSectionId !== null ||
      this.editingConnectorId !== null ||
      this.editingWidgetId !== null ||
      this.widgetView.active !== null,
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
    this.view = readOverlaySnapshot(this.bridge, this.canvasEl, this.view.semanticNodes);
    this.widgetCtrl.refresh();
  };

  readonly syncUiSlice = (): void => {
    if (!this.bridge || !this.canvasEl) return;
    const next = readSyncUiSlice(this.bridge, this.canvasEl, {
      hud: this.hud,
      toolMode: this.toolMode,
      semanticNodes: this.view.semanticNodes,
    });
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
  readonly openPalette = (): void => this.togglePalette(true);
  readonly closePalette = (): void => this.togglePalette(false);
  readonly openSwitcher = (): void => void (this.switcherOpen = true);
  readonly closeSwitcher = (): void => void (this.switcherOpen = false);
  readonly openShare = (): void => void (this.shareOpen = true);
  readonly closeShare = (): void => void (this.shareOpen = false);

  readonly runMenuAction = (actionId: string): void => this.runAction(actionId, "menu");
  readonly runPaletteAction = (actionId: string): void => this.runAction(actionId, "palette");
  readonly editConnectorLabelAction = (): void => this.runAction("connector.edit_label");
  readonly commitSectionTitle = (id: string, title: string): void => this.commitInlineEdit("section", id, title);
  readonly cancelSectionEdit = (): void => this.setInlineEdit("section", null);
  readonly commitConnectorLabel = (id: string, label: string): void => this.commitInlineEdit("connector", id, label);
  readonly cancelConnectorEdit = (): void => this.setInlineEdit("connector", null);
  readonly commitWidgetTitle = (id: string, title: string): void => this.commitInlineEdit("widget", id, title);
  readonly cancelWidgetEdit = (): void => this.setInlineEdit("widget", null);

  readonly closeContextMenu = (): void => void (this.contextMenu = null);
  readonly dismissDeletedNotice = (): void => void (this.meta = { ...this.meta, deletedNotice: null });

  readonly selectBoard = (boardId: string): void => {
    this.meta = { ...this.meta, deletedNotice: null };
    void this.sessionManager?.switchBoard(boardId);
  };

  readonly handleDeletedActiveBoard = (boardId: string): void => {
    void this.sessionManager?.handleDeletedBoard(boardId);
  };

  readonly refreshMetadata = (): Promise<void> => this.sessionManager?.refreshMetadata() ?? Promise.resolve();

  readonly searchPaletteActions = (query: string): ActionDescriptor[] =>
    filterPaletteActions(this.bridge, query, this.isApple);

  readonly setInlineEdit = (
    kind: "section" | "connector" | "widget",
    id: string | null,
    shouldMarkDirty = true,
  ): void => {
    const next = syncInlineEdit(this.bridge, kind, id, shouldMarkDirty ? this.markDirty : undefined);
    if (kind === "section") this.editingSectionId = next;
    else if (kind === "connector") this.editingConnectorId = next;
    else this.editingWidgetId = next;
  };

  readonly commitInlineEdit = (kind: "section" | "connector" | "widget", id: string, value: string): void => {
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

  readonly editSelectedConnectorLabel = (): void => {
    const id = this.view.selectionOverlay.selected_ids[0];
    if (id) this.setInlineEdit("connector", id);
  };

  readonly runAction = (actionId: string, source: InvocationSource = "toolbar"): void => {
    if (!this.bridge || !this.canvasEl) return;
    this.contextMenu = null;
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
  };

  readonly handleDblClick = (e: MouseEvent): void => {
    if (!this.bridge || !this.canvasEl) return;
    runCanvasDoubleClick({
      e,
      canvasEl: this.canvasEl,
      bridge: this.bridge,
      onEditSection: (id) => this.setInlineEdit("section", id),
      onEditConnector: (id) => this.setInlineEdit("connector", id),
      onEditWidgetTitle: (id) => this.setInlineEdit("widget", id),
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

  readonly applyTextSplice = (splice: TextSpliceInput): void => {
    applyCardTextSplice(this.bridge, this.bootSession.readOnly, splice, this.commitAndDirty);
  };

  readonly layoutMath = (latex: string, display: boolean): MathLayout | null =>
    this.bridge?.layoutMath(latex, display) ?? null;

  readonly setVimSubMode = (mode: VimSubMode | null): void => {
    this.vimSubMode = mode;
  };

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

  setMetadata(meta: { boards: BoardSummary[]; folders: FolderSummary[]; currentTitle: string }): void {
    this.meta = { ...this.meta, boards: meta.boards, folders: meta.folders, title: meta.currentTitle };
  }

  setSyncStatus(syncStatus: SyncStatus, syncPending: number): void {
    this.hud = { ...this.hud, syncStatus, syncPending };
  }

  setZoomPercent(zoomPercent: number): void {
    this.hud = { ...this.hud, zoomPercent };
  }

  setBoardDeletedNotice(title: string): void {
    this.meta = { ...this.meta, deletedNotice: title };
  }

  setGpuError(message: string): void {
    this.meta = { ...this.meta, gpuError: message };
  }

  readonly setPeers = (remotePeers: PeerCursor[]): void => {
    this.view = { ...this.view, remotePeers };
  };
}
