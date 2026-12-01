<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { type BoardMetaState, type BoardSessionManager, EMPTY_BOARD_META } from "#lib/board-session";
  import {
    applyCardTextSplice,
    type CanvasHudState,
    createKeyHandlers,
    DEFAULT_HUD_STATE,
    filterPaletteActions,
  } from "#lib/canvas-actions";
  import { resolveCanvasCursor } from "#lib/canvas-helpers";
  import {
    type CanvasOverlaySnapshot,
    createCanvasUiHandlers,
    createPagePrefsAndStyle,
    EMPTY_OVERLAY_SNAPSHOT,
    readOverlaySnapshot,
    readSyncUiSlice,
    syncInlineEdit,
  } from "#lib/canvas-projection";
  import { type LiveAppFrameStatus, type LiveFrameCoordinator, mountCanvasRuntime } from "#lib/canvas-runtime";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CanvasViewportLayers from "#lib/components/CanvasViewportLayers.svelte";
  import type { SurfaceRenderer } from "#lib/gpu/types";
  import { DEFAULT_BOOT_SESSION, type ResolvedBootSession } from "#lib/guest";
  import { type CanvasHostConfig, openHostPalette, setCanvasHostConfig } from "#lib/host-config";
  import type { ToolMode } from "#lib/input";
  import { createCanvasWidgetBindings } from "#lib/canvas-widget-bindings";
  import type { VimSubMode } from "#lib/live-preview";
  import type { CanvasSyncTransport } from "#lib/sync";
  import {
    type CanvasBridge,
    type CanvasContextMenuState,
    DEFAULT_TOOL_PREFS,
    type TextSpliceInput,
    type ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";
  import { EMPTY_WIDGET_VIEW, type WidgetViewState } from "#lib/widget-session";

  const { active = true, hostConfig }: { active?: boolean | undefined; hostConfig?: CanvasHostConfig | undefined } =
    $props();
  setCanvasHostConfig(untrack(() => hostConfig));

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let toolMode = $state<ToolMode>("select");
  let toolPrefs = $state<ToolPrefsSnapshot>(DEFAULT_TOOL_PREFS);
  let spacePanning = $state(false);
  let paletteOpen = $state(false);
  let switcherOpen = $state(false);
  let shareOpen = $state(false);
  let isApple = $state(false);
  let contextMenu = $state<CanvasContextMenuState | null>(null);
  let editingSectionId = $state<string | null>(null);
  let editingConnectorId = $state<string | null>(null);
  let vimSubMode = $state<VimSubMode | null>(null);
  let hud = $state<CanvasHudState>(DEFAULT_HUD_STATE);
  let view = $state<CanvasOverlaySnapshot>(EMPTY_OVERLAY_SNAPSHOT);
  let widgetView = $state<WidgetViewState>(EMPTY_WIDGET_VIEW);
  let liveFrameStatuses = $state<ReadonlyMap<string, LiveAppFrameStatus>>(new Map());
  let bootSession = $state<ResolvedBootSession>(DEFAULT_BOOT_SESSION);
  let meta = $state<BoardMetaState>(EMPTY_BOARD_META);

  let bridge: CanvasBridge | null = null;
  let renderer: SurfaceRenderer | null = null;
  let syncTransport: CanvasSyncTransport | null = null;
  let sessionManager: BoardSessionManager | null = null;
  let liveFrameCoord: LiveFrameCoordinator | null = null;
  let hoverPos: { x: number; y: number } | null = null;
  let isDrawingInk = false;
  let dirty = true;
  let wakeLoop: () => void = () => undefined;

  const markDirty = (): void => ((dirty = true), wakeLoop());
  const commitAndDirty = (): void => (syncUiSlice(), markDirty());
  const togglePalette = (open?: boolean): void => {
    if (!openHostPalette(open)) paletteOpen = open ?? !paletteOpen;
  };
  const selectBoard = (boardId: string): void => (
    (meta = { ...meta, deletedNotice: null }),
    void sessionManager?.switchBoard(boardId)
  );

  const { widgetCtrl, widgetActions, widgetTap, setOverlayCanvas, syncOverlayCanvas, updateWidgetState } =
    createCanvasWidgetBindings({
      getBridge: () => bridge,
      getCanvasEl: () => canvasEl,
      getRenderer: () => renderer,
      getLiveFrames: () => liveFrameCoord,
      isActive: () => active,
      isSelectReady: () => !bootSession.readOnly && toolMode === "select",
      getSelectedIds: () => view.selectionOverlay.selected_ids,
      setWidgetView: (next) => (widgetView = next),
      onCommitUi: commitAndDirty,
    });

  const setInlineEdit = (kind: "section" | "connector", id: string | null, dirty = true): void => {
    const next = syncInlineEdit(bridge, kind, id, dirty ? markDirty : undefined);
    if (kind === "section") editingSectionId = next;
    else editingConnectorId = next;
  };
  const commitInlineEdit = (kind: "section" | "connector", id: string, value: string): void => {
    if ((kind === "section" ? editingSectionId : editingConnectorId) !== id) return;
    setInlineEdit(kind, null);
    if (kind === "section") styleActions.setSectionTitle(id, value);
    else styleActions.setConnectorLabel(id, value);
  };
  const refreshOverlayProjection = (): void => {
    if (!bridge || !canvasEl) return;
    view = readOverlaySnapshot(bridge, canvasEl, view.semanticNodes);
    widgetCtrl.refresh();
  };
  const syncUiSlice = (): void => {
    if (!bridge || !canvasEl) return;
    ({ toolMode, hud, toolPrefs, view } = readSyncUiSlice(bridge, canvasEl, {
      hud,
      toolMode,
      semanticNodes: view.semanticNodes,
    }));
    widgetCtrl.refresh();
    syncTransport?.flushOutbox();
  };
  const resetOverlays = (): void => {
    widgetCtrl.reset();
    widgetView = EMPTY_WIDGET_VIEW;
    setInlineEdit("section", null, false);
    setInlineEdit("connector", null, false);
    contextMenu = hoverPos = vimSubMode = null;
    paletteOpen = switcherOpen = shareOpen = isDrawingInk = spacePanning = false;
    view = EMPTY_OVERLAY_SNAPSHOT;
  };

  const { prefsActions, styleActions } = createPagePrefsAndStyle({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    setToolPrefs: (p) => (toolPrefs = p),
    syncUiSlice,
    markDirty,
  });

  const uiHandlers = createCanvasUiHandlers({
    getBridge: () => bridge,
    getCanvasEl: () => canvasEl,
    isReadOnly: () => bootSession.readOnly,
    isApple: () => isApple,
    getToolMode: () => toolMode,
    getToolPrefs: () => toolPrefs,
    getView: () => view,
    setView: (next) => (view = next),
    setContextMenu: (menu) => (contextMenu = menu),
    setVimSubMode: (mode) => (vimSubMode = mode),
    togglePalette: () => togglePalette(),
    onEditSection: (id) => setInlineEdit("section", id),
    onEditConnector: (id) => setInlineEdit("connector", id),
    onActivateWidget: (sx, sy) => widgetCtrl.activateAt(sx, sy),
    refreshProjection: refreshOverlayProjection,
    syncUiSlice,
    markDirty,
  });

  const activeVimSubMode = $derived<VimSubMode | null>(
    toolPrefs.vim_mode && view.editSession !== null ? (vimSubMode ?? "normal") : null,
  );
  const isEditingAny = $derived(
    view.editSession !== null || editingSectionId !== null || editingConnectorId !== null || widgetView.active !== null,
  );

  const keyHandlers = createKeyHandlers({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    togglePalette: () => togglePalette(),
    onEditConnectorLabel: uiHandlers.onEditConnectorLabel,
    setSpacePanning: (active) => (spacePanning = active),
    syncUiSlice,
    markDirty,
  });

  $effect(() => {
    const isActive = active;
    untrack(() => {
      if (isActive) {
        refreshOverlayProjection();
        markDirty();
      } else {
        contextMenu = null;
        spacePanning = false;
      }
      liveFrameCoord?.syncWidgets(widgetView.widgets, widgetView.active?.node_id ?? null, isActive);
    });
  });

  onMount(() => {
    if (!canvasEl) return;
    isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return mountCanvasRuntime(canvasEl, {
      getBridge: () => bridge,
      getRenderer: () => renderer,
      getSync: () => syncTransport,
      getToolMode: () => toolMode,
      getSpacePanning: () => spacePanning,
      setSpacePanning: (a) => (spacePanning = a),
      getHoverPos: () => hoverPos,
      setHoverPos: (pos) => (hoverPos = pos),
      getHideReticle: () => spacePanning || isDrawingInk || paletteOpen || switcherOpen || isEditingAny,
      setDrawingInk: (drawing) => (isDrawingInk = drawing),
      getDirty: () => dirty,
      setDirty: (d) => (dirty = d),
      getToolPrefs: () => toolPrefs,
      isActive: () => active,
      onSessionResolved: (boot) => (bootSession = boot),
      onResourcesChanged: (res) => (({ bridge, renderer, sync: syncTransport } = res), syncOverlayCanvas(renderer)),
      onBoardReady: commitAndDirty,
      onMetadataChanged: (m) => (meta = { ...meta, boards: m.boards, folders: m.folders, title: m.currentTitle }),
      onStatusChange: (syncStatus, syncPending) => (hud = { ...hud, syncStatus, syncPending }),
      onBoardDeletedNotice: (title) => (meta = { ...meta, deletedNotice: title }),
      onRendererError: (msg) => (meta = { ...meta, gpuError: msg }),
      onPeers: (remotePeers) => (view = { ...view, remotePeers }),
      onSessionManagerReady: (mgr) => (sessionManager = mgr),
      onResetOverlays: resetOverlays,
      onDismissMenu: () => (contextMenu = null),
      onKeyDown: keyHandlers.onKeyDown,
      onKeyUp: keyHandlers.onKeyUp,
      getView: () => view,
      setView: (next) => (view = next),
      setZoomPercent: (zoomPercent) => (hud = { ...hud, zoomPercent }),
      getEditState: () => ({
        isEditingAny,
        editingSectionId,
        editingConnectorId,
        hasActiveWidget: widgetView.active !== null,
      }),
      refreshWidgets: () => widgetCtrl.refresh(),
      onOverlayChanged: refreshOverlayProjection,
      onCommitUi: commitAndDirty,
      onWakeReady: (wake) => (wakeLoop = wake),
      onLiveFrameStatuses: (next) => (liveFrameStatuses = next),
      onLiveFramesReady: (coord) => (liveFrameCoord = coord),
      paletteBinding: {
        getActions: (q) => filterPaletteActions(bridge, q, isApple, bootSession.readOnly),
        runAction: (id) => uiHandlers.runAction(id, "palette"),
        getBoards: () => meta.boards,
        selectBoard,
      },
    });
  });

  const canvasCursor = $derived(resolveCanvasCursor(spacePanning, toolMode, view.selectionOverlay.hover_cursor));
</script>

<div class="relative h-full w-full overflow-hidden bg-background text-foreground select-none">
  <canvas
    bind:this={canvasEl}
    class="block h-full w-full touch-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
    style:cursor={canvasCursor}
    {...widgetTap}
    ondblclick={uiHandlers.handleDblClick}
    oncontextmenu={uiHandlers.handleContextMenu}
  ></canvas>
  <CanvasViewportLayers
    readOnly={bootSession.readOnly}
    visibleSections={view.visibleSections}
    {editingSectionId}
    visibleConnectors={view.visibleConnectors}
    {editingConnectorId}
    {widgetView}
    {widgetActions}
    {liveFrameStatuses}
    onUpdateWidgetState={updateWidgetState}
    editSession={view.editSession}
    vimMode={toolPrefs.vim_mode}
    onVimSubModeChange={(mode: VimSubMode | null) => (vimSubMode = mode)}
    layoutMath={(latex: string, display: boolean) => bridge?.layoutMath(latex, display) ?? null}
    onCommitSectionTitle={(id: string, title: string) => commitInlineEdit("section", id, title)}
    onCancelSectionEdit={() => setInlineEdit("section", null)}
    onCommitConnectorLabel={(id: string, label: string) => commitInlineEdit("connector", id, label)}
    onCancelConnectorEdit={() => setInlineEdit("connector", null)}
    onSplice={(s: TextSpliceInput) => applyCardTextSplice(bridge, bootSession.readOnly, s, commitAndDirty)}
    onCloseEditor={uiHandlers.closeEditor}
    onOverlayCanvas={setOverlayCanvas}
  />
  <CanvasChrome
    {bootSession}
    gpuError={meta.gpuError}
    {toolMode}
    {toolPrefs}
    selectionOverlay={view.selectionOverlay}
    remotePeers={view.remotePeers}
    isEditing={isEditingAny}
    editingTextStyle={view.editSession?.style ?? null}
    vimSubMode={activeVimSubMode}
    {contextMenu}
    {isApple}
    {hud}
    {shareOpen}
    {paletteOpen}
    {switcherOpen}
    currentBoardTitle={meta.title}
    boards={meta.boards}
    folders={meta.folders}
    boardDeletedNotice={meta.deletedNotice}
    semanticNodes={view.semanticNodes}
    searchPaletteActions={(q: string) => filterPaletteActions(bridge, q, isApple, bootSession.readOnly)}
    onTogglePalette={togglePalette}
    onToggleSwitcher={(open: boolean) => (switcherOpen = open)}
    onSelectBoard={selectBoard}
    onDeletedActiveBoard={(boardId: string) => void sessionManager?.handleDeletedBoard(boardId)}
    onRefreshMetadata={() => sessionManager?.refreshMetadata() ?? Promise.resolve()}
    onDismissDeletedNotice={() => (meta = { ...meta, deletedNotice: null })}
    onCloseContextMenu={() => (contextMenu = null)}
    onToggleShare={(open: boolean) => (shareOpen = open)}
    onRunAction={uiHandlers.runAction}
    {prefsActions}
    {styleActions}
  />
</div>
