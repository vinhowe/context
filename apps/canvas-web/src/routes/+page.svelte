<script lang="ts">
  import { onMount } from "svelte";
  import { type BoardSessionManager, createBoardSessionManager } from "#lib/board-session";
  import type { BoardSummary, FolderSummary } from "#lib/boards-api";
  import {
    buildContextMenuState,
    type CanvasHudState,
    type CanvasOverlaySnapshot,
    createKeyHandlers,
    createPrefsActions,
    createSelectionStyleActions,
    DEFAULT_HUD_STATE,
    EMPTY_OVERLAY_SNAPSHOT,
    executeCanvasAction,
    readHudSlice,
    readOverlaySnapshot,
    resolveDoubleClickEdit,
  } from "#lib/canvas-actions";
  import {
    buildInputController,
    createBrowserBoardDeps,
    createCanvasRafLoop,
    parseToolMode,
    renderCanvasFrame,
    resolveCanvasCursor,
  } from "#lib/canvas-helpers";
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
    type TextSpliceInput,
    type ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";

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
  let view = $state<CanvasOverlaySnapshot>(EMPTY_OVERLAY_SNAPSHOT);
  let bootSession = $state<ResolvedBootSession>(DEFAULT_BOOT_SESSION);
  let shareOpen = $state(false);
  let meta = $state<{ boards: BoardSummary[]; folders: FolderSummary[]; title: string; deletedNotice: string | null }>({
    boards: [],
    folders: [],
    title: "Home",
    deletedNotice: null,
  });

  let bridge: CanvasBridge | null = null;
  let renderer: SurfaceRenderer | null = null;
  let syncTransport: CanvasSyncTransport | null = null;
  let sessionManager: BoardSessionManager | null = null;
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

  function resetOverlays(): void {
    editingSectionId = contextMenu = hoverPos = null;
    paletteOpen = switcherOpen = shareOpen = isDrawingInk = spacePanning = false;
    view = EMPTY_OVERLAY_SNAPSHOT;
  }

  function refreshOverlayProjection(): void {
    if (!bridge || !canvasEl) return;
    view = readOverlaySnapshot(bridge, canvasEl, view.semanticNodes);
  }

  function syncUiSlice(): void {
    if (!bridge || !canvasEl) return;
    const mode = parseToolMode(bridge.canvas.toolMode());
    if (mode) toolMode = mode;
    hud = readHudSlice(bridge, hud);
    toolPrefs = bridge.readToolPrefs();
    view = readOverlaySnapshot(bridge, canvasEl, bridge.readSemanticTree().reading_order);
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
    const res = resolveDoubleClickEdit(bridge, canvasEl, view.visibleSections, e);
    if (res.sectionId) editingSectionId = res.sectionId;
    else if (res.editSession) view = { ...view, editSession: res.editSession };
    refreshOverlayProjection();
  }

  function handleCanvasContextMenu(e: MouseEvent): void {
    if (bootSession.readOnly || !bridge || !canvasEl) return;
    e.preventDefault();
    contextMenu = buildContextMenuState(bridge, canvasEl, e, isApple);
    refreshOverlayProjection();
  }

  function handleEditorSplice(splice: TextSpliceInput): void {
    if (bootSession.readOnly || !bridge) return;
    bridge.canvas.applyTextSplice(splice.nodeId, splice.start, splice.delLen, splice.insert, splice.nextCaret);
    commitAndDirty();
  }

  function closeEditor(): void {
    if (!bridge || !view.editSession) return;
    bridge.canvas.endEditing();
    view = { ...view, editSession: null };
    commitAndDirty();
  }

  function stepFrame(el: HTMLCanvasElement, dtSecs: number, isDark: boolean): void {
    if (!bridge) return;
    const step = bridge.canvas.stepPresence(dtSecs);
    if ((step & 1) !== 0) view = { ...view, remotePeers: bridge.readRemotePeers() };
    if ((step & 2) !== 0) dirty = true;
    if (!dirty || !renderer) return;
    dirty = false;
    const hideReticle = spacePanning || isDrawingInk || paletteOpen || switcherOpen || view.editSession !== null;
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

  function attachInput(el: HTMLCanvasElement): ReturnType<typeof buildInputController> {
    const input = buildInputController(el, {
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
    });
    input.attach();
    return input;
  }

  onMount(() => {
    if (!canvasEl) return;
    const el = canvasEl;
    isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const abort = new AbortController();
    const input = attachInput(el);
    const mgr = createBoardSessionManager(createBrowserBoardDeps(), {
      getToolMode: () => toolMode,
      onSessionResolved: (boot) => (bootSession = boot),
      onResourcesChanged: (res) => ({ bridge, renderer, sync: syncTransport } = res),
      onBoardReady: commitAndDirty,
      onMetadataChanged: (m) => (meta = { ...meta, boards: m.boards, folders: m.folders, title: m.currentTitle }),
      onStatusChange: (syncStatus, syncPending) => (hud = { ...hud, syncStatus, syncPending }),
      onRemoteUpdate: commitAndDirty,
      onBoardDeletedNotice: (title) => (meta = { ...meta, deletedNotice: title }),
      resetOverlays,
      resetInput: () => input.resetForBoardSwitch(),
    });
    sessionManager = mgr;
    const loop = createCanvasRafLoop({
      signal: abort.signal,
      input,
      onDirty: markDirty,
      onStep: (dtSecs, isDark) => stepFrame(el, dtSecs, isDark),
    });
    void mgr.start(el).then((ok) => {
      if (ok && !abort.signal.aborted) loop.start();
    });
    return () => {
      abort.abort();
      loop.stop();
      input.detach();
      mgr.destroy();
      sessionManager = null;
    };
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
    visibleCards={view.visibleCards}
    selectionOverlay={view.selectionOverlay}
    editSession={view.editSession}
    remotePeers={view.remotePeers}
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
    selectionOverlay={view.selectionOverlay}
    isEditing={view.editSession !== null}
    editingTextStyle={view.editSession?.style ?? null}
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
    {searchPaletteActions}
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
