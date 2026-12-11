<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import { UNASSIGNED_DROP_ID, type TaskDragController } from "./drag.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import type { MoveSurfaceRequest, PaneSurface } from "./types";
  import { tabWorkspaceKey } from "./workspace";

  const {
    tabs,
    active,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    drag,
    onPauseTask,
    onSelectTab,
    onSplitSurface,
    onCloseTab,
    onAssignTab,
    onMoveSurface,
  }: {
    tabs: readonly BrowserTabSummary[];
    active: boolean;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    drag: TaskDragController;
    onPauseTask: () => void;
    onSelectTab: (uid: string, split?: boolean, workspaceId?: string | null) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onCloseTab: (uid: string) => void;
    onAssignTab: (tab: BrowserTabSummary) => void;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
  } = $props();

  let open = $state(true);
  const dropOver = $derived(drag.isOver(null));
</script>

{#if tabs.length > 0 || drag.canDropOn(null)}
  <div
    role="region"
    aria-label={copyPlain("browser.timeline.unassigned")}
    data-drop-workspace={UNASSIGNED_DROP_ID}
    data-drop-label={copyPlain("browser.timeline.unassigned")}
    class={cn(
      "mt-1 rounded-control border px-1 py-1 transition-colors",
      dropOver
        ? "border-ring bg-sidebar-accent/70 ring-2 ring-ring/40"
        : active
          ? "border-border bg-sidebar-accent/45"
          : "border-transparent border-t-sidebar-border",
    )}
  >
    <div class="flex items-center gap-1 px-0.5">
      <button
        type="button"
        tabindex={-1}
        class={cn(
          "flex h-6 min-w-0 flex-1 items-center gap-1.5 text-left text-2xs font-medium transition-colors outline-none",
          active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
        onclick={onPauseTask}
      >
        <Icon name="inbox" class="size-3 shrink-0" />
        <span class="min-w-0 flex-1 truncate"><Copy id="browser.timeline.unassigned" /></span>
        <span class="tabular-nums">{tabs.length}</span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain(open ? "browser.timeline.collapse" : "browser.timeline.expand")}
        class="text-muted-foreground"
        onclick={() => (open = !open)}
      >
        <Icon name={open ? "chevron-down" : "chevron-right"} class="size-3" />
      </Button>
    </div>
    {#if open && tabs.length > 0}
      <div class="mt-0.5 flex flex-col gap-0.5">
        {#each tabs as tab (tab.uid)}
          {@const key = tabWorkspaceKey(tab.uid)}
          <TimelineItemRow
            title={tab.title || tab.url}
            selected={focusedSurfaceKey === key}
            visible={visibleSurfaceKeys.has(key)}
            dragging={drag.dragging && drag.active?.key === `unassigned:${key}`}
            removeLabel={copyPlain("browser.sidebar.close_tab")}
            onOpen={(e: MouseEvent) => onSelectTab(tab.uid, e.shiftKey, null)}
            onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
            onRemove={() => onCloseTab(tab.uid)}
            onPointerDown={(e: PointerEvent) =>
              drag.begin(
                e,
                {
                  key: `unassigned:${key}`,
                  surfaceKey: key,
                  item: { kind: "browser", tabUid: tab.uid },
                  fromTaskId: null,
                  label: tab.title || tab.url,
                },
                { onMove: onMoveSurface },
              )}
          >
            {#snippet leading()}
              {#if tab.loading}
                <Icon
                  name="loader"
                  class="size-3 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none"
                />
              {:else if tab.favicon}
                <img src={tab.favicon} alt="" draggable={false} class="size-3 shrink-0 rounded-xs object-contain" />
              {:else}
                <Icon name="globe" class="size-3 shrink-0 text-muted-foreground" />
              {/if}
            {/snippet}
            {#snippet extraAction()}
              <Button
                variant="ghost"
                size="icon-xs"
                tabindex={-1}
                aria-label={copyPlain("browser.timeline.assign_tasks")}
                class="opacity-0 transition-opacity group-hover/row:opacity-100"
                onclick={(e: MouseEvent) => {
                  e.stopPropagation();
                  onAssignTab(tab);
                }}
              >
                <Icon name="tag" class="size-2.5" />
              </Button>
            {/snippet}
          </TimelineItemRow>
        {/each}
      </div>
    {/if}
  </div>
{/if}
