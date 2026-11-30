<script lang="ts">
  import { onMount } from "svelte";
  import { type BoardMetaState, type BoardSessionManager, EMPTY_BOARD_META } from "#lib/board-session";
  import {
    applyCardTextSplice,
    type CanvasHudState,
    createKeyHandlers,
    DEFAULT_HUD_STATE,
    executeCanvasAction,
    filterPaletteActions,
  } from "#lib/canvas-actions";
  import { resolveCanvasCursor } from "#lib/canvas-helpers";
  import {
    buildContextMenuState,
    buildWidgetActions,
    type CanvasOverlaySnapshot,
    createPagePrefsAndStyle,
    EMPTY_OVERLAY_SNAPSHOT,
    readOverlaySnapshot,
    readSyncUiSlice,
    runCanvasDoubleClick,
    syncInlineEdit,
  } from "#lib/canvas-projection";
  import { mountCanvasRuntime } from "#lib/canvas-runtime";
  import type { InvocationSource } from "#lib/canvas-toast-state";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CanvasViewportLayers from "#lib/components/CanvasViewportLayers.svelte";
  import type { SurfaceRenderer } from "#lib/gpu/types";
  import { DEFAULT_BOOT_SESSION, isActionAllowedInReadOnly, type ResolvedBootSession } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import type { VimSubMode } from "#lib/live-preview";
  import type { CanvasSyncTransport } from "#lib/sync";
  import {
    type CanvasBridge,
    type CanvasContextMenuState,
    DEFAULT_TOOL_PREFS,
    type TextSpliceInput,
    type ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";
  import { bindWidgetController, EMPTY_WIDGET_VIEW, type WidgetViewState } from "#lib/widget-session";

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let toolMode = $state<ToolMode>("select");
  let toolPrefs = $state<ToolPrefsSnapshot>(DEFAULT_TOOL_PREFS);
  let spacePanning = $state(false);
  let paletteOpen = $state(false);
  let switcherOpen = $state(false);
  let contextMenu = $state<CanvasContextMenuState | null>(null);
  let isApple = $state(false);
  let hud = $state<CanvasHudState>(DEFAULT_HUD_STATE);
  let editingSectionId = $state<string | null>(null);
  let editingConnectorId = $state<string | null>(null);
  let vimSubMode = $state<VimSubMode | null>(null);
  let view = $state<CanvasOverlaySnapshot>(EMPTY_OVERLAY_SNAPSHOT);
  let widgetView = $state<WidgetViewState>(EMPTY_WIDGET_VIEW);
  let bootSession = $state<ResolvedBootSession>(DEFAULT_BOOT_SESSION);
  let shareOpen = $state(false);
  let meta = $state<BoardMetaState>(EMPTY_BOARD_META);

  let bridge: CanvasBridge | null = null;
  let renderer: SurfaceRenderer | null = null;
  let syncTransport: CanvasSyncTransport | null = null;
  let sessionManager: BoardSessionManager | null = null;
  let hoverPos: { x: number; y: number } | null = null;
  let isDrawingInk = false;
  let dirty = true;
  let wakeLoop: () => void = () => undefined;

  const markDirty = (): void => {
    dirty = true;
    wakeLoop();
  };
  const commitAndDirty = (): void => {
    syncUiSlice();
    markDirty();
  };

  const widgetCtrl = bindWidgetController({
    getBridge: () => bridge,
    getViewport: () => (canvasEl ? { width: canvasEl.clientWidth, height: canvasEl.clientHeight } : null),
    onViewChange: (next) => (widgetView = next),
    onCommitUi: commitAndDirty,
  });
  const widgetActions = buildWidgetActions(widgetCtrl);

  function setInlineEdit(kind: "section" | "connector", id: string | null, dirty = true): void {
    const next = syncInlineEdit(bridge, kind, id, dirty ? markDirty : undefined);
    if (kind === "section") editingSectionId = next;
    else editingConnectorId = next;
  }

  function commitInlineEdit(kind: "section" | "connector", id: string, value: string): void {
    if ((kind === "section" ? editingSectionId : editingConnectorId) !== id) return;
    setInlineEdit(kind, null);
    if (kind === "section") styleActions.setSectionTitle(id, value);
    else styleActions.setConnectorLabel(id, value);
  }

  function resetOverlays(): void {
    widgetCtrl.reset();
    widgetView = EMPTY_WIDGET_VIEW;
    setInlineEdit("section", null, false);
    setInlineEdit("connector", null, false);
    contextMenu = hoverPos = vimSubMode = null;
    paletteOpen = switcherOpen = shareOpen = isDrawingInk = spacePanning = false;
    view = EMPTY_OVERLAY_SNAPSHOT;
  }

  function refreshOverlayProjection(): void {
    if (!bridge || !canvasEl) return;
    view = readOverlaySnapshot(bridge, canvasEl, view.semanticNodes);
    widgetCtrl.refresh();
  }

  function syncUiSlice(): void {
    if (!bridge || !canvasEl) return;
    ({ toolMode, hud, toolPrefs, view } = readSyncUiSlice(bridge, canvasEl, {
      hud,
      toolMode,
      semanticNodes: view.semanticNodes,
    }));
    widgetCtrl.refresh();
    syncTransport?.flushOutbox();
  }

  function openSelectedConnectorLabel(): void {
    const id = view.selectionOverlay.selected_ids[0];
    if (id) setInlineEdit("connector", id);
  }

  function runAction(actionId: string, source: InvocationSource = "toolbar"): void {
    if (!bridge || !canvasEl || (bootSession.readOnly && !isActionAllowedInReadOnly(actionId))) return;
    contextMenu = null;
    const ctx = {
      bridge,
      viewportW: canvasEl.clientWidth,
      viewportH: canvasEl.clientHeight,
      getPrefs: () => toolPrefs,
      togglePalette: () => (paletteOpen = !paletteOpen),
      onEditConnectorLabel: openSelectedConnectorLabel,
      syncUiSlice,
      markDirty,
    };
    executeCanvasAction(actionId, ctx, source);
  }

  const { prefsActions, styleActions } = createPagePrefsAndStyle({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    setToolPrefs: (p) => (toolPrefs = p),
    syncUiSlice,
    markDirty,
  });

  function handleCanvasDblClick(e: MouseEvent): void {
    if (!bridge || !canvasEl) return;
    runCanvasDoubleClick({
      e,
      canvasEl,
      bridge,
      readOnly: bootSession.readOnly,
      toolMode,
      visibleSections: view.visibleSections,
      visibleConnectors: view.visibleConnectors,
      onEditSection: (id) => setInlineEdit("section", id),
      onEditConnector: (id) => setInlineEdit("connector", id),
      onActivateWidget: (sx, sy) => widgetCtrl.activateAt(sx, sy),
      onEditSession: (s) => (view = { ...view, editSession: s }),
      refreshProjection: refreshOverlayProjection,
    });
  }

  function handleCanvasContextMenu(e: MouseEvent): void {
    if (bootSession.readOnly || !bridge || !canvasEl) return;
    e.preventDefault();
    contextMenu = buildContextMenuState(bridge, canvasEl, e, isApple);
    refreshOverlayProjection();
  }

  function closeEditor(): void {
    if (!bridge || !view.editSession) return;
    bridge.canvas.endEditing();
    vimSubMode = null;
    view = { ...view, editSession: null };
    commitAndDirty();
  }

  const activeVimSubMode = $derived<VimSubMode | null>(
    toolPrefs.vim_mode && view.editSession !== null ? (vimSubMode ?? "normal") : null,
  );

  const isEditingAny = $derived(
    view.editSession !== null || editingSectionId !== null || editingConnectorId !== null || widgetView.active !== null,
  );

  const keyHandlers = createKeyHandlers({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    togglePalette: () => (paletteOpen = !paletteOpen),
    onEditConnectorLabel: openSelectedConnectorLabel,
    setSpacePanning: (active) => (spacePanning = active),
    syncUiSlice,
    markDirty,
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
      setSpacePanning: (active) => (spacePanning = active),
      getHoverPos: () => hoverPos,
      setHoverPos: (pos) => (hoverPos = pos),
      getHideReticle: () => spacePanning || isDrawingInk || paletteOpen || switcherOpen || isEditingAny,
      setDrawingInk: (drawing) => (isDrawingInk = drawing),
      getDirty: () => dirty,
      setDirty: (d) => (dirty = d),
      getToolPrefs: () => toolPrefs,
      onSessionResolved: (boot) => (bootSession = boot),
      onResourcesChanged: (res) => ({ bridge, renderer, sync: syncTransport } = res),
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
      onCameraMoved: () => {
        if (bridge) hud = { ...hud, zoomPercent: Math.round(bridge.canvas.cameraZoom() * 100) };
        refreshOverlayProjection();
        markDirty();
      },
      onOverlayChanged: refreshOverlayProjection,
      onCommitUi: commitAndDirty,
      onWakeReady: (wake) => (wakeLoop = wake),
    });
  });

  const canvasCursor = $derived(resolveCanvasCursor(spacePanning, toolMode, view.selectionOverlay.hover_cursor));
</script>

<main class="relative h-dvh w-dvw overflow-hidden bg-background text-foreground select-none">
  <canvas
    bind:this={canvasEl}
    class="block h-full w-full touch-none select-none [-webkit-touch-callout:none] [-webkit-user-select:none]"
    style:cursor={canvasCursor}
    ondblclick={handleCanvasDblClick}
    oncontextmenu={handleCanvasContextMenu}
  ></canvas>
  <CanvasViewportLayers
    readOnly={bootSession.readOnly}
    visibleSections={view.visibleSections}
    {editingSectionId}
    visibleConnectors={view.visibleConnectors}
    {editingConnectorId}
    {widgetView}
    {widgetActions}
    editSession={view.editSession}
    vimMode={toolPrefs.vim_mode}
    onVimSubModeChange={(mode: VimSubMode | null) => (vimSubMode = mode)}
    layoutMath={(latex: string, display: boolean) => bridge?.layoutMath(latex, display) ?? null}
    onCommitSectionTitle={(id: string, title: string) => commitInlineEdit("section", id, title)}
    onCancelSectionEdit={() => setInlineEdit("section", null)}
    onCommitConnectorLabel={(id: string, label: string) => commitInlineEdit("connector", id, label)}
    onCancelConnectorEdit={() => setInlineEdit("connector", null)}
    onSplice={(s: TextSpliceInput) => applyCardTextSplice(bridge, bootSession.readOnly, s, commitAndDirty)}
    onCloseEditor={closeEditor}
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
    onTogglePalette={(open: boolean) => (paletteOpen = open)}
    onToggleSwitcher={(open: boolean) => (switcherOpen = open)}
    onSelectBoard={(boardId: string) => {
      meta = { ...meta, deletedNotice: null };
      void sessionManager?.switchBoard(boardId);
    }}
    onDeletedActiveBoard={(boardId: string) => void sessionManager?.handleDeletedBoard(boardId)}
    onRefreshMetadata={() => sessionManager?.refreshMetadata() ?? Promise.resolve()}
    onDismissDeletedNotice={() => (meta = { ...meta, deletedNotice: null })}
    onCloseContextMenu={() => (contextMenu = null)}
    onToggleShare={(open: boolean) => (shareOpen = open)}
    onRunAction={runAction}
    {prefsActions}
    {styleActions}
  />
</main>
