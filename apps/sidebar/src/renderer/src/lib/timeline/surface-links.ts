// Cohesive surface-link mutations and task ownership lookups over the unified `TimelineTask.items` list.
import { listLeaves, removeSurfaceFromLayout } from "./layout";
import { fallbackLayoutForTask } from "./splits";
import {
  agentLinkKey,
  concreteSurfaceKey,
  taskHasKey,
  taskLinkKey,
  type MoveSurfaceRequest,
  type PaneSurface,
  type TaskAgentLink,
  type TaskCanvasLink,
  type TaskLinkRef,
  type TaskOutlinerLink,
  type TaskTerminalLink,
  type TimelineState,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";

export function updateTaskInState(
  state: TimelineState,
  taskId: string,
  fn: (task: TimelineTask) => TimelineTask,
): TimelineState {
  const index = state.tasks.findIndex((t) => t.id === taskId);
  if (index < 0) return state;
  const current = state.tasks[index];
  if (!current) return state;
  const next = fn(current);
  if (next === current) return state;
  return { ...state, tasks: state.tasks.with(index, next) };
}

function pruneSplitGroupsByKey(
  groups: readonly WorkspaceLayout[] | undefined,
  surfaceKey: string,
): readonly WorkspaceLayout[] | undefined {
  if (!groups || groups.length === 0) return groups;
  const pruned = groups
    .map((g) => removeSurfaceFromLayout(g, surfaceKey))
    .filter((g): g is WorkspaceLayout => g !== undefined && listLeaves(g.root).length > 1);
  if (pruned.length === groups.length && pruned.every((g, i) => g === groups[i])) return groups;
  return pruned.length > 0 ? pruned : undefined;
}

export function pruneLayoutField(task: TimelineTask, surfaceKey: string): TimelineTask {
  const splitGroups = pruneSplitGroupsByKey(task.splitGroups, surfaceKey);
  const { layout: _l, splitGroups: _g, ...rest } = task;
  const base: TimelineTask = { ...rest, ...(splitGroups ? { splitGroups } : {}) };
  // If closing/unlinking removes the sole visible pane, immediately fall back to the task's MRU item/split
  // (or picker only if the task has no remaining live items) instead of stranding on a bare picker.
  const layout = removeSurfaceFromLayout(task.layout, surfaceKey, () => fallbackLayoutForTask(base, surfaceKey));
  if (layout === task.layout && splitGroups === task.splitGroups) return task;
  return { ...base, ...(layout ? { layout } : {}) };
}

export function linkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  const targetKey = taskLinkKey(item);
  return updateTaskInState(state, taskId, (task) =>
    taskHasKey(task, targetKey) ? task : { ...task, items: [...task.items, item] },
  );
}

function unlinkSurfaceKey(state: TimelineState, taskId: string, surfaceKey: string): TimelineState {
  return updateTaskInState(state, taskId, (task) => {
    if (!taskHasKey(task, surfaceKey)) return task;
    return pruneLayoutField(
      { ...task, items: task.items.filter((item) => taskLinkKey(item) !== surfaceKey) },
      surfaceKey,
    );
  });
}

export function unlinkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  return unlinkSurfaceKey(state, taskId, taskLinkKey(item));
}

export function toggleSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;
  const targetKey = taskLinkKey(item);
  return taskHasKey(task, targetKey) ? unlinkSurfaceKey(state, taskId, targetKey) : linkSurfaceRef(state, taskId, item);
}

function tasksWithKey(state: TimelineState, key: string): readonly TimelineTask[] {
  return state.tasks.filter((task) => taskHasKey(task, key));
}

export const linkTab = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  linkSurfaceRef(state, taskId, { kind: "browser", tabUid: uid });
export const unlinkTab = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  unlinkSurfaceKey(state, taskId, `tab:${uid}`);
export const toggleTabTask = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  toggleSurfaceRef(state, taskId, { kind: "browser", tabUid: uid });

export const linkOutlinerThread = (state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState =>
  linkSurfaceRef(state, taskId, { kind: "outliner", ...link });
export const toggleOutlinerThread = (state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState =>
  toggleSurfaceRef(state, taskId, { kind: "outliner", ...link });

export const linkAgentThread = (state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState =>
  linkSurfaceRef(state, taskId, { kind: "agent", ...link });
export const toggleAgentThread = (state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState =>
  toggleSurfaceRef(state, taskId, { kind: "agent", ...link });

export const linkCanvasBoard = (state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState =>
  linkSurfaceRef(state, taskId, { kind: "canvas", ...link });

export const linkTerminal = (state: TimelineState, taskId: string, link: TaskTerminalLink): TimelineState =>
  linkSurfaceRef(state, taskId, { kind: "terminal", ...link });

/** Move (or Option-copy) any task surface between tasks or Unassigned, pruning layout from the source workspace on move. */
export function moveSurfaceBetweenTasks(state: TimelineState, req: MoveSurfaceRequest): TimelineState {
  if (req.fromTaskId === req.toTaskId) return state;
  const next = req.toTaskId ? linkSurfaceRef(state, req.toTaskId, req.item) : state;
  if (req.copy) return next;
  if (req.fromTaskId) return unlinkSurfaceRef(next, req.fromTaskId, req.item);
  if (req.item.kind === "browser" && next.unassignedLayout) {
    const updated = removeSurfaceFromLayout(next.unassignedLayout, `tab:${req.item.tabUid}`);
    if (updated === next.unassignedLayout) return next;
    if (!updated) {
      const rest = { ...next };
      delete rest.unassignedLayout;
      return rest;
    }
    return { ...next, unassignedLayout: updated };
  }
  return next;
}

/** Batch move/copy N surfaces across tasks in one pure state transition (single undo frame). */
export function moveSurfacesBatch(state: TimelineState, reqs: readonly MoveSurfaceRequest[]): TimelineState {
  let next = state;
  for (const req of reqs) {
    next = moveSurfaceBetweenTasks(next, req);
  }
  return next;
}

/** Batch toggle/link a set of items on `taskId`: if all are linked, unlinks all; otherwise links any missing ones. */
export function toggleSurfacesInTaskBatch(
  state: TimelineState,
  taskId: string,
  items: readonly TaskLinkRef[],
): TimelineState {
  if (items.length === 0) return state;
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;
  const allLinked = items.every((item) => taskHasKey(task, taskLinkKey(item)));
  let next = state;
  for (const item of items) {
    next = allLinked ? unlinkSurfaceRef(next, taskId, item) : linkSurfaceRef(next, taskId, item);
  }
  return next;
}

export function tasksForSurface(state: TimelineState, surface: PaneSurface): readonly TimelineTask[] {
  if (surface.kind === "picker") return [];
  return tasksWithKey(state, concreteSurfaceKey(surface));
}

export const tasksForTab = (state: TimelineState, uid: string): readonly TimelineTask[] =>
  tasksWithKey(state, `tab:${uid}`);
export const tasksForOutliner = (state: TimelineState, threadId: string): readonly TimelineTask[] =>
  tasksWithKey(state, `outliner:${threadId}`);
export const tasksForAgent = (state: TimelineState, environmentId: string, threadId: string): readonly TimelineTask[] =>
  tasksWithKey(state, `agent:${agentLinkKey(environmentId, threadId)}`);
export const tasksForCanvas = (state: TimelineState, boardId: string): readonly TimelineTask[] =>
  tasksWithKey(state, `canvas:${boardId}`);

/** Whether `task` currently links `ref` (any task-linkable surface). */
export function isTaskLinkedToRef(task: TimelineTask, ref: TaskLinkRef): boolean {
  return taskHasKey(task, taskLinkKey(ref));
}
