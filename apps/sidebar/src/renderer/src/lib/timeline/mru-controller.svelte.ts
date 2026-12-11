import type { CyclePhase } from "$shared/ipc";
import type { TimelineTask } from "./types";
import type { WorkspaceItem } from "./workspace";

function stepWrap(index: number, delta: number, length: number): number {
  return length <= 0 ? 0 : (index + delta + length) % length;
}

function listMoveDelta(event: KeyboardEvent): -1 | 0 | 1 {
  const key = event.key.toLowerCase();
  if (event.key === "ArrowDown" || key === "j" || (event.ctrlKey && key === "n")) return 1;
  if (event.key === "ArrowUp" || key === "k" || (event.ctrlKey && key === "p")) return -1;
  return 0;
}

/**
 * Reactive controller for both hold-tap-release vertical MRU switchers inside Context:
 * - `Ctrl+Tab` (driven by window keydown/keyup & browser `mru-next`/`mru-prev`): across Tasks
 * - `Option+Tab` (driven by main-process hardware modifier polling via `win:cycle`): within Active Workspace
 */
export class TimelineMruController {
  // Ctrl+Tab (across tasks)
  taskOpen = $state(false);
  taskList = $state<readonly TimelineTask[]>([]);
  taskIndex = $state(0);

  // Option+Tab (within active task or unassigned workspace)
  workspaceOpen = $state(false);
  workspaceTask = $state<TimelineTask | null>(null);
  workspaceItems = $state<readonly WorkspaceItem[]>([]);
  workspaceIndex = $state(0);

  // ---- Ctrl+Tab: across tasks -----------------------------------------------------------------

  stepTasks(delta: -1 | 1, tasksMru: readonly TimelineTask[]): boolean {
    this.closeWorkspace();
    if (!this.taskOpen) {
      this.taskOpen = true;
      this.taskList = tasksMru;
      this.taskIndex = tasksMru.length > 1 ? stepWrap(0, delta, tasksMru.length) : 0;
      return true;
    }
    this.taskIndex = this.taskList.length > 0 ? stepWrap(this.taskIndex, delta, this.taskList.length) : 0;
    return true;
  }

  hoverTask(index: number): void {
    if (index >= 0 && index < this.taskList.length) this.taskIndex = index;
  }

  commitTask(onCommit: (t: TimelineTask) => void, explicit?: TimelineTask): void {
    const chosen = explicit ?? this.taskList[this.taskIndex];
    this.closeTasks();
    if (chosen) onCommit(chosen);
  }

  closeTasks(): void {
    this.taskOpen = false;
    this.taskList = [];
    this.taskIndex = 0;
  }

  // ---- Option+Tab: within active workspace ----------------------------------------------------

  handleOptionWorkspaceCycle(
    phase: CyclePhase,
    task: TimelineTask | null,
    items: readonly WorkspaceItem[],
    onCommitItem: (item: WorkspaceItem, split?: boolean) => void,
  ): void {
    if (phase.phase === "start") {
      this.closeTasks();
      this.workspaceOpen = true;
      this.workspaceTask = task;
      this.workspaceItems = items;
      this.workspaceIndex = items.length > 1 ? stepWrap(0, phase.delta, items.length) : 0;
      return;
    }
    if (phase.phase === "step") {
      if (!this.workspaceOpen) return;
      this.workspaceIndex =
        this.workspaceItems.length > 0 ? stepWrap(this.workspaceIndex, phase.delta, this.workspaceItems.length) : 0;
      return;
    }
    if (phase.phase === "commit") {
      this.commitWorkspace(onCommitItem);
      return;
    }
    this.closeWorkspace();
  }

  hoverWorkspace(index: number): void {
    if (index >= 0 && index < this.workspaceItems.length) this.workspaceIndex = index;
  }

  commitWorkspace(
    onCommit: (item: WorkspaceItem, split?: boolean) => void,
    explicit?: WorkspaceItem,
    split = false,
  ): void {
    const chosen = explicit ?? this.workspaceItems[this.workspaceIndex];
    this.closeWorkspace();
    if (chosen) onCommit(chosen, split);
  }

  closeWorkspace(): void {
    this.workspaceOpen = false;
    this.workspaceTask = null;
    this.workspaceItems = [];
    this.workspaceIndex = 0;
  }

  handleKeyDown(
    event: KeyboardEvent,
    onCommitTask: (task: TimelineTask) => void,
    onCommitItem: (item: WorkspaceItem, split?: boolean) => void,
  ): boolean {
    if (!this.taskOpen && !this.workspaceOpen) return false;
    if (event.key === "Escape" || (event.ctrlKey && event.key.toLowerCase() === "c")) {
      this.closeTasks();
      this.closeWorkspace();
      return true;
    }
    if (event.key === "Enter") {
      if (this.taskOpen) this.commitTask(onCommitTask);
      else this.commitWorkspace(onCommitItem, undefined, event.shiftKey);
      return true;
    }
    const delta = listMoveDelta(event);
    if (delta === 0) return false;
    if (this.taskOpen) this.taskIndex = stepWrap(this.taskIndex, delta, this.taskList.length);
    else this.workspaceIndex = stepWrap(this.workspaceIndex, delta, this.workspaceItems.length);
    return true;
  }

  handleKeyUp(event: KeyboardEvent, onCommitTask: (task: TimelineTask) => void): boolean {
    if (!this.taskOpen || event.key !== "Control") return false;
    this.commitTask(onCommitTask);
    return true;
  }
}
