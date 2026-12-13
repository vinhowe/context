<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import GutterMark from "../GutterMark.svelte";
  import { copyPlain } from "../copy";
  import SidebarTreeRow from "./SidebarTreeRow.svelte";
  import { closedItemRowId, closedToggleRowId } from "./sidebar-tree";
  import { closedItemKey } from "./task-items";
  import type { TaskClosedItem } from "./types";

  const {
    taskId,
    closedItems,
    expanded,
    cursorRowId = null,
    sidebarFocused = false,
    selectedKeys,
    radiusFor,
    onPointerSelect,
    onToggle,
    onRestoreItem,
    onDismissItem,
  }: {
    taskId: string;
    closedItems: readonly TaskClosedItem[];
    expanded: boolean;
    cursorRowId?: string | null;
    sidebarFocused?: boolean;
    selectedKeys?: ReadonlySet<string>;
    radiusFor?: (rowId: string) => string;
    onPointerSelect?: (rowId: string, event: MouseEvent) => boolean;
    onToggle: () => void;
    onRestoreItem: (item: TaskClosedItem, split: boolean) => void;
    onDismissItem: (item: TaskClosedItem) => void;
  } = $props();

  const toggleId = $derived(closedToggleRowId(taskId));
  const toggleSelected = $derived(sidebarFocused && cursorRowId === toggleId);
</script>

{#if closedItems.length > 0}
  <SidebarTreeRow
    rowId={toggleId}
    depth={1}
    selected={toggleSelected}
    focused={sidebarFocused}
    class={cn("text-muted-foreground hover:text-foreground", toggleSelected && "text-foreground")}
  >
    {#snippet mark()}
      <GutterMark font="font-sans">
        <Icon name={expanded ? "chevron-down" : "chevron-right"} class="size-2.5" />
      </GutterMark>
    {/snippet}
    <button
      type="button"
      tabindex={-1}
      class="block w-full truncate text-left font-sans text-2xs tabular-nums outline-none"
      onclick={onToggle}
    >
      <Copy id="browser.timeline.closed_count" params={{ count: closedItems.length }} />
    </button>
  </SidebarTreeRow>
  {#if expanded}
    {#each closedItems as item (closedItemKey(item))}
      {@const rowId = closedItemRowId(taskId, item)}
      {@const inVisual = selectedKeys?.has(rowId) === true}
      {@const rowSelected = (sidebarFocused && cursorRowId === rowId) || inVisual}
      <SidebarTreeRow
        {rowId}
        depth={2}
        selected={rowSelected}
        focused={sidebarFocused}
        visual={inVisual}
        radius={radiusFor ? radiusFor(rowId) : "rounded-control"}
        class={cn("text-muted-foreground hover:text-foreground", rowSelected && "text-foreground")}
      >
        {#snippet mark()}
          <GutterMark font="font-sans">
            {#if item.kind === "agent"}
              <Icon name="bot" class="size-3 shrink-0" />
            {:else if item.kind === "outliner"}
              <Icon name="list-tree" class="size-3 shrink-0" />
            {:else if item.kind === "canvas"}
              <Icon name="pen" class="size-3 shrink-0" />
            {:else if item.favicon}
              <BrowserTabFavicon src={item.favicon} class="size-3 opacity-65" />
            {:else}
              <Icon name="rotate-ccw" class="size-2.5 shrink-0" />
            {/if}
          </GutterMark>
        {/snippet}
        <button
          type="button"
          tabindex={-1}
          class="block w-full truncate text-left font-sans tracking-tight outline-none"
          onclick={(e: MouseEvent) => {
            if (onPointerSelect?.(rowId, e)) return;
            onRestoreItem(item, e.altKey);
          }}
        >
          {item.title}
        </button>
        {#snippet actions()}
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.dismiss_closed")}
            class="size-4 text-muted-foreground hover:text-foreground"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onDismissItem(item);
            }}
          >
            <Icon name="x" class="size-2.5" />
          </Button>
        {/snippet}
      </SidebarTreeRow>
    {/each}
  {/if}
{/if}
