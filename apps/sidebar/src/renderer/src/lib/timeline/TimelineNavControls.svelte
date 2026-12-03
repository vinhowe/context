<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import BrowserSidebarTabs from "../browser/BrowserSidebarTabs.svelte";
  import type { BrowserStore } from "../browser/browser.svelte";
  import type { TimelineStore } from "./store.svelte";

  const {
    timeline,
    browserStore,
    browserActive,
    extensionsActive,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onOpenExtensions,
  }: {
    timeline: TimelineStore;
    browserStore: BrowserStore;
    browserActive: boolean;
    extensionsActive: boolean;
    onSelectTab: (id: number) => void;
    onNewTab: () => void;
    onCloseTab: (id: number) => void;
    onOpenExtensions: () => void;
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
  <Button
    variant={timeline.dockOpen ? "secondary" : "ghost"}
    size="icon-sm"
    tabindex={-1}
    aria-pressed={timeline.dockOpen}
    aria-label={copyPlain("browser.timeline.toggle_outliner_pane")}
    class={cn("h-7 w-7 shrink-0", !timeline.dockOpen && "text-muted-foreground")}
    onclick={() => timeline.toggleDock()}
  >
    <Icon name="list-tree" class="size-3.5" />
  </Button>
</div>

{#if timeline.sidebarMode === "all"}
  <BrowserSidebarTabs
    store={browserStore}
    {browserActive}
    {extensionsActive}
    {onSelectTab}
    {onNewTab}
    {onCloseTab}
    {onOpenExtensions}
  />
{/if}
