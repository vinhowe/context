<script lang="ts">
  import { Copy } from "@context/dev-review";
  import { Button, FloatingSurface, Icon, Separator, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { copyPlain } from "../copy";
  import { isTaskPrivate, taskDisplayLabel, taskDotClass, taskHasTab, type TimelineTask } from "./types";

  const {
    tab,
    tasks,
    activeTaskId = null,
    onToggleTask,
    onCloseTabEverywhere,
    onClose,
  }: {
    tab: BrowserTabSummary;
    tasks: readonly TimelineTask[];
    activeTaskId?: string | null;
    onToggleTask: (taskId: string) => void;
    onCloseTabEverywhere: () => void;
    onClose: () => void;
  } = $props();
</script>

<div
  class="fixed inset-0 z-50 flex items-start justify-center bg-background/40 pt-20"
  data-key-scope="overlay"
  data-modal-dialog=""
  role="presentation"
  onpointerdown={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
  onkeydown={(e) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      onClose();
    }
  }}
>
  <FloatingSurface kind="menu" class="flex w-64 flex-col gap-0.5 p-1.5">
    <div class="flex items-center justify-between gap-1 px-1.5 py-1">
      <span class="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{tab.title || tab.url}</span>
      <Button variant="ghost" size="icon-xs" aria-label={copyPlain("browser.timeline.close")} onclick={onClose}>
        <Icon name="x" class="size-3" />
      </Button>
    </div>
    <p class="px-1.5 pb-1 text-2xs text-muted-foreground">
      <Copy id="browser.timeline.assign_tasks_hint" />
    </p>
    <div class="flex max-h-56 flex-col gap-0.5 overflow-y-auto">
      {#each tasks as task (task.id)}
        {@const linked = taskHasTab(task, tab.uid)}
        {@const isPrivate = isTaskPrivate(task)}
        {@const isCurrent = task.id === activeTaskId}
        <button
          type="button"
          class={cn(
            "flex h-7 items-center gap-2 rounded-control px-2 text-left text-xs transition-colors hover:bg-accent",
            linked && "bg-secondary/70 font-medium",
          )}
          onclick={() => onToggleTask(task.id)}
        >
          <span
            class={cn(
              "size-2 shrink-0 rounded-full",
              isPrivate ? "border-[1.5px] border-muted-foreground/70 bg-transparent" : taskDotClass(task.color),
            )}
          ></span>
          <span class="min-w-0 flex-1 truncate">{taskDisplayLabel(task, isCurrent)}</span>
          {#if linked}
            <Icon name="check" class="size-3 shrink-0 text-foreground" />
          {/if}
        </button>
      {:else}
        <p class="px-2 py-2 text-xs text-muted-foreground">
          <Copy id="browser.timeline.no_tasks_yet" />
        </p>
      {/each}
    </div>
    <Separator class="my-1" />
    <button
      type="button"
      class="flex h-7 items-center gap-1.5 rounded-control px-2 text-left text-xs text-destructive transition-colors hover:bg-destructive/10"
      onclick={() => {
        onCloseTabEverywhere();
        onClose();
      }}
    >
      <Icon name="x" class="size-3.5 shrink-0" />
      <span><Copy id="browser.timeline.close_tab_everywhere" /></span>
    </button>
  </FloatingSurface>
</div>
