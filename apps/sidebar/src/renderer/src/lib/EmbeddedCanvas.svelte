<script lang="ts">
  // Native Canvas client mounted inside the primary Context window (#context): lazy-loads `@context/canvas-web`
  // on first visit so Context window pre-warming stays fast, and keeps WebGPU + WASM warm across tabs.
  import { Copy } from "@context/dev-review";
  import { onMount, tick, type Component } from "svelte";
  import { isEditingTarget } from "@context/ui/keys";
  import type { CanvasHostConfig } from "@context/canvas-web/host";
  import { copyPlain } from "./copy";

  const {
    active,
    visible = true,
    hostConfig,
    onActiveChange,
  }: {
    active: boolean;
    visible?: boolean | undefined;
    hostConfig: CanvasHostConfig;
    onActiveChange?: ((active: boolean) => void) | undefined;
  } = $props();

  $effect(() => {
    onActiveChange?.(active);
    return () => onActiveChange?.(false);
  });

  type CanvasAppComponent = Component<{
    active?: boolean | undefined;
    visible?: boolean | undefined;
    hostConfig?: CanvasHostConfig | undefined;
  }>;

  let hostEl: HTMLDivElement | undefined = $state();
  let CanvasApp = $state<CanvasAppComponent | null>(null);
  let loadError = $state<string | null>(null);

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

  export function focus(): void {
    hostEl?.focus({ preventScroll: true });
  }

  function handlePointerDown(event: PointerEvent): void {
    if (isEditingTarget(event.target)) return;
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
  data-key-scope="shell"
  data-canvas-embedded
  role="region"
  aria-label={copyPlain("sidebar.embedded.canvas_label")}
  tabindex="-1"
  class="relative flex min-h-0 flex-1 flex-col overflow-clip bg-background text-foreground outline-none"
  onpointerdown={handlePointerDown}
  onfocusout={handleFocusOut}
>
  {#if CanvasApp}
    <CanvasApp {active} {visible} {hostConfig} />
  {:else if loadError}
    <div class="grid flex-1 place-items-center p-6 text-xs text-destructive">
      <Copy id="sidebar.embedded.canvas_load_error" params={{ error: loadError }} />
    </div>
  {:else}
    <div class="grid flex-1 place-items-center text-xs text-muted-foreground">
      <Copy id="sidebar.embedded.canvas_loading" />
    </div>
  {/if}
</div>
