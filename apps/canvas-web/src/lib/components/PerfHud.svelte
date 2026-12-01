<script lang="ts">
  import { Activity, X } from "@lucide/svelte";
  import { onMount } from "svelte";
  import Button from "#lib/components/ui/button/Button.svelte";
  import FloatingBar from "#lib/components/ui/floating-bar/FloatingBar.svelte";
  import { getCanvasHostConfig } from "#lib/host-config";
  import { drawPerfSparkline, isPerfHudDevEnvironment, readPerfHudEnabled, writePerfHudEnabled } from "#lib/perf-hud";

  const GRAPH_W = 112;
  const GRAPH_H = 24;
  const POLL_MS = 100;

  const hostConfig = getCanvasHostConfig();
  const isDev = isPerfHudDevEnvironment({ apiBaseUrl: hostConfig.apiBaseUrl, wsBaseUrl: hostConfig.wsBaseUrl });
  let visible = $state(isDev);
  let isIdle = $state(true);
  let fps = $state(0);
  let maxFrameMs = $state(0);
  let stutterCount = $state(0);
  let sparkCanvas: HTMLCanvasElement | undefined = $state();

  function setVisible(next: boolean): boolean {
    visible = next;
    writePerfHudEnabled(typeof window !== "undefined" ? window.localStorage : null, next);
    return next;
  }

  function resetSamples(): void {
    window.__canvasPerf?.reset();
    maxFrameMs = 0;
    stutterCount = 0;
    if (sparkCanvas) {
      const ctx = sparkCanvas.getContext("2d");
      if (ctx) {
        drawPerfSparkline(ctx, {
          width: GRAPH_W,
          height: GRAPH_H,
          dpr: window.devicePixelRatio || 1,
          samples: [],
          isDark: detectDark(),
        });
      }
    }
  }

  function detectDark(): boolean {
    if (typeof document !== "undefined" && document.documentElement.classList.contains("dark")) return true;
    return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
  }

  onMount(() => {
    visible = readPerfHudEnabled(window.localStorage, isDev);
    const toggle = (next?: boolean): boolean => setVisible(next ?? !visible);
    (window as Window & { __togglePerfHud?: (next?: boolean) => boolean }).__togglePerfHud = toggle;

    const onKeyDown = (e: KeyboardEvent): void => {
      if (!e.altKey || !e.shiftKey || e.code !== "KeyP") return;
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
      const snap = window.__canvasPerf?.snapshot();
      if (!snap) return;
      if (isIdle !== snap.isIdle) isIdle = snap.isIdle;
      if (fps !== snap.fps) fps = snap.fps;
      if (maxFrameMs !== snap.maxFrameMs) maxFrameMs = snap.maxFrameMs;
      if (stutterCount !== snap.stutterCount) stutterCount = snap.stutterCount;
      if (sparkCanvas) {
        const ctx = sparkCanvas.getContext("2d");
        if (ctx) {
          drawPerfSparkline(ctx, {
            width: GRAPH_W,
            height: GRAPH_H,
            dpr: window.devicePixelRatio || 1,
            samples: snap.samples,
            isDark: detectDark(),
          });
        }
      }
    };
    sampleAndDraw();
    const id = window.setInterval(sampleAndDraw, POLL_MS);
    return () => window.clearInterval(id);
  });
</script>

{#if visible}
  <div
    data-perf-hud
    class="pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 hidden sm:flex md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))]"
  >
    <FloatingBar class="h-9 gap-2 px-2 py-1 text-xs tabular-nums select-none">
      <span class="min-w-14 font-medium {isIdle ? 'text-muted-foreground' : 'text-foreground'}">
        {isIdle ? "idle" : `${fps} fps`}
      </span>
      <button
        type="button"
        class="relative flex h-6 w-28 cursor-pointer items-end overflow-hidden rounded-sm bg-muted/50 transition-opacity hover:opacity-85"
        title="Frame times (8.3ms / 16.7ms lines) — click to clear spikes"
        aria-label="Reset frame-time spike graph"
        onclick={resetSamples}
      >
        <canvas bind:this={sparkCanvas} width={GRAPH_W} height={GRAPH_H} class="block h-6 w-28"></canvas>
      </button>
      <span
        class="min-w-12 text-right font-medium {stutterCount > 0 ? 'text-destructive' : 'text-muted-foreground'}"
        title={stutterCount > 0 ? `${stutterCount} frames > 16.7ms in window` : "Peak frame time in window"}
      >
        {maxFrameMs > 0 ? `${maxFrameMs.toFixed(0)}ms` : "—"}
        {#if stutterCount > 0}
          <span class="ml-0.5 text-2xs font-semibold">({stutterCount}!)</span>
        {/if}
      </span>
      <Button
        size="icon"
        variant="ghost"
        class="size-6 shrink-0 text-muted-foreground hover:text-foreground"
        title="Hide FPS graph (Alt+Shift+P)"
        aria-label="Hide FPS graph"
        onclick={() => setVisible(false)}
      >
        <X class="size-3.5" />
      </Button>
    </FloatingBar>
  </div>
{:else if isDev}
  <div
    data-perf-hud-collapsed
    class="pointer-events-none absolute bottom-[max(0.75rem,env(safe-area-inset-bottom))] left-[max(0.75rem,env(safe-area-inset-left))] z-20 hidden sm:flex md:bottom-[max(1rem,env(safe-area-inset-bottom))] md:left-[max(1rem,env(safe-area-inset-left))]"
  >
    <FloatingBar class="p-0.5">
      <Button
        size="icon"
        variant="ghost"
        class="size-7 text-muted-foreground hover:text-foreground"
        title="Show FPS & spike graph (Alt+Shift+P)"
        aria-label="Show FPS graph"
        onclick={() => setVisible(true)}
      >
        <Activity class="size-3.5" />
      </Button>
    </FloatingBar>
  </div>
{/if}
