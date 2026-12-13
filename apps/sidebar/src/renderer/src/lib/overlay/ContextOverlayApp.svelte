<script lang="ts">
  // Pre-warmed Layer 2 (#overlay) WebContentsView root: floats permanently above Layer 1 browser
  // views and toggles via setVisible() in <1ms with zero CALayer reparenting or backdrop flashes.
  import type { QuickSwitcherOverlayEvent } from "@context/agents";
  import { Copy, setCopyStore } from "@context/dev-review";
  import { FloatingSurface, Icon, Separator, cn } from "@context/ui";
  import type { ContextOverlayBounds, ContextOverlayEvent, ContextOverlayUpdate } from "$shared/context-overlay";
  import { flushSync, onMount } from "svelte";
  import { BrowserStore } from "../browser/browser.svelte";
  import BrowserOverlayLayer from "../browser/overlay/BrowserOverlayLayer.svelte";
  import { copyStore } from "../copy";
  import OverlayMruSwitcher from "./OverlayMruSwitcher.svelte";
  import OverlayOmnibox from "./OverlayOmnibox.svelte";
  import OverlayQuickSwitcher from "./OverlayQuickSwitcher.svelte";

  setCopyStore(copyStore);
  document.documentElement.dataset.overlay = "true";

  const browserStore = new BrowserStore();
  let current = $state<ContextOverlayUpdate | null>(null);
  let omniboxEl = $state<HTMLElement | null>(null);

  function emit(event: ContextOverlayEvent): void {
    window.sidebar.contextOverlayEvent(event);
  }

  function measureOmniboxBounds(anchor: { x: number; y: number; width: number }): ContextOverlayBounds {
    const padLeft = Math.min(8, Math.max(0, Math.round(anchor.x)));
    const measuredH = omniboxEl ? Math.ceil(omniboxEl.offsetHeight) : 280;
    return {
      kind: "rect",
      x: Math.max(0, Math.round(anchor.x) - padLeft),
      y: Math.max(0, Math.round(anchor.y) - 4),
      width: Math.round(anchor.width) + padLeft + 8,
      height: Math.max(44, measuredH + 20),
    };
  }

  function acknowledge(update: ContextOverlayUpdate): void {
    if (update.surface.kind === "none") {
      window.sidebar.contextOverlayPresented({ seq: update.seq, visible: false });
      return;
    }
    if (update.surface.kind === "omnibox") {
      window.sidebar.contextOverlayPresented({
        seq: update.seq,
        visible: true,
        bounds: measureOmniboxBounds(update.surface.anchor),
      });
      return;
    }
    window.sidebar.contextOverlayPresented({ seq: update.seq, visible: true });
  }

  onMount(() => {
    const disconnectBrowser = browserStore.connect();
    const stopUpdates = window.sidebar.onContextOverlayUpdate((update) => {
      flushSync(() => {
        current = update.surface.kind === "none" ? null : update;
      });
      acknowledge(update);
    });
    window.sidebar.contextOverlayReady();
    return () => {
      delete document.documentElement.dataset.overlay;
      stopUpdates();
      disconnectBrowser();
    };
  });

  const surface = $derived(current?.surface ?? null);
</script>

<div class="relative h-screen w-screen overflow-hidden bg-transparent text-foreground">
  {#if browserStore.overlay.kind !== "none"}
    <BrowserOverlayLayer
      store={browserStore}
      onOpenExtensions={() => emit({ target: "browser-overlay", type: "open-extensions" })}
    />
  {:else if surface?.kind === "mru-tasks" || surface?.kind === "mru-workspace"}
    <OverlayMruSwitcher {surface} onEvent={emit} />
  {:else if surface?.kind === "quick-switcher"}
    <OverlayQuickSwitcher
      snapshot={surface.snapshot}
      onEvent={(event: QuickSwitcherOverlayEvent) => emit({ target: "quick-switcher", event })}
    />
  {:else if surface?.kind === "omnibox"}
    <OverlayOmnibox
      anchor={surface.anchor}
      typedPrefix={surface.typedPrefix}
      selectedIndex={surface.selectedIndex}
      items={surface.items}
      onSurfaceEl={(el: HTMLElement | null) => {
        omniboxEl = el;
      }}
      onEvent={emit}
    />
  {:else if surface?.kind === "session-menu"}
    <div
      class="fixed inset-0 z-50"
      role="presentation"
      data-modal-dialog="true"
      onpointerdown={() => emit({ target: "session-menu", type: "close" })}
      onkeydown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          emit({ target: "session-menu", type: "close" });
        }
      }}
    >
      <FloatingSurface
        kind="popover"
        class="fixed flex w-72 flex-col gap-1 p-1.5 select-none"
        style={`left: ${Math.round(surface.anchor.x)}px; top: ${Math.round(surface.anchor.y)}px;`}
        onpointerdown={(e: PointerEvent) => e.stopPropagation()}
      >
        <button
          type="button"
          role="menuitemcheckbox"
          aria-checked={surface.scoped}
          class="flex w-full items-start gap-2 rounded-control px-2 py-1.5 text-left transition-colors hover:bg-muted/70"
          onclick={() => emit({ target: "session-menu", type: "toggle" })}
        >
          <span
            aria-hidden="true"
            class={cn(
              "mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-sm border transition-colors",
              surface.scoped
                ? "border-foreground bg-foreground text-background"
                : "border-foreground/30 bg-transparent",
            )}
          >
            {#if surface.scoped}
              <Icon name="check" class="size-2.5" strokeWidth={2.75} />
            {/if}
          </span>
          <span class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="text-xs font-medium text-foreground">
              <Copy id="browser.session.toggle_label" />
            </span>
            <span class="text-2xs text-muted-foreground">
              <Copy
                id={surface.scoped ? "browser.session.toggle_desc_scoped" : "browser.session.toggle_desc_shared"}
                params={{ name: surface.taskName }}
              />
            </span>
          </span>
        </button>
        <Separator class="my-0.5" />
        <button
          type="button"
          disabled={!surface.scoped}
          class="flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs font-medium text-destructive transition-colors hover:bg-destructive/10 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          onclick={() => emit({ target: "session-menu", type: "clear-data" })}
        >
          <Icon name="trash" class="size-3 shrink-0" />
          <span class="truncate">
            <Copy id="browser.session.clear_data" params={{ name: surface.taskName }} />
          </span>
        </button>
        {#if surface.cleared}
          <p class="px-2 pb-1 text-2xs text-muted-foreground">
            <Copy id="browser.session.cleared" />
          </p>
        {/if}
      </FloatingSurface>
    </div>
  {:else if surface?.kind === "stage-drop"}
    {@const drag = surface.state}
    {#if drag.stageDrop}
      {@const ghost = drag.stageDrop}
      <div
        class="pointer-events-none fixed z-40 grid place-items-center rounded-panel border-2 border-ring/80 bg-ring/12 p-3 transition-all duration-100"
        style={`left: ${Math.round(ghost.ghostRect.x) + 4}px; top: ${Math.round(ghost.ghostRect.y) + 4}px; width: ${Math.max(24, Math.round(ghost.ghostRect.width) - 8)}px; height: ${Math.max(24, Math.round(ghost.ghostRect.height) - 8)}px;`}
        data-stage-drop-ghost={ghost.zone}
      >
        <div
          class="flex max-w-full items-center gap-1.5 rounded-control border border-ring/60 bg-popover/95 px-2.5 py-1 text-xs font-medium text-popover-foreground shadow-sm"
        >
          <Icon
            name={ghost.zone === "left" || ghost.zone === "right"
              ? "distribute-h"
              : ghost.zone === "top" || ghost.zone === "bottom"
                ? "distribute-v"
                : "layout-grid"}
            class="size-3.5 shrink-0 text-ring"
          />
          <span class="truncate">{drag.label}</span>
        </div>
      </div>
    {/if}
    <div
      class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-control border border-ring bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
      style={`left: ${drag.x + 12}px; top: ${drag.y + 12}px;`}
    >
      <span class="min-w-0 flex-1 truncate font-medium">{drag.label}</span>
      {#if drag.overLabel}
        <span
          class="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-secondary px-1 py-0.5 text-2xs text-secondary-foreground"
        >
          <Icon name={drag.copyMode ? "plus" : "arrow-right"} class="size-2.5 shrink-0" />
          <span>{drag.overLabel}</span>
        </span>
      {/if}
    </div>
  {/if}
</div>
