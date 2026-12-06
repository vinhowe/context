<script lang="ts">
  import { onMount } from "svelte";
  import type { AgentThreadSummary } from "@context/agents";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import { TimelineMruController } from "./mru-controller.svelte";
  import type { TimelineStore } from "./store.svelte";
  import TaskMruSwitcher from "./TaskMruSwitcher.svelte";
  import WorkspaceMruSwitcher from "./WorkspaceMruSwitcher.svelte";
  import { agentLinkKey, type OutlinerThreadOption, type TimelineTask } from "./types";
  import { orderWorkspaceItems, type WorkspaceItem } from "./workspace";

  const {
    timeline,
    liveTabs,
    agentThreads,
    outlinerThreads,
    currentWorkspaceKey,
    onSwitchTask,
    onSelectWorkspaceItem,
  }: {
    timeline: TimelineStore;
    liveTabs: readonly BrowserTabSummary[];
    agentThreads: readonly AgentThreadSummary[];
    outlinerThreads: readonly OutlinerThreadOption[];
    currentWorkspaceKey: string | null;
    onSwitchTask: (taskId: string) => void;
    onSelectWorkspaceItem: (item: WorkspaceItem) => void;
  } = $props();

  const mru = new TimelineMruController();

  const liveTabsByUid = $derived(new Map(liveTabs.map((t) => [t.uid, t])));
  const agentsByKey = $derived(new Map(agentThreads.map((a) => [agentLinkKey(a.environmentId, a.threadId), a])));
  const outlinerById = $derived(new Map(outlinerThreads.map((o) => [o.id, o])));

  function activeWorkspaceItems(): readonly WorkspaceItem[] {
    const active = timeline.activeTask;
    if (!active || timeline.sidebarMode !== "timeline") return [];
    return orderWorkspaceItems(active, { liveTabsByUid, agentsByKey, outlinerById }, currentWorkspaceKey);
  }

  function handleCommitTask(task: TimelineTask): void {
    onSwitchTask(task.id);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if (event.ctrlKey && !event.metaKey && !event.altKey && event.key === "Tab") {
      const items = activeWorkspaceItems();
      if (mru.stepWorkspace(event.shiftKey ? -1 : 1, timeline.activeTask, items)) {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if (mru.handleWorkspaceKeyDown(event, onSelectWorkspaceItem)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (mru.handleWorkspaceKeyUp(event, onSelectWorkspaceItem)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function onBlur(): void {
    if (mru.workspaceOpen) mru.closeWorkspace();
  }

  onMount(() => {
    window.sidebar.onCycle((phase) => {
      mru.handleOptionCycle(phase, timeline.tasksMru, handleCommitTask);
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
  <TaskMruSwitcher
    tasks={mru.taskList}
    selectedIndex={mru.taskIndex}
    activeTaskId={timeline.state.activeTaskId}
    {liveTabsByUid}
    onHover={(idx: number) => mru.hoverTask(idx)}
    onCommit={(task: TimelineTask) => mru.commitTask(task, handleCommitTask)}
    onCancel={() => mru.closeTasks()}
  />
{:else if mru.workspaceOpen && mru.workspaceTask}
  <WorkspaceMruSwitcher
    task={mru.workspaceTask}
    items={mru.workspaceItems}
    selectedIndex={mru.workspaceIndex}
    currentKey={currentWorkspaceKey}
    onHover={(idx: number) => mru.hoverWorkspace(idx)}
    onCommit={(item: WorkspaceItem) => mru.commitWorkspace(onSelectWorkspaceItem, item)}
    onCancel={() => mru.closeWorkspace()}
  />
{/if}
