<script lang="ts">
  import { onMount } from "svelte";
  import {
    buildInputController,
    createCanvasRafLoop,
    createKeyHandlers,
    downloadFlightTrace,
    loadCanvasRuntime,
    renderCanvasFrame,
  } from "#lib/canvas-helpers";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import CardLayer from "#lib/components/CardLayer.svelte";
  import PeerCursors from "#lib/components/PeerCursors.svelte";
  import type { RendererBackend, SurfaceRenderer } from "#lib/gpu/types";
  import {
    DEFAULT_BOOT_SESSION,
    isActionAllowedInReadOnly,
    type ResolvedBootSession,
    resolveBootSession,
  } from "#lib/guest";
  import type { ToolMode } from "#lib/input";
  import { saveUserPrefs, setGuestSessionMode } from "#lib/prefs-sync";
  import { CanvasSyncTransport, type SyncStatus } from "#lib/sync";
  import {
    type ActionDescriptor,
    type CanvasBridge,
    DEFAULT_TOOL_PREFS,
    type EditSessionView,
    type EraserMode,
    type PeerCursor,
    type RenderedCard,
    type SemanticNode,
    type TextSpliceInput,
    type ToolPrefsSnapshot,
  } from "#lib/wasm/bridge";

  let canvasEl: HTMLCanvasElement | undefined = $state();
  let backend = $state<RendererBackend>("booting");
  let toolMode = $state<ToolMode>("select");
  let toolPrefs = $state<ToolPrefsSnapshot>(DEFAULT_TOOL_PREFS);
  let spacePanning = $state(false);
  let paletteOpen = $state(false);
  let isApple = $state(false);
  let zoomPercent = $state(100);
  let nodeCount = $state(0);
  let canUndo = $state(false);
  let canRedo = $state(false);
  let syncStatus = $state<SyncStatus>("idle");
  let syncPending = $state(0);
  let remotePeers = $state<PeerCursor[]>([]);
  let visibleCards = $state<RenderedCard[]>([]);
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

  function markDirty(): void {
    dirty = true;
  }

  function refreshOverlayProjection(): void {
    if (!bridge || !canvasEl) return;
    remotePeers = bridge.readRemotePeers();
    visibleCards = bridge.readVisibleCards(canvasEl.clientWidth, canvasEl.clientHeight);
    editSession = bridge.readActiveEditSession();
  }

  function syncUiSlice(): void {
    if (!bridge) return;
    const c = bridge.canvas;
    const mode = c.toolMode();
    if (mode === "select" || mode === "ink" || mode === "eraser") toolMode = mode;
    zoomPercent = Math.round(c.cameraZoom() * 100);
    nodeCount = c.nodeCount();
    canUndo = c.canUndo();
    canRedo = c.canRedo();
    toolPrefs = bridge.readToolPrefs();
    refreshOverlayProjection();
    semanticNodes = bridge.readSemanticTree().reading_order;
    syncTransport?.flushOutbox();
  }

  function runAction(actionId: string): void {
    if (!bridge || !canvasEl || (bootSession.readOnly && !isActionAllowedInReadOnly(actionId))) return;
    const effect = bridge.canvas.runAction(actionId, canvasEl.clientWidth, canvasEl.clientHeight);
    if (effect === "open_palette") {
      paletteOpen = !paletteOpen;
      return;
    }
    if (effect === "export_trace") {
      downloadFlightTrace(bridge);
      return;
    }
    const prevVim = toolPrefs.vim_mode;
    syncUiSlice();
    if (toolPrefs.vim_mode !== prevVim || actionId.startsWith("eraser.") || actionId.startsWith("pen.")) {
      saveUserPrefs(toolPrefs);
    }
    markDirty();
  }

  function searchPaletteActions(query: string): ActionDescriptor[] {
    if (!bridge) return [];
    const list = bridge.searchActions(query, isApple);
    return bootSession.readOnly ? list.filter((item) => isActionAllowedInReadOnly(item.id)) : list;
  }

  function updatePrefs(fn: (c: CanvasBridge["canvas"]) => void): void {
    if (!bridge) return;
    fn(bridge.canvas);
    toolPrefs = bridge.readToolPrefs();
    saveUserPrefs(toolPrefs);
    markDirty();
  }

  function handleCanvasDblClick(e: MouseEvent): void {
    if (bootSession.readOnly || !bridge || !canvasEl || toolMode !== "select") return;
    const rect = canvasEl.getBoundingClientRect();
    const session = bridge.beginEditingAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!session) return;
    editSession = session;
    refreshOverlayProjection();
  }

  function handleEditorSplice(splice: TextSpliceInput): void {
    if (bootSession.readOnly || !bridge) return;
    bridge.canvas.applyTextSplice(splice.nodeId, splice.start, splice.delLen, splice.insert, splice.nextCaret);
    syncUiSlice();
    dirty = true;
  }

  function closeEditor(): void {
    if (!bridge || !editSession) return;
    bridge.canvas.endEditing();
    editSession = null;
    syncUiSlice();
    dirty = true;
  }

  const keyHandlers = createKeyHandlers({
    getBridge: () => bridge,
    isReadOnly: () => bootSession.readOnly,
    togglePalette: () => (paletteOpen = !paletteOpen),
    setSpacePanning: (active) => (spacePanning = active),
    syncUiSlice,
    markDirty,
  });

  function stepFrame(el: HTMLCanvasElement, dtSecs: number, isDark: boolean): void {
    if (!bridge) return;
    const step = bridge.canvas.stepPresence(dtSecs);
    if ((step & 1) !== 0) remotePeers = bridge.readRemotePeers();
    if ((step & 2) !== 0) dirty = true;
    if (!dirty || !renderer) return;
    dirty = false;
    renderCanvasFrame({
      el,
      bridge,
      renderer,
      hoverPos,
      toolMode,
      toolPrefs,
      isDark,
      hidden: spacePanning || isDrawingInk || paletteOpen || editSession !== null,
    });
  }

  async function bootCanvas(el: HTMLCanvasElement, signal: AbortSignal, startLoop: () => void): Promise<void> {
    const session = await resolveBootSession();
    bootSession = session;
    setGuestSessionMode(session.isGuest);
    if (session.guestError) return;
    const runtime = await loadCanvasRuntime(el, session.boardId, signal);
    if (!runtime) return;
    bridge = runtime.bridge;
    renderer = runtime.renderer;
    backend = renderer.backend;
    bridge.canvas.setToolMode(session.readOnly ? "select" : toolMode);
    syncTransport = new CanvasSyncTransport(
      bridge,
      session.boardId,
      {
        onStatusChange: (status, pending) => {
          syncStatus = status;
          syncPending = pending;
        },
        onRemoteUpdate: () => {
          syncUiSlice();
          markDirty();
        },
        onAuthError: (reason) => (bootSession = { ...bootSession, guestError: reason }),
      },
      { isGuest: session.isGuest, displayName: session.nickname },
    );
    syncTransport.start();
    syncUiSlice();
    markDirty();
    startLoop();
  }

  function attachInput(el: HTMLCanvasElement): ReturnType<typeof buildInputController> {
    const input = buildInputController(el, {
      getBridge: () => bridge,
      getSync: () => syncTransport,
      getToolMode: () => toolMode,
      getSpacePanning: () => spacePanning,
      setSpacePanning: (active) => (spacePanning = active),
      setHoverPos: (pos) => (hoverPos = pos),
      setDrawingInk: (drawing) => (isDrawingInk = drawing),
      onKeyDown: keyHandlers.onKeyDown,
      onKeyUp: keyHandlers.onKeyUp,
      onCameraMoved: () => {
        if (bridge) {
          zoomPercent = Math.round(bridge.canvas.cameraZoom() * 100);
          refreshOverlayProjection();
        }
        dirty = true;
      },
      onCommitUi: () => {
        syncUiSlice();
        dirty = true;
      },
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
    const loop = createCanvasRafLoop({
      el,
      signal: abort.signal,
      input,
      onDirty: markDirty,
      onStep: (dtSecs, isDark) => stepFrame(el, dtSecs, isDark),
    });
    void bootCanvas(el, abort.signal, loop.start);
    return () => {
      abort.abort();
      loop.stop();
      input.detach();
      syncTransport?.dispose();
      renderer?.dispose();
      bridge?.dispose();
      syncTransport = renderer = bridge = null;
    };
  });

  const cursorClass = $derived(
    spacePanning ? "cursor-grab" : toolMode === "ink" || toolMode === "eraser" ? "cursor-none" : "cursor-default",
  );
</script>

<main class="relative h-screen w-screen overflow-hidden bg-background text-foreground">
  <canvas bind:this={canvasEl} class="block h-full w-full touch-none {cursorClass}" ondblclick={handleCanvasDblClick}
  ></canvas>
  <CardLayer cards={visibleCards} />
  {#if editSession}
    <CardEditorOverlay
      session={editSession}
      layoutMath={(latex: string, display: boolean) => bridge?.layoutMath(latex, display) ?? null}
      vimMode={toolPrefs.vim_mode}
      onSplice={handleEditorSplice}
      onClose={closeEditor}
    />
  {/if}
  <PeerCursors peers={remotePeers} />
  <CanvasChrome
    boardId={bootSession.boardId}
    {backend}
    {toolMode}
    {toolPrefs}
    {isApple}
    {zoomPercent}
    {nodeCount}
    {canUndo}
    {canRedo}
    {syncStatus}
    {syncPending}
    peerCount={remotePeers.length}
    isGuest={bootSession.isGuest}
    readOnly={bootSession.readOnly}
    guestError={bootSession.guestError}
    {shareOpen}
    {paletteOpen}
    {semanticNodes}
    {searchPaletteActions}
    onTogglePalette={(open: boolean) => (paletteOpen = open)}
    onToggleShare={(open: boolean) => (shareOpen = open)}
    onRunAction={runAction}
    onSelectPenPreset={(i: number) => updatePrefs((c) => c.selectPenPreset(i))}
    onSetPenPresetWidth={(i: number, w: number) => updatePrefs((c) => c.setPenPresetWidth(i, w))}
    onSelectEraserPreset={(i: number) => updatePrefs((c) => c.selectEraserPreset(i))}
    onSetEraserPresetRadius={(i: number, r: number) => updatePrefs((c) => c.setEraserPresetRadius(i, r))}
    onSetEraserMode={(m: EraserMode) => updatePrefs((c) => c.setEraserMode(m))}
    onSelectColor={(i: number) => updatePrefs((c) => c.selectColor(i))}
    onAddColorOklch={(l: number, ch: number, h: number) => updatePrefs((c) => c.addColorOklch(l, ch, h))}
  />
</main>
