<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import BrowserSidebarTabs from "../browser/BrowserSidebarTabs.svelte";
  import type { BrowserStore } from "../browser/browser.svelte";
  import type { TimelineStore } from "./store.svelte";

  const {
    timeline,
    browserStore,
    visibleTabs,
    browserActive,
    extensionsActive,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onOpenExtensions,
    onSplitRight,
    onToggleOutlinerSplit,
  }: {
    timeline: TimelineStore;
    browserStore: BrowserStore;
    visibleTabs?: readonly BrowserTabSummary[] | undefined;
    browserActive: boolean;
    extensionsActive: boolean;
    onSelectTab: (uid: string) => void;
    onNewTab: () => void;
    onCloseTab: (uid: string) => void;
    onOpenExtensions: () => void;
    onSplitRight: () => void;
    onToggleOutlinerSplit: () => void;
  } = $props();
</script>

<div class="mt-1 flex items-center gap-1 border-t border-sidebar-border pt-1.5">
  <div class="flex min-w-0 flex-1 items-center gap-0.5 rounded-control bg-muted/50 p-0.5">
    <Button
      variant={timeline.sidebarMode === "timeline" ? "secondary" : "ghost"}
      size="sm"
      tabindex={-1}
      class={cn(
        "h-6 flex-1 justify-center px-1.5 text-2xs",
        timeline.sidebarMode !== "timeline" && "text-muted-foreground",
      )}
      onclick={() => timeline.setSidebarMode("timeline")}
    >
      <Icon name="clock" class="size-3" />
      <span><Copy id="browser.timeline.mode_timeline" /></span>
    </Button>
    <Button
      variant={timeline.sidebarMode === "all" ? "secondary" : "ghost"}
      size="sm"
      tabindex={-1}
      class={cn("h-6 flex-1 justify-center px-1.5 text-2xs", timeline.sidebarMode !== "all" && "text-muted-foreground")}
      onclick={() => timeline.setSidebarMode("all")}
    >
      <Icon name="layers" class="size-3" />
      <span><Copy id="browser.timeline.mode_all" /></span>
    </Button>
  </div>
  <Tooltip label={copyPlain("browser.multiplex.split_right")} shortcut="⌘\" side="bottom">
    <Button
      variant={timeline.isMultiPane ? "secondary" : "ghost"}
      size="icon-sm"
      tabindex={-1}
      aria-label={copyPlain("browser.multiplex.split_right")}
      class={cn("h-7 w-7 shrink-0", !timeline.isMultiPane && "text-muted-foreground")}
      onclick={onSplitRight}
    >
      <Icon name="distribute-h" class="size-3.5" />
    </Button>
  </Tooltip>
  <Tooltip label={copyPlain("browser.timeline.toggle_outliner_pane")} side="bottom" align="end">
    <Button
      variant={timeline.hasOutlinerPane ? "secondary" : "ghost"}
      size="icon-sm"
      tabindex={-1}
      aria-pressed={timeline.hasOutlinerPane}
      aria-label={copyPlain("browser.timeline.toggle_outliner_pane")}
      class={cn("h-7 w-7 shrink-0", !timeline.hasOutlinerPane && "text-muted-foreground")}
      onclick={onToggleOutlinerSplit}
    >
      <Icon name="list-tree" class="size-3.5" />
    </Button>
  </Tooltip>
</div>

{#if timeline.sidebarMode === "all"}
  <BrowserSidebarTabs
    store={browserStore}
    {visibleTabs}
    {browserActive}
    {extensionsActive}
    {onSelectTab}
    {onNewTab}
    {onCloseTab}
    {onOpenExtensions}
  />
{/if}
