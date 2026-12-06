<script lang="ts">
  import { Icon, Tooltip } from "@context/ui";
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { onDestroy, onMount, untrack } from "svelte";
  import { getCanvasHostConfig } from "#lib/host-config";
  import {
    buildLiveFrameLintSummary,
    LIVE_FRAME_VIEWPORT_PRESETS,
    type LiveAppFrameLintReport,
    type LiveAppFrameStatus,
    type LiveAppFrameViewportPreset,
    normalizeLiveFrameUrl,
    parseLiveFrameState,
    resolveLiveFrameViewport,
  } from "#lib/live-frames";
  import type { VisibleWidget } from "#lib/wasm/widget-types";
  import type { WidgetWheelPayload } from "#lib/widget-live-budget";

  interface Props {
    widget: VisibleWidget;
    status: LiveAppFrameStatus | null;
    onUpdateState: (nodeId: string, stateJson: string, summary?: string | null) => void;
    onResizeNode?: ((nodeId: string, width: number, height: number) => void) | undefined;
    onWheel?: ((widget: VisibleWidget, wheel: WidgetWheelPayload) => void) | undefined;
    onDone: () => void;
  }

  const p: Props = $props();
  const copyStore = getCopyStore();
  const urlPlaceholder = $derived(copyText(copyStore, "live_frame.url_placeholder").text);
  const urlLabel = $derived(copyText(copyStore, "live_frame.url_label").text);
  const viewportPresetLabel = $derived(copyText(copyStore, "live_frame.viewport_preset_label").text);
  const reloadLabel = $derived(copyText(copyStore, "live_frame.reload_label").text);
  const surfaceLabel = $derived(copyText(copyStore, "live_frame.surface_label").text);
  const liveFrames = getCanvasHostConfig().liveFrames;
  const initialState = untrack(() => parseLiveFrameState(p.widget.state_json));
  const hasUrl = $derived(parseLiveFrameState(p.widget.state_json) !== null);

  let urlInput = $state(initialState?.url ?? "");
  let urlError = $state<string | null>(null);
  let lintOpen = $state(false);
  let lintLoading = $state(false);
  let lintReport = $state<LiveAppFrameLintReport | null>(null);
  let urlInputEl: HTMLInputElement | undefined = $state();
  let surfaceEl: HTMLDivElement | undefined = $state();

  onMount(() => {
    if (!initialState?.url) urlInputEl?.focus();
  });

  function toFrameCoords(e: MouseEvent | WheelEvent): { x: number; y: number } {
    const rect = surfaceEl?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    const z = Math.max(0.01, p.widget.zoom);
    const { width: frameW, height: frameH } = resolveLiveFrameViewport(
      p.widget.screen_width / z,
      p.widget.screen_height / z,
    );
    return {
      x: Math.round(((e.clientX - rect.left) / rect.width) * frameW),
      y: Math.round(((e.clientY - rect.top) / rect.height) * frameH),
    };
  }

  function submitUrl(e: SubmitEvent): void {
    e.preventDefault();
    const norm = normalizeLiveFrameUrl(urlInput);
    if (!norm) {
      urlError = "Enter an http://localhost or https:// URL";
      return;
    }
    urlError = null;
    urlInput = norm;
    p.onUpdateState(p.widget.node_id, JSON.stringify({ url: norm }), norm);
    surfaceEl?.focus();
  }

  function handleUrlKeyDown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      p.onDone();
      return;
    }
    e.stopPropagation();
  }

  function applyViewportPreset(preset: LiveAppFrameViewportPreset): void {
    p.onResizeNode?.(p.widget.node_id, preset.width, preset.height);
  }

  async function runDesignLint(): Promise<void> {
    if (!liveFrames || lintLoading) return;
    lintOpen = true;
    lintLoading = true;
    try {
      const report = await liveFrames.inspectDesign(p.widget.node_id);
      lintReport = report;
      if (report) {
        const cur = parseLiveFrameState(p.widget.state_json);
        const url = cur?.url ?? urlInput;
        const nextJson = JSON.stringify({
          url,
          ...(cur?.viewport ? { viewport: cur.viewport } : {}),
          lint: {
            checkedAt: new Date().toISOString(),
            issueCount: report.issues.length,
            issues: report.issues.slice(0, 12),
          },
        });
        p.onUpdateState(p.widget.node_id, nextJson, buildLiveFrameLintSummary(url, report));
      }
    } finally {
      lintLoading = false;
    }
  }

  let capturedPointer: { id: number; button: "left" | "middle" | "right"; x: number; y: number } | null = null;

  function buttonName(b: number): "left" | "middle" | "right" {
    return b === 2 ? "right" : b === 1 ? "middle" : "left";
  }

  function releaseCapturedPointer(): void {
    const cap = capturedPointer;
    if (!cap) return;
    capturedPointer = null;
    liveFrames?.sendInput(p.widget.node_id, {
      type: "mouseUp",
      x: cap.x,
      y: cap.y,
      button: cap.button,
      clickCount: 1,
    });
  }

  function handlePointerDown(e: PointerEvent): void {
    if (!liveFrames) return;
    surfaceEl?.focus({ preventScroll: true });
    try {
      surfaceEl?.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic pointer capture failures.
    }
    const pt = toFrameCoords(e);
    const button = buttonName(e.button);
    capturedPointer = { id: e.pointerId, button, x: pt.x, y: pt.y };
    liveFrames.sendInput(p.widget.node_id, {
      type: "mouseDown",
      x: pt.x,
      y: pt.y,
      button,
      clickCount: Math.max(1, e.detail || 1),
    });
  }

  function handlePointerMove(e: PointerEvent): void {
    if (!liveFrames) return;
    const pt = toFrameCoords(e);
    if (capturedPointer?.id === e.pointerId) {
      capturedPointer.x = pt.x;
      capturedPointer.y = pt.y;
    }
    liveFrames.sendInput(p.widget.node_id, {
      type: "mouseMove",
      x: pt.x,
      y: pt.y,
      button: capturedPointer?.button ?? buttonName(e.button),
      clickCount: 1,
    });
  }

  function handlePointerUp(e: PointerEvent): void {
    if (!liveFrames) return;
    const pt = toFrameCoords(e);
    const button = capturedPointer?.id === e.pointerId ? capturedPointer.button : buttonName(e.button);
    if (capturedPointer?.id === e.pointerId) capturedPointer = null;
    try {
      if (surfaceEl?.hasPointerCapture(e.pointerId)) surfaceEl.releasePointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic release failures.
    }
    liveFrames.sendInput(p.widget.node_id, {
      type: "mouseUp",
      x: pt.x,
      y: pt.y,
      button,
      clickCount: Math.max(1, e.detail || 1),
    });
  }

  onDestroy(() => {
    releaseCapturedPointer();
  });

  function handleWheel(e: WheelEvent): void {
    e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && !e.altKey && p.onWheel) {
      const pt = toFrameCoords(e);
      p.onWheel(p.widget, {
        x: pt.x,
        y: pt.y,
        dx: e.deltaX,
        dy: e.deltaY,
        mode: e.deltaMode,
        ctrl: e.ctrlKey,
        meta: e.metaKey,
        shift: e.shiftKey,
      });
      return;
    }
    if (!liveFrames) return;
    const pt = toFrameCoords(e);
    liveFrames.sendInput(p.widget.node_id, {
      type: "mouseWheel",
      x: pt.x,
      y: pt.y,
      deltaX: -Math.round(e.deltaX),
      deltaY: -Math.round(e.deltaY),
    });
  }

  function handleKey(type: "keyDown" | "keyUp", e: KeyboardEvent): void {
    if (!liveFrames || e.key === "Escape") return;
    e.stopPropagation();
    liveFrames.sendInput(p.widget.node_id, { type, keyCode: e.key });
    if (type === "keyDown" && e.key.length === 1 && !e.metaKey && !e.ctrlKey) {
      liveFrames.sendInput(p.widget.node_id, { type: "char", keyCode: e.key });
    }
  }
</script>

<div
  data-canvas-embed
  class="pointer-events-auto relative flex h-full w-full flex-col overflow-hidden rounded-[inherit] border border-primary/60 shadow-lg"
>
  <form
    onsubmit={submitUrl}
    class="flex shrink-0 items-center gap-1.5 border-b border-border bg-surface/95 px-2 py-1 text-xs backdrop-blur-sm"
  >
    <Tooltip label={p.status?.phase ?? (liveFrames ? "connecting" : "snapshot")} side="bottom">
      <span
        class="inline-block size-2 shrink-0 rounded-full {p.status?.phase === 'live'
          ? 'bg-success'
          : p.status?.phase === 'offline' || p.status?.phase === 'error'
            ? 'bg-warning'
            : 'bg-muted-foreground/50'}"
      ></span>
    </Tooltip>
    <input
      bind:this={urlInputEl}
      type="text"
      bind:value={urlInput}
      aria-label={urlLabel}
      placeholder={urlPlaceholder}
      onkeydown={handleUrlKeyDown}
      class="min-w-0 flex-1 rounded bg-background/80 px-1.5 py-0.5 font-mono text-xs text-foreground outline-none ring-1 ring-border focus:ring-primary"
    />
    {#if liveFrames}
      <div class="hidden items-center gap-0.5 sm:inline-flex" role="group" aria-label={viewportPresetLabel}>
        {#each LIVE_FRAME_VIEWPORT_PRESETS as preset (preset.id)}
          <button
            type="button"
            onclick={() => applyViewportPreset(preset)}
            class="rounded border border-border px-1 py-0.5 font-mono text-3xs text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label="Set viewport to {preset.width} by {preset.height}"
          >
            {preset.label}
          </button>
        {/each}
      </div>
      {#if hasUrl}
        <button
          type="button"
          onclick={() => liveFrames.reload(p.widget.node_id)}
          class="inline-flex items-center rounded border border-border px-1.5 py-0.5 text-foreground hover:bg-accent"
          aria-label={reloadLabel}
        >
          <Icon name="refresh" class="size-3" />
        </button>
        <button
          type="button"
          onclick={() => void runDesignLint()}
          class="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 font-medium text-foreground hover:bg-accent"
        >
          <Icon name="scan-search" class="size-3" />
          <Copy id="live_frame.lint_button" />
        </button>
      {/if}
    {/if}
    <button
      type="button"
      data-widget-done
      onclick={() => p.onDone()}
      class="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 font-medium text-foreground hover:bg-accent"
    >
      <Icon name="check" class="size-3" />
      <Copy id="live_frame.done_button" />
    </button>
  </form>

  {#if urlError}
    <div class="bg-destructive/15 px-2 py-1 text-xs text-destructive">{urlError}</div>
  {/if}

  {#if lintOpen}
    <div class="max-h-40 overflow-y-auto border-b border-border bg-surface/95 px-2.5 py-1.5 text-xs">
      {#if lintLoading}
        <span class="text-muted-foreground"><Copy id="live_frame.lint_inspecting" /></span>
      {:else if lintReport}
        <div class="mb-1 flex items-center justify-between font-medium">
          <span>
            {lintReport.issues.length === 0 ? "No design issues found" : `${lintReport.issues.length} design issue(s)`}
          </span>
          <button type="button" class="text-muted-foreground hover:text-foreground" onclick={() => (lintOpen = false)}>
            <Copy id="live_frame.lint_close" />
          </button>
        </div>
        {#each lintReport.issues as issue, i (i)}
          <div class="flex items-start gap-1.5 py-0.5 text-muted-foreground">
            <Icon name="shield-alert" class="mt-0.5 size-3 shrink-0 text-draft" />
            <span>{issue.message}</span>
          </div>
        {/each}
      {:else}
        <span class="text-muted-foreground"><Copy id="live_frame.offline_snapshot" /></span>
      {/if}
    </div>
  {/if}

  <!-- Transparent input capture surface over the live WebGPU-composited frame -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (interactive application surface forwards pointer and keyboard events to the live frame) -->
  <div
    bind:this={surfaceEl}
    role="application"
    aria-label={surfaceLabel}
    tabindex="0"
    class="relative min-h-0 flex-1 outline-none {liveFrames ? 'cursor-default bg-transparent' : 'bg-surface/40'}"
    onpointerdown={handlePointerDown}
    onpointermove={handlePointerMove}
    onpointerup={handlePointerUp}
    onpointercancel={releaseCapturedPointer}
    onlostpointercapture={releaseCapturedPointer}
    onwheel={handleWheel}
    onkeydown={(e) => handleKey("keyDown", e)}
    onkeyup={(e) => handleKey("keyUp", e)}
  >
    {#if !hasUrl}
      <button
        type="button"
        data-live-frame-empty
        onclick={() => urlInputEl?.focus()}
        class="flex h-full w-full flex-col items-center justify-center gap-2 bg-surface/60 px-6 text-center text-xs text-muted-foreground"
      >
        <Icon name="globe" class="size-5 text-muted-foreground/70" />
        <span><Copy id="live_frame.empty_hint" /></span>
      </button>
    {:else if !liveFrames}
      <div
        class="absolute inset-x-3 bottom-3 rounded-md border border-border bg-surface/95 px-2.5 py-1.5 text-xs text-muted-foreground shadow-sm"
      >
        <Copy id="live_frame.desktop_only_snapshot" />
      </div>
    {:else if p.status?.phase === "offline" || p.status?.phase === "error"}
      <div
        data-live-frame-offline
        class="absolute inset-x-3 bottom-3 flex items-center gap-2 rounded-md border border-warning/40 bg-surface/95 px-2.5 py-1.5 text-xs text-foreground shadow-sm backdrop-blur-sm"
      >
        <Icon name="shield-alert" class="size-3.5 shrink-0 text-draft" />
        <span class="min-w-0 truncate">
          <Copy
            id="live_frame.unreachable_snapshot"
            params={{ reason: p.status.error ? `Unreachable (${p.status.error})` : "Dev server unreachable" }}
          />
        </span>
      </div>
    {/if}
  </div>
</div>
