<script lang="ts">
  // Unified hold-tap-release vertical MRU switcher overlay:
  // - Ctrl+Tab across Tasks (`data-task-mru-switcher`)
  // - Option+Tab within Active Workspace (`data-workspace-mru-switcher`)
  import { onMount } from "svelte";
  import { mruStore, PaletteDialog } from "@context/agents";
  import { Copy } from "@context/dev-review";
  import { Icon, Kbd, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import BrowserTabFavicon from "../browser/BrowserTabFavicon.svelte";
  import { copyPlain } from "../copy";
  import { resolveDisplayTitle } from "./titles";
  import { isTaskPrivate, taskDisplayLabel, taskDotClass, type TimelineTask } from "./types";
  import { outlinerWorkspaceKey } from "./workspace";
  import { useWorkspaceController } from "./workspace-controller.svelte";

  const ctrl = useWorkspaceController();
  const mru = ctrl.mru;

  const liveTabsByUid = $derived(new Map(ctrl.browserStore.snapshot.tabs.map((t) => [t.uid, t])));
  const liveTitlesByKey = $derived(ctrl.liveTitlesByKey);

  function previewTabs(task: TimelineTask): BrowserTabSummary[] {
    return task.tabUids.map((uid) => liveTabsByUid.get(uid)).filter((t): t is BrowserTabSummary => t !== undefined);
  }

  function commitTask(task: TimelineTask): void {
    ctrl.switchTaskAndRestore(task.id);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if (mru.open && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t") {
      mru.closeWorkspace();
      mru.closeTasks();
      return;
    }
    if (mru.handleKeyDown(event, commitTask, ctrl.selectWorkspaceItem)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (mru.handleKeyUp(event, commitTask)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function onBlur(): void {
    if (mru.taskOpen) mru.closeTasks();
  }

  onMount(() => {
    window.sidebar.onCycle((phase) => {
      if (phase.phase === "start") mruStore.close();
      ctrl.handleOptionCycle(phase);
    });
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", onBlur);
    };
  });
</script>

{#if mru.taskOpen}
  <PaletteDialog
    selectedIndex={mru.taskIndex}
    backdropClass="items-center bg-background/40"
    surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
    headerClass="h-9 justify-between gap-2"
    role="dialog"
    aria-modal="true"
    aria-label={copyPlain("browser.timeline.mru_tasks_title")}
    tabindex={-1}
    data-modal-dialog="true"
    data-task-mru-switcher
    onClose={() => mru.closeTasks()}
  >
    {#snippet header()}
      <span class="flex items-center gap-1.5 text-xs font-medium text-foreground">
        <Icon name="clock" class="size-3.5 text-muted-foreground" />
        <Copy id="browser.timeline.mru_tasks_title" />
      </span>
      <span class="text-2xs text-muted-foreground">
        <Copy id="browser.timeline.mru_tasks_release" />
      </span>
    {/snippet}

    {#each mru.taskList as task, idx (task.id)}
      {@const tabs = previewTabs(task)}
      {@const terminalCount = (task.terminals ?? []).length}
      {@const isCurrent = task.id === ctrl.timeline.state.activeTaskId}
      {@const isPrivate = isTaskPrivate(task)}
      {@const hiddenPrivate = isPrivate && !isCurrent}
      {@const displayName = taskDisplayLabel(task, isCurrent)}
      <button
        type="button"
        role="option"
        aria-selected={idx === mru.taskIndex}
        tabindex={-1}
        data-index={idx}
        class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
        onpointermove={() => mru.hoverTask(idx)}
        onclick={() => mru.commitTask(commitTask, task)}
      >
        <span
          class={cn(
            "size-2.5 shrink-0 rounded-full",
            isPrivate
              ? isCurrent
                ? "border-[1.5px] border-foreground bg-transparent"
                : "border-[1.5px] border-muted-foreground/70 bg-transparent"
              : taskDotClass(task.color),
          )}
        ></span>
        <span class="flex min-w-0 flex-1 flex-col gap-0.5">
          <span class="flex items-center gap-1.5">
            <span class="truncate font-medium text-foreground">{displayName}</span>
            {#if isCurrent}
              <span class="shrink-0 text-3xs font-medium text-primary">
                <Copy id="browser.timeline.current_badge" />
              </span>
            {/if}
          </span>
          {#if !hiddenPrivate}
            <span class="flex items-center gap-2 truncate text-2xs text-muted-foreground">
              {#if tabs.length > 0}
                <span class="inline-flex min-w-0 items-center gap-1 truncate">
                  <Icon name="globe" class="size-3 shrink-0" />
                  <span class="truncate">
                    {tabs
                      .slice(0, 2)
                      .map((t) => t.title || t.url)
                      .join(", ")}
                  </span>
                </span>
              {/if}
              {#if task.outlinerThreads[0]}
                {@const firstNote = task.outlinerThreads[0]}
                <span class="inline-flex shrink-0 items-center gap-1">
                  <Icon name="list-tree" class="size-3" />
                  <span class="max-w-28 truncate">
                    {resolveDisplayTitle(
                      liveTitlesByKey.get(outlinerWorkspaceKey(firstNote.threadId)),
                      firstNote.title,
                      "Note",
                    )}
                  </span>
                </span>
              {/if}
              {#if task.agentThreads.length > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="bot" class="size-3" />
                  <span>{task.agentThreads.length}</span>
                </span>
              {/if}
              {#if task.canvasBoards.length > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="pen" class="size-3" />
                  <span>{task.canvasBoards.length}</span>
                </span>
              {/if}
              {#if terminalCount > 0}
                <span class="inline-flex shrink-0 items-center gap-1 tabular-nums">
                  <Icon name="terminal" class="size-3" />
                  <span>{terminalCount}</span>
                </span>
              {/if}
            </span>
          {/if}
        </span>
        <span class="flex shrink-0 items-center gap-1 text-2xs text-muted-foreground tabular-nums">
          {#if !hiddenPrivate && tabs.length > 0}
            <span class="rounded-sm bg-muted px-1.5 py-0.5">{tabs.length}</span>
          {/if}
        </span>
      </button>
    {/each}

    {#snippet footer()}
      <span class="flex items-center gap-1">
        <Kbd>Ctrl+Tab</Kbd><Kbd>Ctrl+J</Kbd><Kbd>Ctrl+K</Kbd>
        <Copy id="browser.timeline.mru_cycle" />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <Copy id="browser.timeline.mru_cancel" />
      </span>
    {/snippet}
  </PaletteDialog>
{:else if mru.workspaceOpen}
  {@const task = mru.workspaceTask}
  <PaletteDialog
    selectedIndex={mru.workspaceIndex}
    backdropClass="items-center bg-background/40"
    surfaceClass="max-h-[60vh] w-[min(34rem,90vw)]"
    headerClass="h-9 justify-between gap-2"
    role="dialog"
    aria-modal="true"
    aria-label={copyPlain("browser.timeline.mru_workspace_title")}
    tabindex={-1}
    data-modal-dialog="true"
    data-workspace-mru-switcher
    onClose={() => mru.closeWorkspace()}
  >
    {#snippet header()}
      <span class="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
        {#if task}
          <span class={cn("size-2 shrink-0 rounded-full", taskDotClass(task.color))}></span>
          <span class="truncate">{task.name}</span>
        {:else}
          <span class="size-2 shrink-0 rounded-full bg-muted-foreground/40"></span>
          <span class="truncate"><Copy id="browser.timeline.unassigned" /></span>
        {/if}
      </span>
      <span class="shrink-0 text-2xs text-muted-foreground">
        <Copy id="browser.timeline.mru_workspace_release" />
      </span>
    {/snippet}

    {#if mru.workspaceItems.length === 0}
      <div class="px-3 py-5 text-center text-xs text-muted-foreground">
        <Copy id="browser.timeline.mru_workspace_empty" />
      </div>
    {:else}
      {#each mru.workspaceItems as item, idx (item.key)}
        {@const isCurrent = item.key === ctrl.focusedSurfaceKey}
        {@const isClosed = item.kind === "closed-tab"}
        <button
          type="button"
          role="option"
          aria-selected={idx === mru.workspaceIndex}
          tabindex={-1}
          data-index={idx}
          class="flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-pod-hover aria-selected:bg-pod-hover aria-selected:text-foreground"
          onpointermove={() => mru.hoverWorkspace(idx)}
          onclick={(e: MouseEvent) => mru.commitWorkspace(ctrl.selectWorkspaceItem, item, e.shiftKey)}
        >
          <span class="flex size-4 shrink-0 items-center justify-center text-muted-foreground">
            {#if item.kind === "tab" || item.kind === "closed-tab"}
              {#if item.favicon}
                <BrowserTabFavicon src={item.favicon} class={cn(isClosed && "opacity-55")} />
              {:else}
                <Icon name="globe" class={cn("size-3.5", isClosed && "opacity-55")} />
              {/if}
            {:else if item.kind === "agent"}
              <Icon name="bot" class="size-3.5" />
            {:else if item.kind === "canvas"}
              <Icon name="pen" class="size-3.5" />
            {:else if item.kind === "terminal"}
              <Icon name="terminal" class="size-3.5" />
            {:else}
              <Icon name="list-tree" class="size-3.5" />
            {/if}
          </span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class={cn("truncate font-medium", isClosed ? "text-muted-foreground" : "text-foreground")}>
              {item.title}
            </span>
            <span class="truncate text-2xs text-muted-foreground">{item.subtitle}</span>
          </span>
          {#if isCurrent}
            <span class="shrink-0 text-3xs font-medium text-primary">
              <Copy id="browser.timeline.current_badge" />
            </span>
          {:else if isClosed}
            <span class="shrink-0 text-3xs text-muted-foreground">
              <Copy id="browser.timeline.closed_badge" />
            </span>
          {/if}
        </button>
      {/each}
    {/if}

    {#snippet footer()}
      <span class="flex items-center gap-1">
        <Kbd>Option+Tab</Kbd>
        <Copy id="browser.timeline.mru_cycle" />
      </span>
      <span class="flex items-center gap-1">
        <Kbd>Shift+Enter</Kbd>
        <Copy id="browser.multiplex.split_action" />
      </span>
      <span class="ml-auto flex items-center gap-1">
        <Kbd>Esc</Kbd>
        <Copy id="browser.timeline.mru_cancel" />
      </span>
    {/snippet}
  </PaletteDialog>
{/if}
