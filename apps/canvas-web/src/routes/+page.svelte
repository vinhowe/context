<script lang="ts">
  import { onMount } from "svelte";
  import {
    buildInputController,
    computeHoverReticle,
    createKeyHandlers,
    downloadFlightTrace,
  } from "#lib/canvas-helpers";
  import CanvasChrome from "#lib/components/CanvasChrome.svelte";
  import CardEditorOverlay from "#lib/components/CardEditorOverlay.svelte";
  import CardLayer from "#lib/components/CardLayer.svelte";
  import PeerCursors from "#lib/components/PeerCursors.svelte";
  import { createCanvas2dRenderer } from "#lib/gpu/canvas2d-renderer";
  import type { RendererBackend, SurfaceRenderer } from "#lib/gpu/types";
  import { tryCreateWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
  import type { ToolMode } from "#lib/input";
  import { loadUserPrefsJson, saveUserPrefs } from "#lib/prefs-sync";
  import { CanvasSyncTransport, type SyncStatus } from "#lib/sync";
  import {
    type ActionDescriptor,
    type CanvasBridge,
    createCanvasBridge,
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
    if (!bridge || !canvasEl) return;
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
    return bridge ? bridge.searchActions(query, isApple) : [];
  }

  function updatePrefs(fn: (c: CanvasBridge["canvas"]) => void): void {
    if (!bridge) return;
    fn(bridge.canvas);
    toolPrefs = bridge.readToolPrefs();
    saveUserPrefs(toolPrefs);
    markDirty();
  }

  function handleCanvasDblClick(e: MouseEvent): void {
    if (!bridge || !canvasEl || toolMode !== "select") return;
    const rect = canvasEl.getBoundingClientRect();
    const session = bridge.beginEditingAt(e.clientX - rect.left, e.clientY - rect.top);
    if (!session) return;
    editSession = session;
    refreshOverlayProjection();
  }

  function handleEditorSplice(splice: TextSpliceInput): void {
    if (!bridge) return;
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
    togglePalette: () => (paletteOpen = !paletteOpen),
    setSpacePanning: (active) => (spacePanning = active),
    syncUiSlice,
    markDirty,
  });

  function renderFrame(el: HTMLCanvasElement, isDark: boolean): void {
    if (!bridge || !renderer) return;
    const reticle = computeHoverReticle({
      bridge,
      hoverPos,
      toolMode,
      toolPrefs,
      hidden: spacePanning || isDrawingInk || paletteOpen || editSession !== null,
    });
    const view = bridge.readFrameView({
      viewportW: el.clientWidth,
      viewportH: el.clientHeight,
      dpr: window.devicePixelRatio || 1,
      isDark,
      reticle,
    });
    renderer.render(view);
  }

  async function bootCanvas(el: HTMLCanvasElement, signal: AbortSignal, startLoop: () => void): Promise<void> {
    const boardId = new URLSearchParams(window.location.search).get("board") ?? "home";
    const [loadedBridge, gpuRenderer, savedPrefs] = await Promise.all([
      createCanvasBridge(boardId),
      tryCreateWebGpuRenderer(el),
      loadUserPrefsJson(),
    ]);
    if (signal.aborted) {
      loadedBridge.dispose();
      gpuRenderer?.dispose();
      return;
    }
    bridge = loadedBridge;
    if (savedPrefs) loadedBridge.canvas.applyToolPrefsJson(savedPrefs);
    renderer = gpuRenderer ?? createCanvas2dRenderer(el);
    backend = renderer.backend;
    bridge.canvas.setToolMode(toolMode);
    syncTransport = new CanvasSyncTransport(loadedBridge, boardId, {
      onStatusChange: (status, pending) => {
        syncStatus = status;
        syncPending = pending;
      },
      onRemoteUpdate: () => {
        syncUiSlice();
        markDirty();
      },
    });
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

  function stepPresenceFrame(dtSecs: number): void {
    if (!bridge) return;
    const step = bridge.canvas.stepPresence(dtSecs);
    if ((step & 1) !== 0) remotePeers = bridge.readRemotePeers();
    if ((step & 2) !== 0) dirty = true;
  }

  onMount(() => {
    if (!canvasEl) return;
    const el = canvasEl;
    isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const abort = new AbortController();
    let rafId = 0;

    const input = attachInput(el);
    const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");
    mediaDark.addEventListener("change", markDirty);
    window.addEventListener("resize", markDirty);

    let lastTickMs = performance.now();
    const tick = (nowMs: number): void => {
      if (abort.signal.aborted) return;
      const dtSecs = Math.min(Math.max((nowMs - lastTickMs) / 1000, 0), 0.1);
      lastTickMs = nowMs;
      if (input.flushFrame(nowMs)) dirty = true;
      stepPresenceFrame(dtSecs);
      if (dirty && bridge && renderer) {
        dirty = false;
        renderFrame(el, mediaDark.matches);
      }
      rafId = requestAnimationFrame(tick);
    };

    void bootCanvas(el, abort.signal, () => {
      rafId = requestAnimationFrame(tick);
    });

    return () => {
      abort.abort();
      cancelAnimationFrame(rafId);
      input.detach();
      mediaDark.removeEventListener("change", markDirty);
      window.removeEventListener("resize", markDirty);
      syncTransport?.dispose();
      renderer?.dispose();
      bridge?.dispose();
      syncTransport = null;
      renderer = null;
      bridge = null;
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
    {paletteOpen}
    {semanticNodes}
    {searchPaletteActions}
    onTogglePalette={(open: boolean) => (paletteOpen = open)}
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
