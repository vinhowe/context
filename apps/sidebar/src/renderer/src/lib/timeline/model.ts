import { removeSurfaceFromLayout, singlePaneLayout } from "./layout";
import { EMPTY_TIMELINE, parseTimelineState } from "./parse";
import { bumpKey } from "./workspace";
import {
  agentLinkKey,
  nextTaskColor,
  type LiveTabRef,
  type MoveSurfaceRequest,
  type SessionFeedEntry,
  type TaskAgentLink,
  type TaskCanvasLink,
  type TaskColorId,
  type TaskLinkRef,
  type TaskOutlinerLink,
  type TaskTabSnapshot,
  type TimelineState,
  type TimelineTask,
  type WorkspaceLayout,
  type WorkSession,
} from "./types";

export { EMPTY_TIMELINE, parseTimelineState };

export const BOUNCE_COALESCE_MS = 60_000;
export const IDLE_GAP_THRESHOLD_MS = 15 * 60_000;
const MAX_CLOSED_TABS_PER_TASK = 20;

function makeId(prefix: string, now: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${now.toString(36)}_${rand}`;
}

function updateTask(state: TimelineState, taskId: string, fn: (task: TimelineTask) => TimelineTask): TimelineState {
  const index = state.tasks.findIndex((t) => t.id === taskId);
  if (index < 0) return state;
  const current = state.tasks[index];
  if (!current) return state;
  const next = fn(current);
  if (next === current) return state;
  const tasks = state.tasks.with(index, next);
  return { ...state, tasks };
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
  return updateTask(state, taskId, (t) => (t.name === trimmed ? t : { ...t, name: trimmed }));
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

/** Delete a single session instance; removes the parent task too if no sessions remain for it. */
export function deleteSession(state: TimelineState, sessionId: string, now: number): TimelineState {
  const target = state.sessions.find((s) => s.id === sessionId);
  if (!target) return state;
  const remaining = state.sessions.filter((s) => s.id !== sessionId);
  if (!remaining.some((s) => s.taskId === target.taskId)) {
    return deleteTask(state, target.taskId, now);
  }
  const wasActive = target.endAt === null && state.activeTaskId === target.taskId;
  return {
    ...state,
    sessions: wasActive ? closeOpenSessions(remaining, now) : remaining,
    activeTaskId: wasActive ? null : state.activeTaskId,
  };
}

function pruneLayoutField(task: TimelineTask, surfaceKey: string): TimelineTask {
  const layout = removeSurfaceFromLayout(task.layout, surfaceKey);
  return layout === task.layout ? task : { ...task, ...(layout ? { layout } : {}) };
}

export function linkTab(state: TimelineState, taskId: string, uid: string): TimelineState {
  return updateTask(state, taskId, (t) => (t.tabUids.includes(uid) ? t : { ...t, tabUids: [...t.tabUids, uid] }));
}

export function unlinkTab(state: TimelineState, taskId: string, uid: string): TimelineState {
  return updateTask(state, taskId, (t) =>
    t.tabUids.includes(uid) ? pruneLayoutField({ ...t, tabUids: t.tabUids.filter((u) => u !== uid) }, `tab:${uid}`) : t,
  );
}

export function toggleTabTask(state: TimelineState, taskId: string, uid: string): TimelineState {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return state;
  return task.tabUids.includes(uid) ? unlinkTab(state, taskId, uid) : linkTab(state, taskId, uid);
}

export function removeClosedTab(state: TimelineState, taskId: string, url: string): TimelineState {
  return updateTask(state, taskId, (t) => ({ ...t, closedTabs: t.closedTabs.filter((c) => c.url !== url) }));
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
      if (isBlank) return { ...task, tabUids: task.tabUids.filter((u) => u !== prevTab.uid) };
      return recordClosedSnapshot(task, snapshot);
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

export function toggleOutlinerThread(state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState {
  return updateTask(state, taskId, (t) => {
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
  return updateTask(state, taskId, (t) => {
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
  return updateTask(state, taskId, (t) => {
    if (t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === targetKey)) return t;
    return { ...t, agentThreads: [...t.agentThreads, link] };
  });
}

export function linkOutlinerThread(state: TimelineState, taskId: string, link: TaskOutlinerLink): TimelineState {
  return updateTask(state, taskId, (t) => {
    if (t.outlinerThreads.some((o) => o.threadId === link.threadId)) return t;
    return { ...t, outlinerThreads: [...t.outlinerThreads, link] };
  });
}

export function toggleCanvasBoard(state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState {
  return updateTask(state, taskId, (t) => {
    const exists = t.canvasBoards.some((c) => c.boardId === link.boardId);
    const canvasBoards = exists ? t.canvasBoards.filter((c) => c.boardId !== link.boardId) : [...t.canvasBoards, link];
    const updated = { ...t, canvasBoards };
    return exists ? pruneLayoutField(updated, `canvas:${link.boardId}`) : updated;
  });
}

export function linkCanvasBoard(state: TimelineState, taskId: string, link: TaskCanvasLink): TimelineState {
  return updateTask(state, taskId, (t) => {
    if (t.canvasBoards.some((c) => c.boardId === link.boardId)) return t;
    return { ...t, canvasBoards: [...t.canvasBoards, link] };
  });
}

function linkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  if (item.kind === "browser") return linkTab(state, taskId, item.tabUid);
  if (item.kind === "agent") {
    return linkAgentThread(state, taskId, {
      environmentId: item.environmentId,
      threadId: item.threadId,
      title: item.title,
    });
  }
  if (item.kind === "canvas") return linkCanvasBoard(state, taskId, { boardId: item.boardId, title: item.title });
  return linkOutlinerThread(state, taskId, { threadId: item.threadId, title: item.title });
}

function unlinkSurfaceRef(state: TimelineState, taskId: string, item: TaskLinkRef): TimelineState {
  if (item.kind === "browser") return unlinkTab(state, taskId, item.tabUid);
  if (item.kind === "agent") {
    const key = agentLinkKey(item.environmentId, item.threadId);
    return updateTask(state, taskId, (t) => {
      if (!t.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key)) return t;
      return pruneLayoutField(
        { ...t, agentThreads: t.agentThreads.filter((a) => agentLinkKey(a.environmentId, a.threadId) !== key) },
        `agent:${key}`,
      );
    });
  }
  if (item.kind === "canvas") {
    return updateTask(state, taskId, (t) => {
      if (!t.canvasBoards.some((c) => c.boardId === item.boardId)) return t;
      return pruneLayoutField(
        { ...t, canvasBoards: t.canvasBoards.filter((c) => c.boardId !== item.boardId) },
        `canvas:${item.boardId}`,
      );
    });
  }
  return updateTask(state, taskId, (t) => {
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
  let next = req.toTaskId ? linkSurfaceRef(state, req.toTaskId, req.item) : state;
  if (req.copy) return next;
  if (req.fromTaskId) return unlinkSurfaceRef(next, req.fromTaskId, req.item);
  if (req.item.kind === "browser" && next.unassignedLayout) {
    next = setUnassignedLayout(next, removeSurfaceFromLayout(next.unassignedLayout, `tab:${req.item.tabUid}`));
  }
  return next;
}

export function setTaskLayout(
  state: TimelineState,
  taskId: string,
  layout: WorkspaceLayout | undefined,
): TimelineState {
  return updateTask(state, taskId, (t) => {
    if (t.layout === layout) return t;
    if (!layout) {
      const rest = { ...t };
      delete rest.layout;
      return rest;
    }
    return { ...t, layout };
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
  return updateTask(state, taskId, (t) => {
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

/** Newest-first chronological feed of work sessions with idle gap markers >= 15m. */
export function buildSessionFeed(state: TimelineState, now: number): readonly SessionFeedEntry[] {
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  const chronological = state.sessions.filter((s) => byId.has(s.taskId)).toSorted((a, b) => a.startAt - b.startAt);
  const feed: SessionFeedEntry[] = [];
  for (let i = chronological.length - 1; i >= 0; i--) {
    const session = chronological[i];
    const task = session ? byId.get(session.taskId) : undefined;
    if (!session || !task) continue;
    const newer = chronological[i + 1];
    const end = session.endAt ?? now;
    const gap = newer && session.endAt !== null ? newer.startAt - session.endAt : 0;
    feed.push({
      session,
      task,
      active: session.endAt === null && state.activeTaskId === session.taskId,
      durationMs: Math.max(0, end - session.startAt),
      gapAboveMs: gap >= IDLE_GAP_THRESHOLD_MS ? gap : null,
    });
  }
  return feed;
}

export function formatClock(ms: number): string {
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, "0");
  const m = String(d.getMinutes()).padStart(2, "0");
  return `${h}:${m}`;
}

export function formatDuration(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
