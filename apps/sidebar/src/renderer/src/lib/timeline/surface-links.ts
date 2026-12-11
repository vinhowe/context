// Cohesive surface-link mutations and task ownership lookups (tabs, outliner, agents, canvas, terminals).
import { listLeaves, removeSurfaceFromLayout } from "./layout";
import { fallbackLayoutForTask } from "./splits";
import {
  agentLinkKey,
  terminalLinkKey,
  type MoveSurfaceRequest,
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

export function linkTab(state: TimelineState, taskId: string, uid: string): TimelineState {
  return updateTaskInState(state, taskId, (t) =>
    t.tabUids.includes(uid) ? t : { ...t, tabUids: [...t.tabUids, uid] },
  );
}

export function unlinkTab(state: TimelineState, taskId: string, uid: string): TimelineState {
  return updateTaskInState(state, taskId, (t) =>
    t.tabUids.includes(uid) ? pruneLayoutField({ ...t, tabUids: t.tabUids.filter((u) => u !== uid) }, `tab:${uid}`) : t,
  );
}

export function toggleTabTask(state: TimelineState, taskId: string, uid: string): TimelineState {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;
  return task.tabUids.includes(uid) ? unlinkTab(state, taskId, uid) : linkTab(state, taskId, uid);
}

export function toggleOutlinerThread(state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const exists = t.outlinerThreads.some((o) => o.threadId === link.threadId);
    const outlinerThreads = exists
      ? t.outlinerThreads.filter((o) => o.threadId !== link.threadId)
      : [...t.outlinerThreads, link];
    const updated = { ...t, outlinerThreads };
    return exists ? pruneLayoutField(updated, `outliner:${link.threadId}`) : updated;
  });
}

export function toggleAgentThread(state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState {
  const targetKey = agentLinkKey(link.environmentId, link.threadId);
  return updateTaskInState(state, taskId, (t) => {
    const exists = t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === targetKey);
    const agentThreads = exists
      ? t.agentThreads.filter((a) => agentLinkKey(a.environmentId, a.threadId) !== targetKey)
      : [...t.agentThreads, link];
    const updated = { ...t, agentThreads };
    return exists ? pruneLayoutField(updated, `agent:${targetKey}`) : updated;
  });
}

export function linkAgentThread(state: TimelineState, taskId: string, link: TaskAgentLink): TimelineState {
  const targetKey = agentLinkKey(link.environmentId, link.threadId);
  return updateTaskInState(state, taskId, (t) => {
    if (t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === targetKey)) return t;
    return { ...t, agentThreads: [...t.agentThreads, link] };
  });
}

export function linkOutlinerThread(state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    if (t.outlinerThreads.some((o) => o.threadId === link.threadId)) return t;
    return { ...t, outlinerThreads: [...t.outlinerThreads, link] };
  });
}

export function toggleCanvasBoard(state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const exists = t.canvasBoards.some((c) => c.boardId === link.boardId);
    const canvasBoards = exists ? t.canvasBoards.filter((c) => c.boardId !== link.boardId) : [...t.canvasBoards, link];
    const updated = { ...t, canvasBoards };
    return exists ? pruneLayoutField(updated, `canvas:${link.boardId}`) : updated;
  });
}

export function linkCanvasBoard(state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    if (t.canvasBoards.some((c) => c.boardId === link.boardId)) return t;
    return { ...t, canvasBoards: [...t.canvasBoards, link] };
  });
}

export function toggleTerminal(state: TimelineState, taskId: string, link: TaskTerminalLink): TimelineState {
  const targetKey = terminalLinkKey(link.environmentId, link.threadId, link.terminalId);
  return updateTaskInState(state, taskId, (t) => {
    const list = t.terminals ?? [];
    const exists = list.some((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) === targetKey);
    const terminals = exists
      ? list.filter((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) !== targetKey)
      : [...list, link];
    const updated = { ...t, terminals };
    return exists ? pruneLayoutField(updated, `terminal:${targetKey}`) : updated;
  });
}

export function linkTerminal(state: TimelineState, taskId: string, link: TaskTerminalLink): TimelineState {
  const targetKey = terminalLinkKey(link.environmentId, link.threadId, link.terminalId);
  return updateTaskInState(state, taskId, (t) => {
    const list = t.terminals ?? [];
    if (list.some((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) === targetKey)) return t;
    return { ...t, terminals: [...list, link] };
  });
}

export function linkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  if (item.kind === "browser") return linkTab(state, taskId, item.tabUid);
  if (item.kind === "agent") {
    return linkAgentThread(state, taskId, {
      environmentId: item.environmentId,
      threadId: item.threadId,
      title: item.title,
    });
  }
  if (item.kind === "canvas") return linkCanvasBoard(state, taskId, { boardId: item.boardId, title: item.title });
  if (item.kind === "terminal") {
    return linkTerminal(state, taskId, {
      environmentId: item.environmentId,
      threadId: item.threadId,
      terminalId: item.terminalId,
      ...(item.cwd ? { cwd: item.cwd } : {}),
      title: item.title,
    });
  }
  return linkOutlinerThread(state, taskId, { threadId: item.threadId, title: item.title });
}

function unlinkTerminalRef(state: TimelineState, taskId: string, key: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const list = t.terminals ?? [];
    if (!list.some((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) === key)) return t;
    return pruneLayoutField(
      { ...t, terminals: list.filter((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) !== key) },
      `terminal:${key}`,
    );
  });
}

export function unlinkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  if (item.kind === "browser") return unlinkTab(state, taskId, item.tabUid);
  if (item.kind === "agent") {
    const key = agentLinkKey(item.environmentId, item.threadId);
    return updateTaskInState(state, taskId, (t) => {
      if (!t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key)) return t;
      return pruneLayoutField(
        { ...t, agentThreads: t.agentThreads.filter((a) => agentLinkKey(a.environmentId, a.threadId) !== key) },
        `agent:${key}`,
      );
    });
  }
  if (item.kind === "canvas") {
    return updateTaskInState(state, taskId, (t) => {
      if (!t.canvasBoards.some((c) => c.boardId === item.boardId)) return t;
      return pruneLayoutField(
        { ...t, canvasBoards: t.canvasBoards.filter((c) => c.boardId !== item.boardId) },
        `canvas:${item.boardId}`,
      );
    });
  }
  if (item.kind === "terminal") {
    return unlinkTerminalRef(state, taskId, terminalLinkKey(item.environmentId, item.threadId, item.terminalId));
  }
  return updateTaskInState(state, taskId, (t) => {
    if (!t.outlinerThreads.some((o) => o.threadId === item.threadId)) return t;
    return pruneLayoutField(
      { ...t, outlinerThreads: t.outlinerThreads.filter((o) => o.threadId !== item.threadId) },
      `outliner:${item.threadId}`,
    );
  });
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

export function tasksForTab(state: TimelineState, uid: string): readonly TimelineTask[] {
  return state.tasks.filter((t) => t.tabUids.includes(uid));
}

export function tasksForOutliner(state: TimelineState, threadId: string): readonly TimelineTask[] {
  return state.tasks.filter((t) => t.outlinerThreads.some((o) => o.threadId === threadId));
}

export function tasksForAgent(state: TimelineState, environmentId: string, threadId: string): readonly TimelineTask[] {
  const key = agentLinkKey(environmentId, threadId);
  return state.tasks.filter((t) => t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key));
}

export function tasksForCanvas(state: TimelineState, boardId: string): readonly TimelineTask[] {
  return state.tasks.filter((t) => t.canvasBoards.some((c) => c.boardId === boardId));
}

export function tasksForTerminal(
  state: TimelineState,
  environmentId: string,
  threadId: string,
  terminalId: string,
): readonly TimelineTask[] {
  const key = terminalLinkKey(environmentId, threadId, terminalId);
  return state.tasks.filter((t) =>
    (t.terminals ?? []).some((x) => terminalLinkKey(x.environmentId, x.threadId, x.terminalId) === key),
  );
}
