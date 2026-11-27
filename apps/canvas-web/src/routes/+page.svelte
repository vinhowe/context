<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { onMount } from "svelte";
  import { computeHoverReticle, downloadFlightTrace } from "#lib/canvas-helpers";
  import CanvasToolbar from "#lib/components/CanvasToolbar.svelte";
  import CommandPalette from "#lib/components/CommandPalette.svelte";
  import ToolConfigBar from "#lib/components/ToolConfigBar.svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import { createCanvas2dRenderer } from "#lib/gpu/canvas2d-renderer";
  import type { RendererBackend, SurfaceRenderer } from "#lib/gpu/types";
  import { tryCreateWebGpuRenderer } from "#lib/gpu/webgpu-renderer";
  import { CanvasInputController, type RawKeyEvent, type ToolMode } from "#lib/input";
  import {
    type ActionDescriptor,
    type CanvasBridge,
    createCanvasBridge,
    DEFAULT_TOOL_PREFS,
    type EraserMode,
    type SemanticNode,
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
  let semanticNodes = $state<SemanticNode[]>([]);

  let bridge: CanvasBridge | null = null;
  let renderer: SurfaceRenderer | null = null;
  let hoverPos: { x: number; y: number } | null = null;
  let isDrawingInk = false;
  let dirty = true;

  function markDirty(): void {
    dirty = true;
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
    semanticNodes = bridge.readSemanticTree().reading_order;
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
    syncUiSlice();
    markDirty();
  }

  function searchPaletteActions(query: string): ActionDescriptor[] {
    return bridge ? bridge.searchActions(query, isApple) : [];
  }

  function updatePrefs(fn: (c: CanvasBridge["canvas"]) => void): void {
    if (!bridge) return;
    fn(bridge.canvas);
    toolPrefs = bridge.readToolPrefs();
    markDirty();
  }

  function handleKeyDown(ev: RawKeyEvent): boolean {
    if (!bridge) return false;
    const out = bridge.handleKeyDown(ev);
    if (out.effect === "open_palette") {
      paletteOpen = !paletteOpen;
      return true;
    }
    if (out.effect === "export_trace") {
      downloadFlightTrace(bridge);
      return true;
    }
    if (out.space_pan !== null) {
      spacePanning = out.space_pan;
      markDirty();
      return true;
    }
    if (out.handled) {
      syncUiSlice();
      markDirty();
    }
    return out.handled;
  }

  function handleKeyUp(code: string, nowMs: number): void {
    if (!bridge) return;
    const out = bridge.handleKeyUp(code, nowMs);
    if (out.space_pan !== null) {
      spacePanning = out.space_pan;
      markDirty();
    } else if (out.handled) {
      syncUiSlice();
      markDirty();
    }
  }

  function createInputController(el: HTMLCanvasElement): CanvasInputController {
    return new CanvasInputController(el, {
      getToolMode: () => toolMode,
      isSpacePanning: () => spacePanning,
      onPan: (dx, dy) => {
        bridge?.canvas.pan(dx, dy);
        markDirty();
      },
      onZoom: (ax, ay, factor) => {
        bridge?.canvas.zoom(ax, ay, factor);
        if (bridge) zoomPercent = Math.round(bridge.canvas.cameraZoom() * 100);
        markDirty();
      },
      onKeyDown: handleKeyDown,
      onKeyUp: handleKeyUp,
      onPointerDown: (x, y, ts, p) => {
        isDrawingInk = toolMode === "ink";
        if (toolMode === "eraser") hoverPos = { x, y };
        bridge?.canvas.pointerDown(x, y, ts, p);
        markDirty();
      },
      onPointerMoveBatch: (packed) => {
        bridge?.canvas.pointerMoveBatch(packed);
        markDirty();
      },
      onPointerUp: (x, y, ts, p) => {
        isDrawingInk = false;
        hoverPos = { x, y };
        bridge?.canvas.pointerUp(x, y, ts, p);
        syncUiSlice();
        markDirty();
      },
      onPointerCancel: () => {
        isDrawingInk = false;
        bridge?.canvas.pointerCancel();
        markDirty();
      },
      onResetModifiers: () => {
        if (spacePanning) {
          spacePanning = false;
          bridge?.handleKeyUp("Space", performance.now());
          markDirty();
        }
      },
      onHover: (x, y) => {
        hoverPos = { x, y };
        if (toolMode === "ink" || toolMode === "eraser") markDirty();
      },
      onHoverEnd: () => {
        hoverPos = null;
        markDirty();
      },
    });
  }

  function renderFrame(el: HTMLCanvasElement, isDark: boolean): void {
    if (!bridge || !renderer) return;
    const reticle = computeHoverReticle({
      bridge,
      hoverPos,
      toolMode,
      toolPrefs,
      hidden: spacePanning || isDrawingInk || paletteOpen,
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

  onMount(() => {
    if (!canvasEl) return;
    const el = canvasEl;
    isApple = /Mac|iPhone|iPad|iPod/i.test(navigator.userAgent);
    const abort = new AbortController();
    let rafId = 0;

    const input = createInputController(el);
    input.attach();

    const mediaDark = window.matchMedia("(prefers-color-scheme: dark)");
    mediaDark.addEventListener("change", markDirty);
    window.addEventListener("resize", markDirty);

    const tick = (nowMs: number): void => {
      if (abort.signal.aborted) return;
      if (input.flushFrame(nowMs)) dirty = true;
      if (dirty && bridge && renderer) {
        dirty = false;
        renderFrame(el, mediaDark.matches);
      }
      rafId = requestAnimationFrame(tick);
    };

    void (async () => {
      const [loadedBridge, gpuRenderer] = await Promise.all([createCanvasBridge("home"), tryCreateWebGpuRenderer(el)]);
      if (abort.signal.aborted) {
        loadedBridge.dispose();
        gpuRenderer?.dispose();
        return;
      }
      bridge = loadedBridge;
      renderer = gpuRenderer ?? createCanvas2dRenderer(el);
      backend = renderer.backend;
      bridge.canvas.setToolMode(toolMode);
      syncUiSlice();
      markDirty();
      rafId = requestAnimationFrame(tick);
    })();

    return () => {
      abort.abort();
      cancelAnimationFrame(rafId);
      input.detach();
      mediaDark.removeEventListener("change", markDirty);
      window.removeEventListener("resize", markDirty);
      renderer?.dispose();
      bridge?.dispose();
      renderer = null;
      bridge = null;
    };
  });

  const cursorClass = $derived(
    spacePanning ? "cursor-grab" : toolMode === "ink" || toolMode === "eraser" ? "cursor-none" : "cursor-default",
  );
</script>

<main class="relative h-screen w-screen overflow-hidden bg-background text-foreground">
  <canvas bind:this={canvasEl} class="block h-full w-full touch-none {cursorClass}"></canvas>

  <header class="pointer-events-none fixed inset-x-0 top-4 z-20 flex flex-col gap-2 px-4">
    <CanvasToolbar
      {backend}
      {toolMode}
      {isApple}
      {canUndo}
      {canRedo}
      onOpenPalette={() => {
        paletteOpen = true;
      }}
      onRunAction={runAction}
    />

    {#if toolMode === "ink" || toolMode === "eraser"}
      <div class="flex justify-end">
        <ToolConfigBar
          {toolMode}
          prefs={toolPrefs}
          onSelectPenPreset={(i: number) => updatePrefs((c) => c.selectPenPreset(i))}
          onSetPenPresetWidth={(i: number, w: number) => updatePrefs((c) => c.setPenPresetWidth(i, w))}
          onSelectEraserPreset={(i: number) => updatePrefs((c) => c.selectEraserPreset(i))}
          onSetEraserPresetRadius={(i: number, r: number) => updatePrefs((c) => c.setEraserPresetRadius(i, r))}
          onSetEraserMode={(m: EraserMode) => updatePrefs((c) => c.setEraserMode(m))}
          onSelectColor={(i: number) => updatePrefs((c) => c.selectColor(i))}
          onAddColorOklch={(l: number, ch: number, h: number) => updatePrefs((c) => c.addColorOklch(l, ch, h))}
        />
      </div>
    {/if}
  </header>

  <div class="pointer-events-none fixed bottom-4 left-4 z-20">
    <FloatingBar>
      <Button
        title="Reset zoom to 100%"
        class="w-14 px-0 tabular-nums text-muted-foreground hover:text-foreground"
        onclick={() => runAction("view.zoom_reset")}
      >
        <Copy id="toolbar.zoom_label" params={{ percent: zoomPercent }} />
      </Button>
    </FloatingBar>
  </div>

  {#if nodeCount === 0}
    <div
      class="pointer-events-none fixed inset-x-0 bottom-5 z-10 flex justify-center px-4 text-center text-xs text-muted-foreground"
    >
      <div class="inline-flex h-7 items-center rounded-full border border-border bg-surface/90 px-3">
        <Copy id="empty.board_hint" />
      </div>
    </div>
  {/if}

  <CommandPalette
    open={paletteOpen}
    search={searchPaletteActions}
    onRun={runAction}
    onClose={() => {
      paletteOpen = false;
    }}
  />

  <div class="sr-only" role="application" aria-label="Infinite canvas">
    {#each semanticNodes as node (node.id)}
      <div role="article" aria-label={node.label}>{node.label}</div>
    {/each}
  </div>
</main>
