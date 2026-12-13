<script lang="ts">
  // Layer 2 (#overlay) non-focusing omnibox dropdown sized tightly to its own bounding rect so
  // typing stays in shellView's address <input> while the popover floats cleanly over browser pages.
  import { Copy } from "@context/dev-review";
  import { Badge, FloatingSurface, Icon, cn } from "@context/ui";
  import { OMNIBOX_SHADOW_INSET, type ContextOverlayEvent, type OmniboxOverlayItem } from "$shared/context-overlay";
  import type { OverlayRect } from "$shared/browser-overlay";
  import { highlightText } from "../browser/omnibox";

  const {
    anchor,
    typedPrefix,
    selectedIndex,
    items,
    onSurfaceEl,
    onEvent,
  }: {
    anchor: OverlayRect;
    typedPrefix: string;
    selectedIndex: number;
    items: readonly OmniboxOverlayItem[];
    onSurfaceEl: (el: HTMLElement | null) => void;
    onEvent: (event: ContextOverlayEvent) => void;
  } = $props();

  const padLeft = $derived(Math.min(OMNIBOX_SHADOW_INSET.left, Math.max(0, Math.round(anchor.x))));
  const padTop = $derived(Math.min(OMNIBOX_SHADOW_INSET.top, Math.max(0, Math.round(anchor.y))));

  function trackSurface(node: HTMLElement): { destroy: () => void } {
    onSurfaceEl(node);
    return {
      destroy() {
        onSurfaceEl(null);
      },
    };
  }
</script>

<div
  use:trackSurface
  class="fixed"
  style={`left: ${padLeft}px; top: ${padTop}px; width: ${Math.round(anchor.width)}px;`}
>
  <FloatingSurface
    kind="popover"
    id="ctx-omnibox-list"
    role="listbox"
    class="flex max-h-96 w-full flex-col gap-0.5 overflow-y-auto p-1.5 select-none"
    onpointerdown={(e: PointerEvent) => {
      e.preventDefault();
      e.stopPropagation();
    }}
  >
    {#each items as item, idx (item.id)}
      {@const selected = idx === selectedIndex}
      <button
        type="button"
        role="option"
        aria-selected={selected}
        class={cn(
          "flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left text-xs transition-colors",
          selected ? "bg-secondary text-foreground" : "text-muted-foreground hover:bg-muted/60",
        )}
        onpointerenter={() => onEvent({ target: "omnibox", type: "hover", index: idx })}
        onpointerdown={(e: PointerEvent) => {
          if (e.button !== 0) return;
          e.preventDefault();
          e.stopPropagation();
          onEvent({ target: "omnibox", type: "pick", index: idx, newTab: e.altKey || e.metaKey });
        }}
      >
        {#if item.kind === "search"}
          <Icon name="search" class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate text-foreground">
            {#each highlightText(item.query ?? item.title, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
              <span class={seg.match ? "font-semibold" : undefined}>{seg.text}</span>
            {/each}
          </span>
          <span class="shrink-0 text-2xs text-muted-foreground">
            <Copy id="browser.omnibox.search_google" />
          </span>
        {:else if item.kind === "go"}
          <Icon name="globe" class="size-3.5 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate font-medium text-foreground">
            <Copy id="browser.omnibox.go_to" params={{ url: item.displayUrl }} />
          </span>
        {:else}
          <Icon
            name={item.kind === "tab" && item.pinned ? "pin" : item.kind === "tab" ? "globe" : "clock"}
            class="size-3.5 shrink-0 text-muted-foreground"
          />
          <span class="min-w-0 flex-1 truncate text-foreground">
            {#each highlightText(item.title, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
              <span class={seg.match ? "font-semibold" : undefined}>{seg.text}</span>
            {/each}
          </span>
          <span class="max-w-52 shrink-0 truncate text-2xs text-muted-foreground">
            {#each highlightText(item.displayUrl, typedPrefix) as seg, sIdx (`${sIdx}:${seg.text}`)}
              <span class={seg.match ? "font-semibold text-foreground" : undefined}>{seg.text}</span>
            {/each}
          </span>
          {#if item.kind === "tab"}
            <Badge variant="outline" size="xs">
              <Copy id={item.pinned ? "browser.omnibox.pinned" : "browser.omnibox.switch_tab"} />
            </Badge>
          {/if}
        {/if}
      </button>
    {/each}
    <div
      class="mt-0.5 flex items-center justify-end border-t border-border/60 px-2 pt-1 text-2xs text-muted-foreground"
    >
      <Copy id="browser.omnibox.new_tab_hint" />
    </div>
  </FloatingSurface>
</div>
