<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import GutterMark from "../GutterMark.svelte";
  import GutterRow from "../GutterRow.svelte";
  import { copyPlain } from "../copy";
  import { rowTint } from "../stance";
  import RowHoverActions from "./RowHoverActions.svelte";
  import { closedItemRowId, closedToggleRowId } from "./sidebar-tree";
  import { closedItemKey } from "./task-items";
  import type { TaskClosedItem } from "./types";

  const {
    taskId,
    closedItems,
    expanded,
    cursorRowId = null,
    sidebarFocused = false,
    onToggle,
    onRestoreItem,
    onDismissItem,
  }: {
    taskId: string;
    closedItems: readonly TaskClosedItem[];
    expanded: boolean;
    cursorRowId?: string | null;
    sidebarFocused?: boolean;
    onToggle: () => void;
    onRestoreItem: (item: TaskClosedItem, split: boolean) => void;
    onDismissItem: (item: TaskClosedItem) => void;
  } = $props();

  const toggleId = $derived(closedToggleRowId(taskId));
  const toggleSelected = $derived(sidebarFocused && cursorRowId === toggleId);
  const toggleTint = $derived(rowTint(null, toggleSelected, sidebarFocused));
</script>

{#if closedItems.length > 0}
  <div
    data-sidebar-row={toggleId}
    class={cn(
      "relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground",
      toggleTint,
      toggleSelected && "text-foreground",
    )}
  >
    <GutterRow depth={1} selected={toggleSelected}>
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
    </GutterRow>
  </div>
  {#if expanded}
    {#each closedItems as item (closedItemKey(item))}
      {@const rowId = closedItemRowId(taskId, item)}
      {@const rowSelected = sidebarFocused && cursorRowId === rowId}
      <div
        data-sidebar-row={rowId}
        class={cn(
          "group/row relative flex items-baseline gap-1.5 rounded-control px-1.5 py-0.5 text-muted-foreground transition-colors hover:text-foreground",
          rowTint(null, rowSelected, sidebarFocused),
          rowSelected && "text-foreground",
        )}
      >
        <GutterRow depth={2} selected={rowSelected}>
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
            onclick={(e: MouseEvent) => onRestoreItem(item, e.shiftKey)}
          >
            {item.title}
          </button>
        </GutterRow>
        <RowHoverActions group="row" selected={rowSelected}>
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
        </RowHoverActions>
      </div>
    {/each}
  {/if}
{/if}
