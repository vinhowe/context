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
  const hasFocusedChild = $derived(
    focusedSurfaceKey !== null && tabs.some((tab) => tabWorkspaceKey(tab.uid) === focusedSurfaceKey),
  );
</script>

{#if tabs.length > 0 || drag.canDropOn(null)}
  <div
    role="region"
    aria-label={copyPlain("browser.timeline.unassigned")}
    data-drop-workspace={UNASSIGNED_DROP_ID}
    data-drop-label={copyPlain("browser.timeline.unassigned")}
    class={cn(
      "mt-1 border-t border-sidebar-border/60 pt-1 transition-colors",
      dropOver && "rounded-control border-transparent bg-sidebar-accent/60 ring-2 ring-ring/40",
    )}
  >
    <div
      class={cn(
        "group flex items-center gap-1 rounded-control px-1.5 py-0.5 leading-4 transition-colors",
        active && (!open || !hasFocusedChild) && "surface-row-selected",
      )}
    >
      <button
        type="button"
        tabindex={-1}
        class={cn(
          "flex min-w-0 flex-1 items-center gap-1 text-left text-xs transition-colors outline-none",
          active ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
        onclick={onPauseTask}
      >
        <span class="flex w-3 shrink-0 items-center justify-center">
          <Icon name="inbox" class="size-3 shrink-0" />
        </span>
        <span class="min-w-0 flex-1 truncate"><Copy id="browser.timeline.unassigned" /></span>
        <span class="shrink-0 text-3xs font-normal text-muted-foreground/70 tabular-nums group-hover:hidden">
          {tabs.length}
        </span>
      </button>
      <Button
        variant="ghost"
        size="icon-xs"
        tabindex={-1}
        aria-label={copyPlain(open ? "browser.timeline.collapse" : "browser.timeline.expand")}
        class="hidden size-4 text-muted-foreground hover:text-foreground group-hover:inline-flex"
        onclick={() => (open = !open)}
      >
        <Icon name={open ? "chevron-down" : "chevron-right"} class="size-2.5" />
      </Button>
    </div>
    {#if open && tabs.length > 0}
      <div class="relative flex flex-col">
        <span
          aria-hidden="true"
          class="surface-indent-rail pointer-events-none absolute top-0.5 bottom-0.5 z-10 w-px"
          style:left="11.5px"
        ></span>
        {#each tabs as tab (tab.uid)}
          {@const key = tabWorkspaceKey(tab.uid)}
          <TimelineItemRow
            title={tab.title || tab.url}
            indent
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
                class="size-4 text-muted-foreground hover:text-foreground"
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
