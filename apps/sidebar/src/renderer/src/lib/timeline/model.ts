import { singlePaneLayout } from "./layout";
import { EMPTY_TIMELINE, parseTimelineState } from "./parse";
import {
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  pruneLayoutField,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForTab,
  tasksForTerminal,
  toggleAgentThread,
  toggleCanvasBoard,
  toggleOutlinerThread,
  toggleTabTask,
  toggleTerminal,
  unlinkTab,
  updateTaskInState,
} from "./surface-links";
import { reorderTaskItem as reorderTaskItemInTask, unsplitTaskGroup as unsplitGroupInTask } from "./task-items";
import { bumpKey } from "./workspace";
import {
  nextTaskColor,
  type LiveTabRef,
  type ReorderTaskItemRequest,
  type TaskColorId,
  type TaskOutlinerLink,
  type TaskTabSnapshot,
  type TimelineState,
  type TimelineTask,
  type WorkspaceLayout,
  type WorkSession,
} from "./types";

export {
  EMPTY_TIMELINE,
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  parseTimelineState,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForTab,
  tasksForTerminal,
  toggleAgentThread,
  toggleCanvasBoard,
  toggleOutlinerThread,
  toggleTabTask,
  toggleTerminal,
  unlinkTab,
};

export const BOUNCE_COALESCE_MS = 60_000;
const MAX_CLOSED_TABS_PER_TASK = 20;

function makeId(prefix: string, now: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${now.toString(36)}_${rand}`;
}

function closeOpenSessions(sessions: readonly WorkSession[], now: number): WorkSession[] {
  return sessions.map((s) => (s.endAt === null ? { ...s, endAt: Math.max(s.startAt, now) } : s));
}

function canCoalesceBounce(sessions: readonly WorkSession[], taskId: string, now: number): boolean {
  const last = sessions.at(-1);
  const prev = sessions.at(-2);
  if (!last || !prev || last.endAt !== null) return false;
  return prev.taskId === taskId && now - last.startAt < BOUNCE_COALESCE_MS;
}

export function switchTask(state: TimelineState, taskId: string, now: number): TimelineState {
  if (!state.tasks.some((t) => t.id === taskId)) return state;
  const last = state.sessions.at(-1);
  if (state.activeTaskId === taskId && last?.endAt === null && last.taskId === taskId) return state;
  const taskMru = bumpKey(state.taskMru, taskId);
  if (canCoalesceBounce(state.sessions, taskId, now)) {
    const trimmed = state.sessions
      .slice(0, -1)
      .map((s, idx, arr) => (idx === arr.length - 1 ? { ...s, endAt: null } : s));
    return { ...state, sessions: trimmed, activeTaskId: taskId, taskMru };
  }
  const closed = closeOpenSessions(state.sessions, now);
  const nextSession: WorkSession = { id: makeId("ses", now), taskId, startAt: now, endAt: null };
  return { ...state, sessions: [...closed, nextSession], activeTaskId: taskId, taskMru };
}

export function pauseTask(state: TimelineState, now: number): TimelineState {
  if (state.activeTaskId === null && state.sessions.every((s) => s.endAt !== null)) return state;
  return { ...state, sessions: closeOpenSessions(state.sessions, now), activeTaskId: null };
}

export function createTask(
  state: TimelineState,
  name: string,
  now: number,
  color?: TaskColorId,
): { state: TimelineState; task: TimelineTask } | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  const task: TimelineTask = {
    id: makeId("tsk", now),
    name: trimmed,
    color: color ?? nextTaskColor(state.tasks.length),
    createdAt: now,
    tabUids: [],
    closedTabs: [],
    outlinerThreads: [],
    agentThreads: [],
    canvasBoards: [],
    layout: singlePaneLayout({ kind: "picker" }),
  };
  const withTask: TimelineState = { ...state, tasks: [...state.tasks, task] };
  return { state: switchTask(withTask, task.id, now), task };
}

export function renameTask(state: TimelineState, taskId: string, name: string): TimelineState {
  const trimmed = name.trim();
  if (!trimmed) return state;
  return updateTaskInState(state, taskId, (t) => (t.name === trimmed ? t : { ...t, name: trimmed }));
}

export function deleteTask(state: TimelineState, taskId: string, now: number): TimelineState {
  const tasks = state.tasks.filter((t) => t.id !== taskId);
  if (tasks.length === state.tasks.length) return state;
  const sessions = state.sessions.filter((s) => s.taskId !== taskId);
  const activeTaskId = state.activeTaskId === taskId ? null : state.activeTaskId;
  const taskMru = state.taskMru?.filter((id) => id !== taskId);
  return {
    ...state,
    tasks,
    sessions: activeTaskId ? sessions : closeOpenSessions(sessions, now),
    activeTaskId,
    ...(taskMru ? { taskMru } : {}),
  };
}

export function removeClosedTab(state: TimelineState, taskId: string, url: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => ({ ...t, closedTabs: t.closedTabs.filter((c) => c.url !== url) }));
}

function recordClosedSnapshot(task: TimelineTask, snapshot: TaskTabSnapshot): TimelineTask {
  const filtered = task.closedTabs.filter((c) => c.url !== snapshot.url);
  return {
    ...task,
    tabUids: task.tabUids.filter((u) => u !== snapshot.uid),
    closedTabs: [snapshot, ...filtered].slice(0, MAX_CLOSED_TABS_PER_TASK),
  };
}

function applyClosedTab(state: TimelineState, prevTab: LiveTabRef, now: number): TimelineState {
  const isBlank = !prevTab.url || prevTab.url === "about:blank";
  const snapshot: TaskTabSnapshot = {
    uid: prevTab.uid,
    url: prevTab.url,
    title: prevTab.title || prevTab.url,
    favicon: prevTab.favicon,
    closedAt: now,
  };
  return {
    ...state,
    tasks: state.tasks.map((task) => {
      if (!task.tabUids.includes(prevTab.uid)) return task;
      const nextTask = isBlank
        ? { ...task, tabUids: task.tabUids.filter((u) => u !== prevTab.uid) }
        : recordClosedSnapshot(task, snapshot);
      return pruneLayoutField(nextTask, `tab:${prevTab.uid}`);
    }),
  };
}

function captureNewTab(
  state: TimelineState,
  tab: LiveTabRef,
  pendingReopenByUrl?: ReadonlyMap<string, readonly string[]>,
): TimelineState {
  if (state.tasks.some((t) => t.tabUids.includes(tab.uid))) return state;
  const reopenTargets = pendingReopenByUrl?.get(tab.url);
  if (reopenTargets && reopenTargets.length > 0) {
    let next = state;
    for (const taskId of reopenTargets) {
      next = removeClosedTab(linkTab(next, taskId, tab.uid), taskId, tab.url);
    }
    return next;
  }
  return state.activeTaskId ? linkTab(state, state.activeTaskId, tab.uid) : state;
}

export interface ReconcileTabsOptions {
  readonly liveTabs: readonly LiveTabRef[];
  readonly previousByUid: ReadonlyMap<string, LiveTabRef>;
  readonly now: number;
  readonly pendingReopenByUrl?: ReadonlyMap<string, readonly string[]>;
}

/** Sync live browser tabs into tasks: auto-capture newly opened tabs and snapshot closed tabs. */
export function reconcileLiveTabs(state: TimelineState, opts: ReconcileTabsOptions): TimelineState {
  const currentUids = new Set(opts.liveTabs.map((t) => t.uid));
  let next = state;
  for (const [uid, prevTab] of opts.previousByUid) {
    if (!currentUids.has(uid)) next = applyClosedTab(next, prevTab, opts.now);
  }
  for (const tab of opts.liveTabs) {
    if (!opts.previousByUid.has(tab.uid)) next = captureNewTab(next, tab, opts.pendingReopenByUrl);
  }
  return next;
}

export function unsplitTaskGroupInState(state: TimelineState, taskId: string, memberKey: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => unsplitGroupInTask(t, memberKey));
}

export function reorderTaskItemInState(state: TimelineState, req: ReorderTaskItemRequest): TimelineState {
  return updateTaskInState(state, req.taskId, (t) =>
    reorderTaskItemInTask(t, req.dragKey, req.targetKey, req.position),
  );
}

export function setTaskLayout(
  state: TimelineState,
  taskId: string,
  layout: WorkspaceLayout | undefined,
  splitGroups?: readonly WorkspaceLayout[],
): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const nextGroups = splitGroups !== undefined ? (splitGroups.length > 0 ? splitGroups : undefined) : t.splitGroups;
    if (t.layout === layout && t.splitGroups === nextGroups) return t;
    const { layout: _l, splitGroups: _g, ...rest } = t;
    return {
      ...rest,
      ...(layout ? { layout } : {}),
      ...(nextGroups ? { splitGroups: nextGroups } : {}),
    };
  });
}

export function setUnassignedLayout(state: TimelineState, layout: WorkspaceLayout | undefined): TimelineState {
  if (state.unassignedLayout === layout) return state;
  if (!layout) {
    const rest = { ...state };
    delete rest.unassignedLayout;
    return rest;
  }
  return { ...state, unassignedLayout: layout };
}

export function recordTaskItemFocus(
  state: TimelineState,
  taskId: string,
  itemKey: string,
  outlinerThreadId?: string,
): TimelineState {
  return updateTaskInState(state, taskId, (t) => {
    const itemMru = bumpKey(t.itemMru, itemKey);
    const nextOutliner = outlinerThreadId ?? t.lastOutlinerThreadId;
    if (itemMru === t.itemMru && nextOutliner === t.lastOutlinerThreadId) return t;
    return { ...t, itemMru, ...(nextOutliner ? { lastOutlinerThreadId: nextOutliner } : {}) };
  });
}

export function findTaskByOutlinerThread(state: TimelineState, threadId: string): TimelineTask | null {
  return state.tasks.find((t) => t.outlinerThreads.some((o) => o.threadId === threadId)) ?? null;
}

/**
 * Promote an existing named Outliner node into a task (or reuse/resume the existing task linked to it
 * so named nodes like `Research` never duplicate).
 */
export function promoteOutlinerToTask(
  state: TimelineState,
  link: TaskOutlinerLink,
  now: number,
  activate = true,
): { state: TimelineState; task: TimelineTask } {
  const existing = findTaskByOutlinerThread(state, link.threadId);
  if (existing) {
    return { state: activate ? switchTask(state, existing.id, now) : state, task: existing };
  }
  const task: TimelineTask = {
    id: makeId("tsk", now),
    name: link.title.trim() || link.threadId,
    color: nextTaskColor(state.tasks.length),
    createdAt: now,
    tabUids: [],
    closedTabs: [],
    outlinerThreads: [link],
    agentThreads: [],
    canvasBoards: [],
    lastOutlinerThreadId: link.threadId,
    layout: singlePaneLayout({ kind: "outliner", threadId: link.threadId }),
  };
  const withTask: TimelineState = { ...state, tasks: [...state.tasks, task] };
  return { state: activate ? switchTask(withTask, task.id, now) : withTask, task };
}

export function unassignedTabs<T extends { readonly uid: string }>(
  state: TimelineState,
  liveTabs: readonly T[],
): readonly T[] {
  const assigned = new Set<string>();
  for (const task of state.tasks) {
    for (const uid of task.tabUids) assigned.add(uid);
  }
  return liveTabs.filter((tab) => !assigned.has(tab.uid));
}

export function formatDuration(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
