// Cohesive surface-link mutations and task ownership lookups (tabs, outliner, agents, canvas, terminals).
import { listLeaves, removeSurfaceFromLayout } from "./layout";
import { fallbackLayoutForTask } from "./splits";
import {
  agentLinkKey,
  terminalLinkKey,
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

interface SurfaceCollection<T> {
  readonly prefix: string;
  readonly keyOf: (item: T) => string;
  readonly read: (task: TimelineTask) => readonly T[];
  readonly write: (task: TimelineTask, items: readonly T[]) => TimelineTask;
}

const TABS: SurfaceCollection<string> = {
  prefix: "tab",
  keyOf: (uid) => uid,
  read: (t) => t.tabUids,
  write: (t, tabUids) => ({ ...t, tabUids }),
};

const OUTLINERS: SurfaceCollection<TaskOutlinerLink> = {
  prefix: "outliner",
  keyOf: (o) => o.threadId,
  read: (t) => t.outlinerThreads,
  write: (t, outlinerThreads) => ({ ...t, outlinerThreads }),
};

const AGENTS: SurfaceCollection<TaskAgentLink> = {
  prefix: "agent",
  keyOf: (a) => agentLinkKey(a.environmentId, a.threadId),
  read: (t) => t.agentThreads,
  write: (t, agentThreads) => ({ ...t, agentThreads }),
};

const CANVASES: SurfaceCollection<TaskCanvasLink> = {
  prefix: "canvas",
  keyOf: (c) => c.boardId,
  read: (t) => t.canvasBoards,
  write: (t, canvasBoards) => ({ ...t, canvasBoards }),
};

const TERMINALS: SurfaceCollection<TaskTerminalLink> = {
  prefix: "terminal",
  keyOf: (x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId),
  read: (t) => t.terminals ?? [],
  write: (t, terminals) => ({ ...t, terminals }),
};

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

function linkIn<T>(col: SurfaceCollection<T>, state: TimelineState, taskId: string, item: T): TimelineState {
  const target = col.keyOf(item);
  return updateTaskInState(state, taskId, (t) => {
    const list = col.read(t);
    return list.some((x) => col.keyOf(x) === target) ? t : col.write(t, [...list, item]);
  });
}

function unlinkIn<T>(col: SurfaceCollection<T>, state: TimelineState, taskId: string, target: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const list = col.read(t);
    if (!list.some((x) => col.keyOf(x) === target)) return t;
    return pruneLayoutField(
      col.write(
        t,
        list.filter((x) => col.keyOf(x) !== target),
      ),
      `${col.prefix}:${target}`,
    );
  });
}

function toggleIn<T>(col: SurfaceCollection<T>, state: TimelineState, taskId: string, item: T): TimelineState {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;
  const target = col.keyOf(item);
  return col.read(task).some((x) => col.keyOf(x) === target)
    ? unlinkIn(col, state, taskId, target)
    : linkIn(col, state, taskId, item);
}

function tasksWithIn<T>(col: SurfaceCollection<T>, state: TimelineState, target: string): readonly TimelineTask[] {
  return state.tasks.filter((t) => col.read(t).some((x) => col.keyOf(x) === target));
}

export const linkTab = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  linkIn(TABS, state, taskId, uid);
export const unlinkTab = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  unlinkIn(TABS, state, taskId, uid);
export const toggleTabTask = (state: TimelineState, taskId: string, uid: string): TimelineState =>
  toggleIn(TABS, state, taskId, uid);

export const linkOutlinerThread = (state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState =>
  linkIn(OUTLINERS, state, taskId, link);
export const toggleOutlinerThread = (state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState =>
  toggleIn(OUTLINERS, state, taskId, link);

export const linkAgentThread = (state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState =>
  linkIn(AGENTS, state, taskId, link);
export const toggleAgentThread = (state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState =>
  toggleIn(AGENTS, state, taskId, link);

export const linkCanvasBoard = (state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState =>
  linkIn(CANVASES, state, taskId, link);

export const linkTerminal = (state: TimelineState, taskId: string, link: TaskTerminalLink): TimelineState =>
  linkIn(TERMINALS, state, taskId, link);

function applyLinkRef(op: "link" | "toggle", state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  const fn = op === "link" ? linkIn : toggleIn;
  if (item.kind === "browser") return fn(TABS, state, taskId, item.tabUid);
  if (item.kind === "agent") {
    return fn(AGENTS, state, taskId, { environmentId: item.environmentId, threadId: item.threadId, title: item.title });
  }
  if (item.kind === "canvas") return fn(CANVASES, state, taskId, { boardId: item.boardId, title: item.title });
  if (item.kind === "terminal") {
    return fn(TERMINALS, state, taskId, {
      environmentId: item.environmentId,
      threadId: item.threadId,
      terminalId: item.terminalId,
      ...(item.cwd ? { cwd: item.cwd } : {}),
      title: item.title,
    });
  }
  return fn(OUTLINERS, state, taskId, { threadId: item.threadId, title: item.title });
}

export const linkSurfaceRef = (state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState =>
  applyLinkRef("link", state, taskId, item);

export const toggleSurfaceRef = (state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState =>
  applyLinkRef("toggle", state, taskId, item);

export function unlinkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  if (item.kind === "browser") return unlinkIn(TABS, state, taskId, item.tabUid);
  if (item.kind === "agent") return unlinkIn(AGENTS, state, taskId, agentLinkKey(item.environmentId, item.threadId));
  if (item.kind === "canvas") return unlinkIn(CANVASES, state, taskId, item.boardId);
  if (item.kind === "terminal") {
    return unlinkIn(TERMINALS, state, taskId, terminalLinkKey(item.environmentId, item.threadId, item.terminalId));
  }
  return unlinkIn(OUTLINERS, state, taskId, item.threadId);
}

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

export function tasksForSurface(state: TimelineState, surface: PaneSurface): readonly TimelineTask[] {
  if (surface.kind === "browser") return tasksWithIn(TABS, state, surface.tabUid);
  if (surface.kind === "outliner") return tasksWithIn(OUTLINERS, state, surface.threadId);
  if (surface.kind === "agent")
    return tasksWithIn(AGENTS, state, agentLinkKey(surface.environmentId, surface.threadId));
  if (surface.kind === "canvas") return tasksWithIn(CANVASES, state, surface.boardId);
  if (surface.kind === "terminal") {
    return tasksWithIn(TERMINALS, state, terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId));
  }
  return [];
}

export const tasksForTab = (state: TimelineState, uid: string): readonly TimelineTask[] =>
  tasksWithIn(TABS, state, uid);
export const tasksForOutliner = (state: TimelineState, threadId: string): readonly TimelineTask[] =>
  tasksWithIn(OUTLINERS, state, threadId);
export const tasksForAgent = (state: TimelineState, environmentId: string, threadId: string): readonly TimelineTask[] =>
  tasksWithIn(AGENTS, state, agentLinkKey(environmentId, threadId));
export const tasksForCanvas = (state: TimelineState, boardId: string): readonly TimelineTask[] =>
  tasksWithIn(CANVASES, state, boardId);

/** Whether `task` currently links `ref` (any task-linkable surface). */
export function isTaskLinkedToRef(task: TimelineTask, ref: TaskLinkRef): boolean {
  if (ref.kind === "browser") return task.tabUids.includes(ref.tabUid);
  if (ref.kind === "agent") {
    const key = agentLinkKey(ref.environmentId, ref.threadId);
    return task.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key);
  }
  if (ref.kind === "canvas") return task.canvasBoards.some((c) => c.boardId === ref.boardId);
  if (ref.kind === "terminal") {
    const key = terminalLinkKey(ref.environmentId, ref.threadId, ref.terminalId);
    return (task.terminals ?? []).some((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === key);
  }
  return task.outlinerThreads.some((o) => o.threadId === ref.threadId);
}
