<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { AgentThreadSummary } from "@context/agents";
  import { Button, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { SvelteSet } from "svelte/reactivity";
  import { copyPlain, draftPlaceholder } from "../copy";
  import type { BrowserStore } from "../browser/browser.svelte";
  import { TaskDragController } from "./drag.svelte";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TaskLinkPicker from "./TaskLinkPicker.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import TimelineSessionCard from "./TimelineSessionCard.svelte";
  import type { TimelineStore } from "./store.svelte";
  import {
    taskDotClass,
    type CanvasBoardOption,
    type MoveSurfaceRequest,
    type OutlinerThreadOption,
    type PaneSurface,
    type TaskAgentLink,
    type TaskCanvasLink,
    type TaskOutlinerLink,
    type TaskTabSnapshot,
    type TimelineTask,
  } from "./types";
  import { tabWorkspaceKey } from "./workspace";

  const {
    timeline,
    browserStore,
    extensionsActive,
    focusedSurfaceKey,
    visibleSurfaceKeys,
    outlinerThreads,
    agentThreads,
    canvasBoards,
    onSelectTab,
    onNewTab,
    onCloseTab,
    onOpenExtensions,
    onOpenOutlinerThread,
    onCreateOutlinerThread,
    onCreateCanvasBoard,
    onOpenAgentThread,
    onOpenCanvasBoard,
    onSplitSurface,
    onCreateTask,
    onSwitchTask,
    onPauseTask,
    onDeleteSession,
    onDeleteTask,
    onMoveSurface,
    onPromoteOutlinerTask,
  }: {
    timeline: TimelineStore;
    browserStore: BrowserStore;
    extensionsActive: boolean;
    focusedSurfaceKey: string | null;
    visibleSurfaceKeys: ReadonlySet<string>;
    outlinerThreads: readonly OutlinerThreadOption[];
    agentThreads: readonly AgentThreadSummary[];
    canvasBoards: readonly CanvasBoardOption[];
    onSelectTab: (uid: string, split?: boolean) => void;
    onNewTab: (url?: string) => void;
    onCloseTab: (uid: string) => void;
    onOpenExtensions: () => void;
    onOpenOutlinerThread: (threadId: string, split?: boolean) => void;
    onCreateOutlinerThread: (taskId: string, name: string) => Promise<void>;
    onCreateCanvasBoard: (taskId: string, title: string) => Promise<void>;
    onOpenAgentThread: (environmentId: string, threadId: string, split?: boolean) => void;
    onOpenCanvasBoard: (boardId: string, split?: boolean) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onCreateTask: (name: string) => TimelineTask | null;
    onSwitchTask: (taskId: string) => void;
    onPauseTask: () => void;
    onDeleteSession: (sessionId: string) => void;
    onDeleteTask: (taskId: string) => void;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
    onPromoteOutlinerTask: (thread: OutlinerThreadOption) => void;
  } = $props();

  const drag = new TaskDragController();
  let newTaskName = $state("");
  let unassignedOpen = $state(true);
  let linkPickerTarget = $state<{
    readonly taskId: string;
    readonly tab: "tabs" | "outliner" | "agents" | "canvas";
  } | null>(null);
  let assignTabTarget = $state<BrowserTabSummary | null>(null);
  const toggledSessions = new SvelteSet<string>();

  const liveTabs = $derived(browserStore.snapshot.tabs);
  const liveTabsByUid = $derived(new Map(liveTabs.map((t) => [t.uid, t])));
  const unassigned = $derived(timeline.unassignedTabs(liveTabs));
  const extCount = $derived(browserStore.snapshot.extensions.length);
  const linkPickerTask = $derived<TimelineTask | null>(
    linkPickerTarget ? (timeline.state.tasks.find((t) => t.id === linkPickerTarget?.taskId) ?? null) : null,
  );
  const inactiveTasks = $derived(timeline.state.tasks.filter((t) => t.id !== timeline.state.activeTaskId));
  const taskQuery = $derived(newTaskName.trim().toLowerCase());
  const matchingOutlinerNodes = $derived(
    taskQuery ? outlinerThreads.filter((t) => t.title.toLowerCase().includes(taskQuery)).slice(0, 4) : [],
  );

  function isSessionExpanded(sessionId: string, active: boolean): boolean {
    return active ? !toggledSessions.has(sessionId) : toggledSessions.has(sessionId);
  }

  function toggleSession(sessionId: string): void {
    if (toggledSessions.has(sessionId)) toggledSessions.delete(sessionId);
    else toggledSessions.add(sessionId);
  }

  function handleCreateTask(event: SubmitEvent): void {
    event.preventDefault();
    const exactNode = outlinerThreads.find((t) => t.title.trim().toLowerCase() === taskQuery);
    if (exactNode) {
      onPromoteOutlinerTask(exactNode);
      newTaskName = "";
      return;
    }
    const created = onCreateTask(newTaskName);
    if (created) newTaskName = "";
  }

  function handleNewTabInTask(taskId: string): void {
    if (timeline.state.activeTaskId !== taskId) onSwitchTask(taskId);
    onNewTab();
  }

  function openItemInTask(taskId: string, split: boolean, open: () => void): void {
    if (!split && timeline.state.activeTaskId !== taskId) onSwitchTask(taskId);
    open();
  }

  function handleRemoveTabFromTask(taskId: string, tab: BrowserTabSummary, shared: boolean): void {
    if (shared) timeline.unlinkTab(taskId, tab.uid);
    else onCloseTab(tab.uid);
  }

  function handleReopenSnapshot(taskId: string, snap: TaskTabSnapshot): void {
    timeline.expectReopenForTask(taskId, snap);
    onNewTab(snap.url);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col border-t border-sidebar-border" data-task-timeline>
  <form class="flex items-center gap-1 px-2 pt-2 pb-1.5" onsubmit={handleCreateTask}>
    <input
      bind:value={newTaskName}
      type="text"
      aria-label={copyPlain("browser.timeline.new_task_placeholder")}
      placeholder={copyPlain("browser.timeline.new_task_placeholder")}
      class={cn(
        "h-7 min-w-0 flex-1 rounded-control border border-sidebar-border bg-background px-2 text-xs text-foreground outline-none placeholder:text-muted-foreground focus:border-ring focus:ring-2 focus:ring-ring/25",
        draftPlaceholder("browser.timeline.new_task_placeholder"),
      )}
    />
    <Button
      type="submit"
      variant="ghost"
      size="icon-sm"
      tabindex={-1}
      disabled={!newTaskName.trim()}
      aria-label={copyPlain("browser.timeline.start_task")}
      class="text-muted-foreground"
    >
      <Icon name="plus" />
    </Button>
  </form>

  {#if matchingOutlinerNodes.length > 0}
    <div class="mx-2 mb-1.5 flex flex-col gap-0.5 rounded-control border border-sidebar-border bg-background p-1">
      {#each matchingOutlinerNodes as node (node.id)}
        <button
          type="button"
          tabindex={-1}
          class="flex h-6 items-center gap-1.5 rounded-sm px-1.5 text-left text-xs text-foreground transition-colors hover:bg-sidebar-accent"
          onclick={() => {
            onPromoteOutlinerTask(node);
            newTaskName = "";
          }}
        >
          <Icon name="list-tree" class="size-3 shrink-0 text-muted-foreground" />
          <span class="min-w-0 flex-1 truncate">{node.title}</span>
          <span class="shrink-0 text-2xs text-muted-foreground"><Copy id="browser.timeline.link_node_hint" /></span>
        </button>
      {/each}
    </div>
  {/if}

  {#if inactiveTasks.length > 0}
    <div class="flex flex-wrap gap-1 px-2 pb-1.5">
      {#each inactiveTasks as task (task.id)}
        {@const chipKey = `chip:${task.id}`}
        <span
          role="group"
          aria-label={task.name}
          class={cn(
            "group/chip inline-flex h-5 max-w-full items-center gap-0.5 rounded-full border pl-1.5 pr-1 text-2xs transition-colors",
            drag.overKey === chipKey
              ? "border-ring bg-sidebar-accent text-foreground ring-2 ring-ring/40"
              : "border-sidebar-border bg-background/70 text-muted-foreground hover:border-border hover:bg-sidebar-accent hover:text-foreground",
          )}
          ondragover={(e: DragEvent) => drag.dragOver(e, chipKey, task.id)}
          ondragleave={(e: DragEvent) => drag.dragLeave(e, chipKey)}
          ondrop={(e: DragEvent) => drag.drop(e, task.id, onMoveSurface)}
        >
          <button
            type="button"
            tabindex={-1}
            class="inline-flex min-w-0 items-center gap-1 outline-none"
            onclick={() => onSwitchTask(task.id)}
          >
            <span class={cn("size-1.5 shrink-0 rounded-full", taskDotClass(task.color))}></span>
            <span class="truncate">{task.name}</span>
          </button>
          <button
            type="button"
            tabindex={-1}
            aria-label={copyPlain("browser.timeline.delete_task")}
            class="hidden size-3.5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:text-destructive group-hover/chip:inline-flex"
            onclick={(e: MouseEvent) => {
              e.stopPropagation();
              onDeleteTask(task.id);
            }}
          >
            <Icon name="x" class="size-2.5" />
          </button>
        </span>
      {/each}
    </div>
  {/if}

  <div class="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-1.5 pb-2">
    {#each timeline.feed as entry (entry.session.id)}
      <TimelineSessionCard
        {entry}
        expanded={isSessionExpanded(entry.session.id, entry.active)}
        {liveTabsByUid}
        {focusedSurfaceKey}
        {visibleSurfaceKeys}
        tasksForTab={(uid: string) => timeline.tasksForTab(uid)}
        tasksForOutliner={(id: string) => timeline.tasksForOutliner(id)}
        tasksForAgent={(envId: string, tid: string) => timeline.tasksForAgent(envId, tid)}
        tasksForCanvas={(boardId: string) => timeline.tasksForCanvas(boardId)}
        onToggleExpand={() => toggleSession(entry.session.id)}
        onResumeTask={() => onSwitchTask(entry.task.id)}
        {onPauseTask}
        onDeleteSession={() => onDeleteSession(entry.session.id)}
        onDeleteTask={() => onDeleteTask(entry.task.id)}
        onSelectTab={(tab: BrowserTabSummary, split: boolean) =>
          openItemInTask(entry.task.id, split, () => onSelectTab(tab.uid, split))}
        onRemoveTabFromTask={(tab: BrowserTabSummary, shared: boolean) =>
          handleRemoveTabFromTask(entry.task.id, tab, shared)}
        onAssignTab={(tab: BrowserTabSummary) => (assignTabTarget = tab)}
        onReopenSnapshot={(snap: TaskTabSnapshot) => handleReopenSnapshot(entry.task.id, snap)}
        onDismissSnapshot={(url: string) => timeline.removeClosedTab(entry.task.id, url)}
        onOpenOutliner={(link: TaskOutlinerLink, split: boolean) =>
          openItemInTask(entry.task.id, split, () => onOpenOutlinerThread(link.threadId, split))}
        onUnlinkOutliner={(link: TaskOutlinerLink) => timeline.toggleOutlinerThread(entry.task.id, link)}
        onOpenAgent={(link: TaskAgentLink, split: boolean) =>
          openItemInTask(entry.task.id, split, () => onOpenAgentThread(link.environmentId, link.threadId, split))}
        onUnlinkAgent={(link: TaskAgentLink) => timeline.toggleAgentThread(entry.task.id, link)}
        onOpenCanvas={(link: TaskCanvasLink, split: boolean) =>
          openItemInTask(entry.task.id, split, () => onOpenCanvasBoard(link.boardId, split))}
        onUnlinkCanvas={(link: TaskCanvasLink) => timeline.toggleCanvasBoard(entry.task.id, link)}
        {onSplitSurface}
        onOpenLinkPicker={(tab: "tabs" | "outliner" | "agents" | "canvas") =>
          (linkPickerTarget = { taskId: entry.task.id, tab })}
        onNewTabInTask={() => handleNewTabInTask(entry.task.id)}
        {drag}
        {onMoveSurface}
      />
    {:else}
      <div
        class="flex flex-col items-center gap-2 rounded-control border border-dashed border-sidebar-border px-3 py-5 text-center"
      >
        <Icon name="clock" class="size-4 text-muted-foreground" />
        <p class="text-xs text-muted-foreground">
          <Copy id="browser.timeline.empty_stream" />
        </p>
        <Button
          variant="outline"
          size="sm"
          tabindex={-1}
          onclick={() => timeline.seedSample(liveTabs, outlinerThreads, agentThreads)}
        >
          <Icon name="play" class="size-3" />
          <Copy id="browser.timeline.seed_sample" />
        </Button>
      </div>
    {/each}

    {#if unassigned.length > 0 || drag.canDropOn(null)}
      <div
        role="region"
        aria-label={copyPlain("browser.timeline.unassigned")}
        class={cn(
          "mt-1 rounded-control border-t border-sidebar-border pt-1.5 transition-colors",
          drag.overKey === "unassigned" && "bg-sidebar-accent/70 ring-2 ring-ring/40",
        )}
        ondragover={(e: DragEvent) => drag.dragOver(e, "unassigned", null)}
        ondragleave={(e: DragEvent) => drag.dragLeave(e, "unassigned")}
        ondrop={(e: DragEvent) => drag.drop(e, null, onMoveSurface)}
      >
        <button
          type="button"
          tabindex={-1}
          class="flex h-6 w-full items-center gap-1.5 px-1.5 text-left text-2xs font-medium text-muted-foreground hover:text-foreground"
          onclick={() => (unassignedOpen = !unassignedOpen)}
        >
          <Icon name={unassignedOpen ? "chevron-down" : "chevron-right"} class="size-3" />
          <Icon name="inbox" class="size-3" />
          <span class="min-w-0 flex-1 truncate"><Copy id="browser.timeline.unassigned" /></span>
          <span class="tabular-nums">{unassigned.length}</span>
        </button>
        {#if unassignedOpen}
          <div class="mt-0.5 flex flex-col gap-0.5">
            {#each unassigned as tab (tab.uid)}
              {@const key = tabWorkspaceKey(tab.uid)}
              <TimelineItemRow
                title={tab.title || tab.url}
                selected={focusedSurfaceKey === key}
                visible={visibleSurfaceKeys.has(key)}
                removeLabel={copyPlain("browser.sidebar.close_tab")}
                onOpen={(e: MouseEvent) => onSelectTab(tab.uid, e.shiftKey)}
                onSplit={() => onSplitSurface({ kind: "browser", tabUid: tab.uid })}
                onRemove={() => onCloseTab(tab.uid)}
                onDragStart={(e: DragEvent) =>
                  drag.start(e, {
                    item: { kind: "browser", tabUid: tab.uid },
                    fromTaskId: null,
                    label: tab.title || tab.url,
                  })}
                onDragEnd={() => drag.clear()}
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
                      assignTabTarget = tab;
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
  </div>

  <div class="flex items-center gap-1 border-t border-sidebar-border px-2 py-1.5">
    <Button
      variant="ghost"
      size="sm"
      tabindex={-1}
      class="h-6 min-w-0 flex-1 justify-start text-muted-foreground"
      onclick={() => onNewTab()}
    >
      <Icon name="plus" class="size-3" />
      <span class="truncate"><Copy id="browser.sidebar.new_tab" /></span>
    </Button>
    {#if timeline.state.tasks.length > 0}
      <Button
        variant="ghost"
        size="icon-sm"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.clear_all")}
        class="text-muted-foreground"
        onclick={() => timeline.clearAll()}
      >
        <Icon name="trash" class="size-3" />
      </Button>
    {:else}
      <Button
        variant="ghost"
        size="icon-sm"
        tabindex={-1}
        aria-label={copyPlain("browser.timeline.seed_sample")}
        class="text-muted-foreground"
        onclick={() => timeline.seedSample(liveTabs, outlinerThreads, agentThreads)}
      >
        <Icon name="play" class="size-3" />
      </Button>
    {/if}
    <Button
      variant={extensionsActive ? "secondary" : "ghost"}
      size={extCount > 0 ? "sm" : "icon-sm"}
      tabindex={-1}
      aria-current={extensionsActive ? "page" : undefined}
      aria-label={copyPlain("browser.sidebar.extensions")}
      class={cn("h-6 tabular-nums", !extensionsActive && "text-muted-foreground")}
      onclick={onOpenExtensions}
    >
      <Icon name="puzzle" class="size-3" />
      {#if extCount > 0}
        <span class="text-2xs text-muted-foreground">{extCount}</span>
      {/if}
    </Button>
  </div>
</div>

{#if linkPickerTask && linkPickerTarget}
  <TaskLinkPicker
    task={linkPickerTask}
    {liveTabs}
    {outlinerThreads}
    {agentThreads}
    {canvasBoards}
    initialTab={linkPickerTarget.tab}
    onToggleTab={(uid: string) => timeline.toggleTabTask(linkPickerTask.id, uid)}
    onToggleOutliner={(thread: OutlinerThreadOption) =>
      timeline.toggleOutlinerThread(linkPickerTask.id, { threadId: thread.id, title: thread.title })}
    onToggleAgent={(agent: AgentThreadSummary) =>
      timeline.toggleAgentThread(linkPickerTask.id, {
        environmentId: agent.environmentId,
        threadId: agent.threadId,
        title: agent.title,
      })}
    onToggleCanvas={(board: CanvasBoardOption) =>
      timeline.toggleCanvasBoard(linkPickerTask.id, { boardId: board.id, title: board.title })}
    onCreateOutlinerThread={(name: string) => onCreateOutlinerThread(linkPickerTask.id, name)}
    onCreateCanvasBoard={(title: string) => onCreateCanvasBoard(linkPickerTask.id, title)}
    onOpenNewTab={() => handleNewTabInTask(linkPickerTask.id)}
    onClose={() => (linkPickerTarget = null)}
  />
{/if}

{#if assignTabTarget}
  <TabTaskMenu
    tab={assignTabTarget}
    tasks={timeline.state.tasks}
    onToggleTask={(taskId: string) => {
      if (assignTabTarget) timeline.toggleTabTask(taskId, assignTabTarget.uid);
    }}
    onCloseTabEverywhere={() => {
      if (assignTabTarget) onCloseTab(assignTabTarget.uid);
    }}
    onClose={() => (assignTabTarget = null)}
  />
{/if}
