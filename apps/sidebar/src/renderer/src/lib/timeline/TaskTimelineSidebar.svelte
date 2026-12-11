<script lang="ts">
  import { Copy } from "@context/dev-review";
  import type { AgentThreadSummary } from "@context/agents";
  import { Button, Icon, cn } from "@context/ui";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { SvelteSet } from "svelte/reactivity";
  import { copyPlain, draftPlaceholder } from "../copy";
  import type { BrowserStore } from "../browser/browser.svelte";
  import { TaskDragController, UNASSIGNED_DROP_ID } from "./drag.svelte";
  import TabTaskMenu from "./TabTaskMenu.svelte";
  import TaskLinkPicker from "./TaskLinkPicker.svelte";
  import TimelineItemRow from "./TimelineItemRow.svelte";
  import TimelineTaskCard from "./TimelineTaskCard.svelte";
  import { buildLiveTitleMap } from "./titles";
  import type { TimelineStore } from "./store.svelte";
  import type {
    CanvasBoardOption,
    MoveSurfaceRequest,
    OutlinerThreadOption,
    PaneSurface,
    ReorderTaskItemRequest,
    TaskAgentLink,
    TaskCanvasLink,
    TaskOutlinerLink,
    TaskTabSnapshot,
    TimelineTask,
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
    onReopenClosedTab,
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
    onDeleteTask,
    onMoveSurface,
    onUnsplitGroup,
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
    onSelectTab: (uid: string, split?: boolean, workspaceId?: string | null) => void;
    onNewTab: (url?: string) => void;
    onReopenClosedTab: (taskId: string, snap: TaskTabSnapshot, split?: boolean) => void;
    onCloseTab: (uid: string) => void;
    onOpenExtensions: () => void;
    onOpenOutlinerThread: (threadId: string, split?: boolean, workspaceId?: string | null) => void;
    onCreateOutlinerThread: (taskId: string, name: string) => Promise<void>;
    onCreateCanvasBoard: (taskId: string, title: string) => Promise<void>;
    onOpenAgentThread: (environmentId: string, threadId: string, split?: boolean, workspaceId?: string | null) => void;
    onOpenCanvasBoard: (boardId: string, split?: boolean, workspaceId?: string | null) => void;
    onSplitSurface: (surface: PaneSurface) => void;
    onCreateTask: (name: string) => TimelineTask | null;
    onSwitchTask: (taskId: string) => void;
    onPauseTask: () => void;
    onDeleteTask: (taskId: string) => void;
    onMoveSurface: (req: MoveSurfaceRequest) => void;
    onUnsplitGroup: (taskId: string, memberKey: string) => void;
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
  const collapsedTasks = new SvelteSet<string>();

  // invariant-ignore: no-unreasoned-effect -- releases window pointer listeners if the sidebar unmounts mid-drag
  $effect(() => () => drag.destroy());

  const liveTabs = $derived(browserStore.snapshot.tabs);
  const liveTabsByUid = $derived(new Map(liveTabs.map((t) => [t.uid, t])));
  const liveTitlesByKey = $derived(buildLiveTitleMap({ agentThreads, outlinerThreads, canvasBoards }));
  const unassigned = $derived(timeline.unassignedTabs(liveTabs));
  const unassignedActive = $derived(timeline.state.activeTaskId === null);
  const extCount = $derived(browserStore.snapshot.extensions.length);
  const linkPickerTask = $derived<TimelineTask | null>(
    linkPickerTarget ? (timeline.state.tasks.find((t) => t.id === linkPickerTarget?.taskId) ?? null) : null,
  );
  const taskQuery = $derived(newTaskName.trim().toLowerCase());
  const matchingOutlinerNodes = $derived(
    taskQuery ? outlinerThreads.filter((t) => t.title.toLowerCase().includes(taskQuery)).slice(0, 4) : [],
  );

  function toggleTaskExpand(taskId: string): void {
    if (collapsedTasks.has(taskId)) collapsedTasks.delete(taskId);
    else collapsedTasks.add(taskId);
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

  function handleRemoveTabFromTask(taskId: string, tab: BrowserTabSummary, shared: boolean): void {
    if (shared) timeline.unlinkTab(taskId, tab.uid);
    else onCloseTab(tab.uid);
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

  <div class="scroll-quiet flex min-h-0 flex-1 flex-col overflow-y-auto px-2 pt-1 pb-2">
    {#each timeline.taskCards as entry (entry.task.id)}
      <TimelineTaskCard
        {entry}
        expanded={!collapsedTasks.has(entry.task.id)}
        {liveTabsByUid}
        {liveTitlesByKey}
        {focusedSurfaceKey}
        {visibleSurfaceKeys}
        tasksForTab={(uid: string) => timeline.tasksForTab(uid)}
        tasksForOutliner={(id: string) => timeline.tasksForOutliner(id)}
        tasksForAgent={(envId: string, tid: string) => timeline.tasksForAgent(envId, tid)}
        tasksForCanvas={(boardId: string) => timeline.tasksForCanvas(boardId)}
        onToggleExpand={() => toggleTaskExpand(entry.task.id)}
        onActivateTask={() => onSwitchTask(entry.task.id)}
        {onPauseTask}
        onDeleteTask={() => onDeleteTask(entry.task.id)}
        onSelectTab={(tab: BrowserTabSummary, split: boolean) => onSelectTab(tab.uid, split, entry.task.id)}
        onRemoveTabFromTask={(tab: BrowserTabSummary, shared: boolean) =>
          handleRemoveTabFromTask(entry.task.id, tab, shared)}
        onAssignTab={(tab: BrowserTabSummary) => (assignTabTarget = tab)}
        onReopenSnapshot={(snap: TaskTabSnapshot, split: boolean) => onReopenClosedTab(entry.task.id, snap, split)}
        onDismissSnapshot={(url: string) => timeline.removeClosedTab(entry.task.id, url)}
        onOpenOutliner={(link: TaskOutlinerLink, split: boolean) =>
          onOpenOutlinerThread(link.threadId, split, entry.task.id)}
        onUnlinkOutliner={(link: TaskOutlinerLink) => timeline.toggleOutlinerThread(entry.task.id, link)}
        onOpenAgent={(link: TaskAgentLink, split: boolean) =>
          onOpenAgentThread(link.environmentId, link.threadId, split, entry.task.id)}
        onUnlinkAgent={(link: TaskAgentLink) => timeline.toggleAgentThread(entry.task.id, link)}
        onOpenCanvas={(link: TaskCanvasLink, split: boolean) => onOpenCanvasBoard(link.boardId, split, entry.task.id)}
        onUnlinkCanvas={(link: TaskCanvasLink) => timeline.toggleCanvasBoard(entry.task.id, link)}
        {onSplitSurface}
        onUnsplitGroup={(memberKey: string) => onUnsplitGroup(entry.task.id, memberKey)}
        onReorderItem={(req: ReorderTaskItemRequest) => timeline.reorderTaskItem(req)}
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
      {@const unassignedDropOver = drag.isOver(null)}
      {@const unassignedHasFocusedChild =
        focusedSurfaceKey !== null && unassigned.some((tab) => tabWorkspaceKey(tab.uid) === focusedSurfaceKey)}
      <div
        role="region"
        aria-label={copyPlain("browser.timeline.unassigned")}
        data-drop-workspace={UNASSIGNED_DROP_ID}
        data-drop-label={copyPlain("browser.timeline.unassigned")}
        class={cn(
          "mt-1 border-t border-sidebar-border/60 pt-1 transition-colors",
          unassignedDropOver && "rounded-control border-transparent bg-sidebar-accent/60 ring-2 ring-ring/40",
        )}
      >
        <div
          class={cn(
            "group flex items-center gap-1 rounded-control px-1.5 py-0.5 leading-4 transition-colors",
            unassignedActive && (!unassignedOpen || !unassignedHasFocusedChild) && "surface-row-selected",
          )}
        >
          <button
            type="button"
            tabindex={-1}
            class={cn(
              "flex min-w-0 flex-1 items-center gap-1 text-left text-xs transition-colors outline-none",
              unassignedActive ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
            onclick={onPauseTask}
          >
            <span class="flex w-3 shrink-0 items-center justify-center">
              <Icon name="inbox" class="size-3 shrink-0" />
            </span>
            <span class="min-w-0 flex-1 truncate"><Copy id="browser.timeline.unassigned" /></span>
            <span class="shrink-0 text-3xs font-normal text-muted-foreground/70 tabular-nums group-hover:hidden">
              {unassigned.length}
            </span>
          </button>
          <Button
            variant="ghost"
            size="icon-xs"
            tabindex={-1}
            aria-label={copyPlain(unassignedOpen ? "browser.timeline.collapse" : "browser.timeline.expand")}
            class="hidden size-4 text-muted-foreground hover:text-foreground group-hover:inline-flex"
            onclick={() => (unassignedOpen = !unassignedOpen)}
          >
            <Icon name={unassignedOpen ? "chevron-down" : "chevron-right"} class="size-2.5" />
          </Button>
        </div>
        {#if unassignedOpen && unassigned.length > 0}
          <div class="relative flex flex-col">
            <span
              aria-hidden="true"
              class="surface-indent-rail pointer-events-none absolute top-0.5 bottom-0.5 z-10 w-px"
              style:left="11.5px"
            ></span>
            {#each unassigned as tab (tab.uid)}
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

{#if drag.dragging && drag.active}
  <div
    class="pointer-events-none fixed z-50 flex max-w-56 items-center gap-1.5 rounded-control border border-ring bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
    style={`left: ${drag.x + 12}px; top: ${drag.y + 12}px;`}
  >
    <span class="min-w-0 flex-1 truncate font-medium">{drag.active.label}</span>
    {#if drag.overLabel}
      <span
        class="inline-flex shrink-0 items-center gap-0.5 rounded-sm bg-secondary px-1 py-0.5 text-2xs text-secondary-foreground"
      >
        <Icon name={drag.copyMode ? "plus" : "arrow-right"} class="size-2.5 shrink-0" />
        <span>{drag.overLabel}</span>
      </span>
    {/if}
  </div>
{/if}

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
