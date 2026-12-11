import type { CyclePhase } from "$shared/ipc";
import type { TimelineTask } from "./types";
import type { WorkspaceItem } from "./workspace";

function stepWrap(index: number, delta: number, length: number): number {
  return length <= 0 ? 0 : (index + delta + length) % length;
}

function workspaceMoveDelta(event: KeyboardEvent): -1 | 0 | 1 {
  const key = event.key.toLowerCase();
  if (event.key === "ArrowDown" || key === "j" || (event.ctrlKey && key === "n")) return 1;
  if (event.key === "ArrowUp" || key === "k" || (event.ctrlKey && key === "p")) return -1;
  return 0;
}

/**
 * Reactive controller for both hold-tap-release vertical MRU switchers inside Context:
 * - `Option+Tab` (driven by main-process hardware modifier polling via `win:cycle`): across Tasks
 * - `Ctrl+Tab` (driven by window keydown/keyup & browser `mru-next`/`mru-prev`): within Active Task
 */
export class TimelineMruController {
  // Option+Tab (across tasks)
  taskList = $state<readonly TimelineTask[]>([]);
  taskIndex = $state(0);

  // Ctrl+Tab (within active task or unassigned workspace)
  workspaceOpen = $state(false);
  workspaceTask = $state<TimelineTask | null>(null);
  workspaceItems = $state<readonly WorkspaceItem[]>([]);
  workspaceIndex = $state(0);

  get taskOpen(): boolean {
    return this.taskList.length > 0;
  }

  // ---- Option+Tab: across tasks ---------------------------------------------------------------

  handleOptionCycle(
    phase: CyclePhase,
    tasksMru: readonly TimelineTask[],
    onCommitTask: (task: TimelineTask) => void,
  ): void {
    if (phase.phase === "start") {
      if (tasksMru.length === 0) return;
      this.closeWorkspace();
      this.taskList = tasksMru;
      const start = tasksMru.length > 1 ? stepWrap(0, phase.delta, tasksMru.length) : 0;
      this.taskIndex = start;
      return;
    }
    if (phase.phase === "step") {
      if (!this.taskOpen) return;
      this.taskIndex = stepWrap(this.taskIndex, phase.delta, this.taskList.length);
      return;
    }
    if (phase.phase === "commit") {
      const chosen = this.taskList[this.taskIndex];
      this.closeTasks();
      if (chosen) onCommitTask(chosen);
      return;
    }
    this.closeTasks();
  }

  hoverTask(index: number): void {
    if (index >= 0 && index < this.taskList.length) this.taskIndex = index;
  }

  commitTask(task: TimelineTask, onCommit: (t: TimelineTask) => void): void {
    this.closeTasks();
    onCommit(task);
  }

  closeTasks(): void {
    this.taskList = [];
    this.taskIndex = 0;
  }

  // ---- Ctrl+Tab: within active workspace ------------------------------------------------------

  stepWorkspace(delta: -1 | 1, task: TimelineTask | null, items: readonly WorkspaceItem[]): boolean {
    this.closeTasks();
    const taskId = task?.id ?? null;
    if (!this.workspaceOpen || (this.workspaceTask?.id ?? null) !== taskId) {
      this.workspaceOpen = true;
      this.workspaceTask = task;
      this.workspaceItems = items;
      this.workspaceIndex = items.length > 1 ? stepWrap(0, delta, items.length) : 0;
      return true;
    }
    this.workspaceIndex = items.length > 0 ? stepWrap(this.workspaceIndex, delta, this.workspaceItems.length) : 0;
    return true;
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

  handleWorkspaceKeyDown(event: KeyboardEvent, onCommit: (item: WorkspaceItem, split?: boolean) => void): boolean {
    if (!this.workspaceOpen) return false;
    if (event.key === "Escape" || (event.ctrlKey && event.key.toLowerCase() === "c")) {
      this.closeWorkspace();
      return true;
    }
    if (event.key === "Enter") {
      this.commitWorkspace(onCommit, undefined, event.shiftKey);
      return true;
    }
    const delta = workspaceMoveDelta(event);
    if (delta === 0) return false;
    this.workspaceIndex = stepWrap(this.workspaceIndex, delta, this.workspaceItems.length);
    return true;
  }

  handleWorkspaceKeyUp(event: KeyboardEvent, onCommit: (item: WorkspaceItem, split?: boolean) => void): boolean {
    if (!this.workspaceOpen || event.key !== "Control") return false;
    this.commitWorkspace(onCommit, undefined, false);
    return true;
  }
}
