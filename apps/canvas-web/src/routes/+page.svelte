<script lang="ts">
  import { onMount } from "svelte";
  import {
    type CanvasHudState,
    createKeyHandlers,
    createPrefsActions,
    createSelectionStyleActions,
    DEFAULT_HUD_STATE,
    executeCanvasAction,
    findSectionHeaderAt,
  } from "#lib/canvas-actions";
  import { mountCanvasRuntime, parseToolMode, renderCanvasFrame, resolveCanvasCursor } from "#lib/canvas-helpers";
  import {
    bindWidgetController,
    EMPTY_WIDGET_VIEW,
    type WidgetLayerActions,
    type WidgetViewState,
  } from "#lib/widget-session";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CanvasViewportLayers from "#lib/components/CanvasViewportLayers.svelte";
  import type { SurfaceRenderer } from "#lib/gpu/types";
  import { DEFAULT_BOOT_SESSION, isActionAllowedInReadOnly, type ResolvedBootSession } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import { saveUserPrefs } from "#lib/prefs-sync";
  import type { CanvasSyncTransport } from "#lib/sync";
  import {
    type ActionDescriptor,
    type CanvasBridge,
    type CanvasContextMenuState,
    DEFAULT_TOOL_PREFS,
    type EditSessionView,
    EMPTY_SELECTION_OVERLAY,
    type PeerCursor,
    type RenderedCard,
    type SelectionOverlayView,
    type SemanticNode,
    type TextSpliceInput,
    type ToolPrefsSnapshot,
    type VisibleSection,
  } from "#lib/wasm/bridge";

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let toolMode = $state<ToolMode>("select");
  let toolPrefs = $state<ToolPrefsSnapshot>(DEFAULT_TOOL_PREFS);
  let spacePanning = $state(false);
  let paletteOpen = $state(false);
  let contextMenu = $state<CanvasContextMenuState | null>(null);
  let isApple = $state(false);
  let hud = $state<CanvasHudState>(DEFAULT_HUD_STATE);
  let remotePeers = $state<PeerCursor[]>([]);
  let visibleCards = $state<RenderedCard[]>([]);
  let visibleSections = $state<VisibleSection[]>([]);
  let widgetView = $state<WidgetViewState>(EMPTY_WIDGET_VIEW);
  let editingSectionId = $state<string | null>(null);
  let selectionOverlay = $state<SelectionOverlayView>(EMPTY_SELECTION_OVERLAY);
  let editSession = $state<EditSessionView | null>(null);
  let semanticNodes = $state<SemanticNode[]>([]);
  let bootSession = $state<ResolvedBootSession>(DEFAULT_BOOT_SESSION);
  let shareOpen = $state(false);

  let bridge: CanvasBridge | null = null;
  let renderer: SurfaceRenderer | null = null;
  let syncTransport: CanvasSyncTransport | null = null;
  let hoverPos: { x: number; y: number } | null = null;
  let isDrawingInk = false;
  let dirty = true;

  const markDirty = (): void => {
    dirty = true;
  };
  const commitAndDirty = (): void => {
    syncUiSlice();
    dirty = true;
  };

  const widgetCtrl = bindWidgetController({
    getBridge: () => bridge,
    getViewport: () => (canvasEl ? { width: canvasEl.clientWidth, height: canvasEl.clientHeight } : null),
    onViewChange: (view) => (widgetView = view),
    onCommitUi: commitAndDirty,
  });

  const widgetActions: WidgetLayerActions = {
    onMessage: (id, raw) => widgetCtrl.handleSandboxMessage(id, raw),
    onTimeout: (id) => widgetCtrl.handleTimeout(id),
    onDone: () => widgetCtrl.deactivate(),
  };

  function refreshOverlayProjection(): void {
    if (!bridge || !canvasEl) return;
    remotePeers = bridge.readRemotePeers();
    visibleCards = bridge.readVisibleCards(canvasEl.clientWidth, canvasEl.clientHeight);
    visibleSections = bridge.readVisibleSections(canvasEl.clientWidth, canvasEl.clientHeight);
    selectionOverlay = bridge.readSelectionOverlay();
    editSession = bridge.readActiveEditSession();
    widgetCtrl.refresh();
  }

  function syncUiSlice(): void {
    if (!bridge) return;
    const c = bridge.canvas;
    const mode = parseToolMode(c.toolMode());
    if (mode) toolMode = mode;
    hud = {
      ...hud,
      zoomPercent: Math.round(c.cameraZoom() * 100),
      nodeCount: c.nodeCount(),
      canUndo: c.canUndo(),
      canRedo: c.canRedo(),
    };
    toolPrefs = bridge.readToolPrefs();
    refreshOverlayProjection();
    semanticNodes = bridge.readSemanticTree().reading_order;
    syncTransport?.flushOutbox();
  }

  function runAction(actionId: string): void {
    if (!bridge || !canvasEl || (bootSession.readOnly && !isActionAllowedInReadOnly(actionId))) return;
    contextMenu = null;
    executeCanvasAction(actionId, {
      bridge,
      viewportW: canvasEl.clientWidth,
      viewportH: canvasEl.clientHeight,
      getPrefs: () => toolPrefs,
      togglePalette: () => (paletteOpen = !paletteOpen),
      syncUiSlice,
      markDirty,
    });
  }

  function searchPaletteActions(query: string): ActionDescriptor[] {
    if (!bridge) return [];
    const list = bridge.searchActions(query, isApple);
    return bootSession.readOnly ? list.filter((item) => isActionAllowedInReadOnly(item.id)) : list;
  }

  const prefsActions = createPrefsActions((fn) => {
    if (!bridge) return;
    fn(bridge.canvas);
    toolPrefs = bridge.readToolPrefs();
    saveUserPrefs(toolPrefs);
    markDirty();
  });

  const styleActions = createSelectionStyleActions((fn) => {
    if (!bridge || bootSession.readOnly) return;
    fn(bridge.canvas);
    syncUiSlice();
    markDirty();
  });

  function handleCanvasDblClick(e: MouseEvent): void {
    if (bootSession.readOnly || !bridge || !canvasEl || toolMode !== "select") return;
    const rect = canvasEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const hitSection = findSectionHeaderAt(visibleSections, sx, sy);
    if (hitSection) {
      editingSectionId = hitSection.node_id;
      return;
    }
    if (widgetCtrl.activateAt(sx, sy)) return;
    const session = bridge.beginEditingAt(sx, sy);
    if (session) editSession = session;
    refreshOverlayProjection();
  }

  function handleCanvasContextMenu(e: MouseEvent): void {
    if (bootSession.readOnly || !bridge || !canvasEl) return;
    e.preventDefault();
    const rect = canvasEl.getBoundingClientRect();
    const actions = bridge.prepareContextMenuAt(e.clientX - rect.left, e.clientY - rect.top, isApple);
    refreshOverlayProjection();
    contextMenu = actions.length > 0 ? { x: e.clientX, y: e.clientY, actions } : null;
  }

  function handleEditorSplice(splice: TextSpliceInput): void {
    if (bootSession.readOnly || !bridge) return;
    bridge.canvas.applyTextSplice(splice.nodeId, splice.start, splice.delLen, splice.insert, splice.nextCaret);
    commitAndDirty();
  }

  function closeEditor(): void {
    if (!bridge || !editSession) return;
    bridge.canvas.endEditing();
    editSession = null;
    commitAndDirty();
  }

  function stepFrame(el: HTMLCanvasElement, dtSecs: number, isDark: boolean): void {
    if (!bridge) return;
    const step = bridge.canvas.stepPresence(dtSecs);
    if ((step & 1) !== 0) remotePeers = bridge.readRemotePeers();
    if ((step & 2) !== 0) dirty = true;
    if (!dirty || !renderer) return;
    dirty = false;
    const hideReticle =
      spacePanning || isDrawingInk || paletteOpen || editSession !== null || widgetView.active !== null;
    renderCanvasFrame({ el, bridge, renderer, isDark, hoverPos, toolMode, toolPrefs, hideReticle });
  }

  const keyHandlers = createKeyHandlers({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    togglePalette: () => (paletteOpen = !paletteOpen),
    setSpacePanning: (active) => (spacePanning = active),
    syncUiSlice,
    markDirty,
  });

  onMount(() => {
    if (!canvasEl) return;
    const el = canvasEl;
    isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    return mountCanvasRuntime({
      el,
      toolMode,
      inputBindings: {
        getBridge: () => bridge,
        getSync: () => syncTransport,
        getToolMode: () => toolMode,
        getSpacePanning: () => spacePanning,
        setSpacePanning: (active) => (spacePanning = active),
        setHoverPos: (pos) => (hoverPos = pos),
        setDrawingInk: (drawing) => (isDrawingInk = drawing),
        onDismissMenu: () => (contextMenu = null),
        onKeyDown: keyHandlers.onKeyDown,
        onKeyUp: keyHandlers.onKeyUp,
        onCameraMoved: () => {
          if (bridge) hud = { ...hud, zoomPercent: Math.round(bridge.canvas.cameraZoom() * 100) };
          refreshOverlayProjection();
          dirty = true;
        },
        onOverlayChanged: refreshOverlayProjection,
        onCommitUi: commitAndDirty,
        markDirty,
      },
      onSessionResolved: (boot) => (bootSession = boot),
      onStatusChange: (syncStatus, syncPending) => (hud = { ...hud, syncStatus, syncPending }),
      onRemoteUpdate: commitAndDirty,
      onAuthError: (reason) => (bootSession = { ...bootSession, guestError: reason }),
      onBooted: (session) => {
        ({ bridge, renderer, sync: syncTransport } = session);
        commitAndDirty();
      },
      onDirty: markDirty,
      onStep: (dtSecs, isDark) => stepFrame(el, dtSecs, isDark),
      onDispose: () => {
        widgetCtrl.reset();
        syncTransport?.dispose();
        renderer?.dispose();
        bridge?.dispose();
        syncTransport = renderer = bridge = null;
      },
    });
  });

  const canvasCursor = $derived(resolveCanvasCursor(spacePanning, toolMode, selectionOverlay.hover_cursor));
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
    {visibleSections}
    {editingSectionId}
    {visibleCards}
    {widgetView}
    {widgetActions}
    {selectionOverlay}
    {editSession}
    {remotePeers}
    vimMode={toolPrefs.vim_mode}
    layoutMath={(latex: string, display: boolean) => bridge?.layoutMath(latex, display) ?? null}
    onCommitSectionTitle={(id: string, title: string) => {
      editingSectionId = null;
      styleActions.setSectionTitle(id, title);
    }}
    onCancelSectionEdit={() => (editingSectionId = null)}
    onSplice={handleEditorSplice}
    onCloseEditor={closeEditor}
  />
  <CanvasChrome
    {bootSession}
    {toolMode}
    {toolPrefs}
    {selectionOverlay}
    isEditing={editSession !== null}
    editingTextStyle={editSession?.style ?? null}
    {contextMenu}
    {isApple}
    {hud}
    {shareOpen}
    {paletteOpen}
    {semanticNodes}
    {searchPaletteActions}
    onTogglePalette={(open: boolean) => (paletteOpen = open)}
    onCloseContextMenu={() => (contextMenu = null)}
    onToggleShare={(open: boolean) => (shareOpen = open)}
    onRunAction={runAction}
    {prefsActions}
    {styleActions}
  />
</main>
