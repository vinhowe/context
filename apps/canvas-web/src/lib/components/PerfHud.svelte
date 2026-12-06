<script lang="ts">
  import { Copy, copyText, getCopyStore } from "@context/dev-review";
  import { Button, FloatingBar, Icon, Tooltip } from "@context/ui";
  import { onMount } from "svelte";
  import type { StressPresetId } from "#lib/dev-stress-board";
  import { getCanvasHostConfig } from "#lib/host-config";
  import { drawPerfSparkline, isPerfHudDevEnvironment, readPerfHudEnabled, writePerfHudEnabled } from "#lib/perf-hud";
  import type { PerfHitchRecord } from "#lib/perf-telemetry";
  import { hasCanvasClientDelegates } from "#lib/wasm/client-delegates";

  const {
    active = true,
    activeStressPreset = null,
    onOpenStressPreset,
  }: {
    active?: boolean | undefined;
    activeStressPreset?: StressPresetId | null | undefined;
    onOpenStressPreset?: ((preset: StressPresetId) => void) | undefined;
  } = $props();

  const GRAPH_W = 112;
  const GRAPH_H = 24;
  const POLL_MS = 100;

  const hostConfig = getCanvasHostConfig();
  const copyStore = getCopyStore();
  const resetGraphLabel = $derived(copyText(copyStore, "perf.reset_graph_label").text);
  const inspectHitchesLabel = $derived(copyText(copyStore, "perf.inspect_hitches_label").text);
  const hideGraphLabel = $derived(copyText(copyStore, "perf.hide_graph_label").text);
  const showGraphLabel = $derived(copyText(copyStore, "perf.show_graph_label").text);
  const isDev = isPerfHudDevEnvironment({ apiBaseUrl: hostConfig.apiBaseUrl, wsBaseUrl: hostConfig.wsBaseUrl });
  let visible = $state(isDev);
  let detailsOpen = $state(false);
  let stats = $state({
    isIdle: true,
    fps: 0,
    refreshHz: 60,
    budgetMs: 16.67,
    hitchMsPerSec: 0,
    worst1sHitchMsPerSec: 0,
    p95InputMs: 0,
    maxFrameMs: 0,
    stutterCount: 0,
  });
  let recentHitches = $state<PerfHitchRecord[]>([]);
  let sparkCanvas: HTMLCanvasElement | undefined = $state();

  function setVisible(next: boolean): boolean {
    visible = next;
    if (!next) detailsOpen = false;
    writePerfHudEnabled(typeof window !== "undefined" ? window.localStorage : null, next);
    return next;
  }

  function detectDark(): boolean {
    if (typeof document !== "undefined" && document.documentElement.classList.contains("dark")) return true;
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  function drawSpark(samples: readonly number[], budget: number): void {
    const ctx = sparkCanvas?.getContext("2d");
    if (!ctx) return;
    drawPerfSparkline(ctx, {
      width: GRAPH_W,
      height: GRAPH_H,
      dpr: window.devicePixelRatio || 1,
      samples,
      isDark: detectDark(),
      budgetMs: budget,
    });
  }

  function resetSamples(): void {
    window.__canvasPerf?.reset();
    stats = { ...stats, maxFrameMs: 0, stutterCount: 0, hitchMsPerSec: 0, worst1sHitchMsPerSec: 0, p95InputMs: 0 };
    recentHitches = [];
    drawSpark([], stats.budgetMs);
  }

  onMount(() => {
    visible = readPerfHudEnabled(window.localStorage, isDev);
    const toggle = (next?: boolean): boolean => setVisible(next ?? !visible);
    (window as Window & { __togglePerfHud?: (next?: boolean) => boolean }).__togglePerfHud = toggle;

    const onKeyDown = (e: KeyboardEvent): void => {
      if (!active || !e.altKey || !e.shiftKey || e.code !== "KeyP") return;
      const t = e.target;
      if (t instanceof HTMLElement && (t.isContentEditable || t.tagName === "INPUT" || t.tagName === "TEXTAREA")) {
        return;
      }
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      const w = window as Window & { __togglePerfHud?: (next?: boolean) => boolean };
      if (w.__togglePerfHud === toggle) delete w.__togglePerfHud;
    };
  });

  $effect(() => {
    if (!visible) return;
    const sampleAndDraw = (): void => {
      if (!hasCanvasClientDelegates()) return;
      const snap = window.__canvasPerf?.snapshot();
      if (!snap) return;
      stats = {
        isIdle: snap.isIdle,
        fps: snap.fps,
        refreshHz: snap.refreshHz,
        budgetMs: snap.budgetMs,
        hitchMsPerSec: snap.hitchMsPerSec,
        worst1sHitchMsPerSec: snap.worst1sHitchMsPerSec,
        p95InputMs: snap.p95InputMs,
        maxFrameMs: snap.maxFrameMs,
        stutterCount: snap.stutterCount,
      };
      if (detailsOpen) recentHitches = snap.hitches.slice(0, 6);
      drawSpark(snap.samples, snap.budgetMs);
    };
    sampleAndDraw();
    const id = window.setInterval(sampleAndDraw, POLL_MS);
    return () => window.clearInterval(id);
  });
</script>

{#if visible}
  <div data-perf-hud class="pointer-events-none relative hidden self-end sm:block">
    <FloatingBar class="h-9 gap-2 px-2 py-1 text-xs tabular-nums select-none">
      <span class="min-w-14 font-medium {stats.isIdle ? 'text-muted-foreground' : 'text-foreground'}">
        {stats.isIdle ? "idle" : `${stats.fps} fps`}
      </span>
      <Tooltip label="Frame times (8.3ms / 16.7ms lines), click to clear spikes" side="bottom">
        <button
          type="button"
          class="relative flex h-6 w-28 cursor-pointer items-end overflow-hidden rounded-sm bg-muted/50 transition-opacity hover:opacity-85"
          aria-label={resetGraphLabel}
          onclick={resetSamples}
        >
          <canvas bind:this={sparkCanvas} width={GRAPH_W} height={GRAPH_H} class="block h-6 w-28"></canvas>
        </button>
      </Tooltip>
      <Tooltip label="Inspect slow-frame breakdown (Commit / GPU / Input / LoAF)" side="bottom">
        <button
          type="button"
          class="min-w-16 cursor-pointer rounded-sm px-1 text-right font-medium transition-colors hover:bg-muted/60 {stats.hitchMsPerSec >
            10 || stats.stutterCount > 0
            ? 'text-destructive'
            : 'text-muted-foreground'}"
          aria-label={inspectHitchesLabel}
          onclick={() => {
            detailsOpen = !detailsOpen;
            if (detailsOpen) recentHitches = window.__canvasPerf?.hitches().slice(0, 6) ?? [];
          }}
        >
          {stats.hitchMsPerSec > 0
            ? `${stats.hitchMsPerSec.toFixed(0)}ms/s`
            : stats.maxFrameMs > 0
              ? `${stats.maxFrameMs.toFixed(0)}ms`
              : "-"}
          {#if stats.stutterCount > 0}
            <span class="ml-0.5 text-2xs font-semibold">({stats.stutterCount}!)</span>
          {/if}
        </button>
      </Tooltip>
      <Tooltip label={hideGraphLabel} shortcut="⌥⇧P" side="bottom" align="end">
        <Button
          size="icon"
          variant="ghost"
          class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          aria-label={hideGraphLabel}
          onclick={() => setVisible(false)}
        >
          <Icon name="x" class="size-3.5" />
        </Button>
      </Tooltip>
    </FloatingBar>

    {#if detailsOpen}
      <div
        data-perf-hitch-popover
        class="surface-pod pointer-events-auto absolute top-full right-0 z-30 mt-1.5 w-80 rounded-pod border p-2.5 text-xs tabular-nums"
      >
        <div class="flex items-center justify-between gap-2 border-b border-border pb-1.5">
          <span class="inline-flex items-center gap-1.5 font-medium text-foreground">
            <span>{`${stats.refreshHz}Hz`}</span>
            <span>{`${stats.hitchMsPerSec.toFixed(1)} ms/s`}</span>
            <span class="text-muted-foreground">{`(1s peak ${stats.worst1sHitchMsPerSec.toFixed(0)})`}</span>
          </span>
        </div>
        <div class="mt-1.5 flex items-center gap-2 text-2xs text-muted-foreground">
          <span>{`Input P95: ${stats.p95InputMs.toFixed(1)}ms`}</span>
          <span>{`Budget: ${stats.budgetMs.toFixed(1)}ms`}</span>
        </div>
        <div
          data-perf-popover-footer
          class="mt-2 flex items-center justify-between gap-2 border-y border-border py-1.5"
        >
          <div class="flex items-center gap-1">
            {#if onOpenStressPreset}
              <button
                type="button"
                data-perf-stress-btn="standard"
                class="cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs transition-colors {activeStressPreset ===
                'standard'
                  ? 'bg-primary/15 font-medium text-primary'
                  : 'text-primary hover:bg-muted/60'}"
                onclick={() => {
                  onOpenStressPreset("standard");
                  resetSamples();
                }}
              >
                {activeStressPreset === "standard" ? "Reset 1x" : "Stress 1x"}
              </button>
              <button
                type="button"
                data-perf-stress-btn="mega"
                class="cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs transition-colors {activeStressPreset === 'mega'
                  ? 'bg-primary/15 font-medium text-primary'
                  : 'text-primary hover:bg-muted/60'}"
                onclick={() => {
                  onOpenStressPreset("mega");
                  resetSamples();
                }}
              >
                {activeStressPreset === "mega" ? "Reset 10x" : "Mega 10x"}
              </button>
            {/if}
          </div>
          <button
            type="button"
            data-perf-clear-btn
            class="cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
            onclick={resetSamples}
          >
            <Copy id="perf.clear" />
          </button>
        </div>
        {#if recentHitches.length === 0}
          <p class="mt-2 text-2xs text-muted-foreground"><Copy id="perf.no_hitches" /></p>
        {:else}
          <ul class="mt-2 flex max-h-72 flex-col gap-1 overflow-y-auto">
            {#each recentHitches as h (h.tsMs)}
              <li class="flex flex-col rounded-sm bg-muted/40 px-1.5 py-1 text-2xs">
                <div class="flex items-center justify-between gap-2">
                  <span class="font-medium text-foreground">{h.gesture}</span>
                  <span class="font-semibold text-destructive">
                    <Copy id="perf.hitch_ms" params={{ ms: h.gapMs.toFixed(1) }} />
                  </span>
                </div>
                <div class="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                  <span>{`in ${h.inputMs.toFixed(1)}`}</span>
                  <span>{`wasm ${h.wasmMs.toFixed(1)}`}</span>
                  <span>{`gpu ${h.gpuMs.toFixed(1)}`}</span>
                  <span>{`z${h.zoom.toFixed(1)}`}</span>
                </div>
                {#if h.renderPhase}
                  <div class="truncate text-muted-foreground">
                    <Copy id="perf.gpu_phase" params={{ phase: h.renderPhase }} />
                  </div>
                {/if}
                {#if h.loafScript}
                  <div class="truncate text-muted-foreground">
                    <Copy id="perf.loaf_script" params={{ script: h.loafScript }} />
                  </div>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
      </div>
    {/if}
  </div>
{:else if isDev}
  <div data-perf-hud-collapsed class="pointer-events-none hidden self-end sm:flex">
    <FloatingBar class="p-0.5">
      <Tooltip label="Show FPS & spike graph" shortcut="⌥⇧P" side="bottom" align="end">
        <Button
          size="icon"
          variant="ghost"
          class="size-7 text-muted-foreground hover:text-foreground"
          aria-label={showGraphLabel}
          onclick={() => setVisible(true)}
        >
          <Icon name="activity" class="size-3.5" />
        </Button>
      </Tooltip>
    </FloatingBar>
  </div>
{/if}
