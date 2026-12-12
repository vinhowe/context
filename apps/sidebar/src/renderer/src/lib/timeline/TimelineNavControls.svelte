<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, Icon, Tooltip, cn } from "@context/ui";
  import { copyPlain } from "../copy";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const ctrl = useWorkspaceController();
  const SPLIT_RIGHT_SHORTCUT = "⌘\\";
</script>

<div class="mt-1 flex items-center gap-1 border-t border-sidebar-border pt-1.5">
  <div class="flex min-w-0 flex-1 items-center gap-0.5 rounded-control bg-muted/50 p-0.5">
    <Button
      variant={ctrl.timeline.sidebarMode === "timeline" ? "secondary" : "ghost"}
      size="sm"
      tabindex={-1}
      class={cn(
        "h-6 flex-1 justify-center px-1.5 text-2xs",
        ctrl.timeline.sidebarMode !== "timeline" && "text-muted-foreground",
      )}
      onclick={() => ctrl.timeline.setSidebarMode("timeline")}
    >
      <Icon name="clock" class="size-3" />
      <span><Copy id="browser.timeline.mode_timeline" /></span>
    </Button>
    <Button
      variant={ctrl.timeline.sidebarMode === "all" ? "secondary" : "ghost"}
      size="sm"
      tabindex={-1}
      class={cn(
        "h-6 flex-1 justify-center px-1.5 text-2xs",
        ctrl.timeline.sidebarMode !== "all" && "text-muted-foreground",
      )}
      onclick={() => ctrl.timeline.setSidebarMode("all")}
    >
      <Icon name="layers" class="size-3" />
      <span><Copy id="browser.timeline.mode_all" /></span>
    </Button>
  </div>
  <Tooltip label={copyPlain("browser.multiplex.split_right")} shortcut={SPLIT_RIGHT_SHORTCUT} side="bottom">
    <Button
      variant={ctrl.timeline.isMultiPane ? "secondary" : "ghost"}
      size="icon-sm"
      tabindex={-1}
      aria-label={copyPlain("browser.multiplex.split_right")}
      class={cn("h-7 w-7 shrink-0", !ctrl.timeline.isMultiPane && "text-muted-foreground")}
      onclick={() => ctrl.runPaneCommand("pane-split-right")}
    >
      <Icon name="distribute-h" class="size-3.5" />
    </Button>
  </Tooltip>
  <Tooltip label={copyPlain("browser.timeline.toggle_outliner_pane")} side="bottom" align="end">
    <Button
      variant={ctrl.timeline.hasOutlinerPane ? "secondary" : "ghost"}
      size="icon-sm"
      tabindex={-1}
      aria-pressed={ctrl.timeline.hasOutlinerPane}
      aria-label={copyPlain("browser.timeline.toggle_outliner_pane")}
      class={cn("h-7 w-7 shrink-0", !ctrl.timeline.hasOutlinerPane && "text-muted-foreground")}
      onclick={() => ctrl.toggleOutlinerSplit(ctrl.outlinerThreads[0]?.id ?? null)}
    >
      <Icon name="list-tree" class="size-3.5" />
    </Button>
  </Tooltip>
</div>
