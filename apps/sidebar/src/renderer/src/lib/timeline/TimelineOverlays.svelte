<script lang="ts">
  import { onMount } from "svelte";
  import { mruStore } from "@context/agents";
  import type { BrowserTabSummary } from "$shared/browser-ipc";
  import type { CyclePhase } from "$shared/ipc";
  import type { TimelineMruController } from "./mru-controller.svelte";
  import type { TimelineStore } from "./store.svelte";
  import TaskMruSwitcher from "./TaskMruSwitcher.svelte";
  import WorkspaceMruSwitcher from "./WorkspaceMruSwitcher.svelte";
  import type { TimelineTask } from "./types";
  import type { WorkspaceItem } from "./workspace";

  const {
    timeline,
    mru,
    liveTabs,
    liveTitlesByKey,
    currentWorkspaceKey,
    onOptionCycle,
    onSwitchTask,
    onSelectWorkspaceItem,
  }: {
    timeline: TimelineStore;
    mru: TimelineMruController;
    liveTabs: readonly BrowserTabSummary[];
    liveTitlesByKey: ReadonlyMap<string, string>;
    currentWorkspaceKey: string | null;
    onOptionCycle: (phase: CyclePhase) => void;
    onSwitchTask: (taskId: string) => void;
    onSelectWorkspaceItem: (item: WorkspaceItem, split?: boolean) => void;
  } = $props();

  const liveTabsByUid = $derived(new Map(liveTabs.map((t) => [t.uid, t])));

  function handleCommitTask(task: TimelineTask): void {
    onSwitchTask(task.id);
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing || document.querySelector("[data-dev-shield]") !== null) return;
    if ((mru.workspaceOpen || mru.taskOpen) && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "t") {
      mru.closeWorkspace();
      mru.closeTasks();
      return;
    }
    if (mru.handleKeyDown(event, handleCommitTask, onSelectWorkspaceItem)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function onKeyUp(event: KeyboardEvent): void {
    if (mru.handleKeyUp(event, handleCommitTask)) {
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
      onOptionCycle(phase);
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
    {liveTitlesByKey}
    onHover={(idx: number) => mru.hoverTask(idx)}
    onCommit={(task: TimelineTask) => mru.commitTask(handleCommitTask, task)}
    onCancel={() => mru.closeTasks()}
  />
{:else if mru.workspaceOpen}
  <WorkspaceMruSwitcher
    task={mru.workspaceTask}
    items={mru.workspaceItems}
    selectedIndex={mru.workspaceIndex}
    currentKey={currentWorkspaceKey}
    onHover={(idx: number) => mru.hoverWorkspace(idx)}
    onCommit={(item: WorkspaceItem, split?: boolean) => mru.commitWorkspace(onSelectWorkspaceItem, item, split)}
    onCancel={() => mru.closeWorkspace()}
  />
{/if}
