<script lang="ts">
  import { onMount } from "svelte";
  import {
    type CanvasHudState,
    createKeyHandlers,
    createPrefsActions,
    createSelectionStyleActions,
    DEFAULT_HUD_STATE,
    executeCanvasAction,
    readCanvasProjection,
    readHudState,
    runCanvasDoubleClick,
  } from "#lib/canvas-actions";
  import { parseToolMode, resolveCanvasCursor } from "#lib/canvas-helpers";
  import { mountCanvasRuntime } from "#lib/canvas-runtime";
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
    type VisibleConnector,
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
  let editingSectionId = $state<string | null>(null);
  let visibleConnectors = $state<VisibleConnector[]>([]);
  let editingConnectorId = $state<string | null>(null);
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

  function refreshOverlayProjection(): void {
    if (!bridge || !canvasEl) return;
    ({ remotePeers, visibleCards, visibleSections, visibleConnectors, selectionOverlay, editSession } =
      readCanvasProjection(bridge, canvasEl));
  }

  function syncUiSlice(): void {
    if (!bridge) return;
    const mode = parseToolMode(bridge.canvas.toolMode());
    if (mode) toolMode = mode;
    hud = readHudState(bridge, hud);
    toolPrefs = bridge.readToolPrefs();
    refreshOverlayProjection();
    semanticNodes = bridge.readSemanticTree().reading_order;
    syncTransport?.flushOutbox();
  }

  function openSelectedConnectorLabel(): void {
    const id = selectionOverlay.selected_ids[0];
    if (id) editingConnectorId = id;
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
      onEditConnectorLabel: openSelectedConnectorLabel,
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
    if (!bridge || !canvasEl) return;
    runCanvasDoubleClick({
      e,
      canvasEl,
      bridge,
      readOnly: bootSession.readOnly,
      toolMode,
      visibleSections,
      visibleConnectors,
      onEditSection: (id) => (editingSectionId = id),
      onEditConnector: (id) => (editingConnectorId = id),
      onEditSession: (s) => (editSession = s),
      refreshProjection: refreshOverlayProjection,
    });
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

  const isEditingAny = $derived(editSession !== null || editingSectionId !== null || editingConnectorId !== null);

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
      getHideReticle: () => spacePanning || isDrawingInk || paletteOpen || isEditingAny,
      setDrawingInk: (drawing) => (isDrawingInk = drawing),
      getDirty: () => dirty,
      setDirty: (d) => (dirty = d),
      getToolPrefs: () => toolPrefs,
      onSessionResolved: (boot) => (bootSession = boot),
      onStatusChange: (syncStatus, syncPending) => (hud = { ...hud, syncStatus, syncPending }),
      onAuthError: (reason) => (bootSession = { ...bootSession, guestError: reason }),
      onPeers: (peers) => (remotePeers = peers),
      onSessionReady: (session) => {
        ({ bridge, renderer, sync: syncTransport } = session);
        commitAndDirty();
      },
      onDisposeSession: () => {
        syncTransport?.dispose();
        renderer?.dispose();
        bridge?.dispose();
        syncTransport = renderer = bridge = null;
      },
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
    {visibleConnectors}
    {editingConnectorId}
    {visibleCards}
    {selectionOverlay}
    {editSession}
    {remotePeers}
    vimMode={toolPrefs.vim_mode}
    layoutMath={(latex: string, display: boolean) => bridge?.layoutMath(latex, display) ?? null}
    onCommitSectionTitle={(id: string, title: string) => {
      if (editingSectionId !== id) return;
      editingSectionId = null;
      styleActions.setSectionTitle(id, title);
    }}
    onCancelSectionEdit={() => (editingSectionId = null)}
    onCommitConnectorLabel={(id: string, label: string) => {
      if (editingConnectorId !== id) return;
      editingConnectorId = null;
      styleActions.setConnectorLabel(id, label);
    }}
    onCancelConnectorEdit={() => (editingConnectorId = null)}
    onSplice={handleEditorSplice}
    onCloseEditor={closeEditor}
  />
  <CanvasChrome
    {bootSession}
    {toolMode}
    {toolPrefs}
    {selectionOverlay}
    isEditing={isEditingAny}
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
