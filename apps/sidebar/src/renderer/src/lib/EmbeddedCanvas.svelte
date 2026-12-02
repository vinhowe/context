<script lang="ts">
  // Native Canvas client mounted inside the primary Context window (#context): lazy-loads `@context/canvas-web`
  // on first visit so Context window pre-warming stays fast, and keeps WebGPU + WASM warm across tabs.
  import { onMount, tick, type Component } from "svelte";
  import type { CanvasHostConfig } from "@context/canvas-web/host";

  const {
    active,
    hostConfig,
    onActiveChange,
  }: {
    active: boolean;
    hostConfig: CanvasHostConfig;
    onActiveChange?: ((active: boolean) => void) | undefined;
  } = $props();

  $effect(() => {
    onActiveChange?.(active);
    return () => onActiveChange?.(false);
  });

  type CanvasAppComponent = Component<{ active?: boolean | undefined; hostConfig?: CanvasHostConfig | undefined }>;

  let hostEl: HTMLDivElement | undefined = $state();
  let CanvasApp = $state<CanvasAppComponent | null>(null);
  let loadError = $state<string | null>(null);

  const INTERACTIVE_SELECTOR = 'input, textarea, select, [contenteditable="true"], .cm-editor';

  onMount(() => {
    let alive = true;
    void import("@context/canvas-web")
      .then((mod) => {
        if (alive) CanvasApp = mod.default;
      })
      .catch((err: unknown) => {
        if (alive) loadError = err instanceof Error ? err.message : String(err);
      });
    return () => {
      alive = false;
    };
  });

  $effect(() => {
    if (!active) return;
    let cancelled = false;
    void tick().then(() => {
      if (!cancelled && !hostEl?.contains(document.activeElement)) {
        hostEl?.focus({ preventScroll: true });
      }
    });
    return () => {
      cancelled = true;
    };
  });

  function handlePointerDown(event: PointerEvent): void {
    const target = event.target;
    if (target instanceof Element && target.closest(INTERACTIVE_SELECTOR)) return;
    if (!hostEl?.contains(document.activeElement)) {
      hostEl?.focus({ preventScroll: true });
    }
  }

  /** Restore surface focus when an inline editor or canvas dialog unmounts and drops focus to body. */
  function handleFocusOut(event: FocusEvent): void {
    const isActive = () => active;
    if (!isActive() || event.relatedTarget !== null) return;
    queueMicrotask(() => {
      if (!isActive() || !hostEl) return;
      const focused = document.activeElement;
      if (focused === null || focused === document.body) {
        hostEl.focus({ preventScroll: true });
      }
    });
  }
</script>

<div
  bind:this={hostEl}
  data-embedded-surface
  data-canvas-embedded
  role="region"
  aria-label="Canvas"
  tabindex="-1"
  class="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background text-foreground outline-none"
  onpointerdown={handlePointerDown}
  onfocusout={handleFocusOut}
>
  {#if CanvasApp}
    <CanvasApp {active} {hostConfig} />
  {:else if loadError}
    <div class="grid flex-1 place-items-center p-6 text-xs text-destructive">
      Failed to load Canvas: {loadError}
    </div>
  {:else}
    <div class="grid flex-1 place-items-center text-xs text-muted-foreground">Loading Canvas…</div>
  {/if}
</div>
