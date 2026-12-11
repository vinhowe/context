import type { BrowserTabSummary } from "$shared/browser-ipc";
import { buildTaskCardEntries } from "./isolation";
import { listLeaves, paneSurfaceKey, removeSurfaceFromLayout, singlePaneLayout } from "./layout";
import { EMPTY_TIMELINE, parseTimelineState } from "./parse";
import {
  buildTaskSidebarEntries,
  closedItemKey,
  focusSplitGroupInTask,
  joinItemWithSiblingAbove,
  removeItemFromSplitGroup,
  renameSplitGroupInTask,
  reorderTaskItem as reorderTaskItemInTask,
  resolveTaskItemOrder,
  sidebarItemLinkRef,
  stepItemInTask,
  unsplitTaskGroup as unsplitGroupInTask,
} from "./task-items";
import { bumpKey } from "./workspace";
import {
  agentLinkKey,
  nextTaskColor,
  type LiveTabRef,
  type MoveSurfaceRequest,
  type PaneSurface,
  type ReorderTaskItemRequest,
  type TaskAgentLink,
  type TaskCanvasLink,
  type TaskClosedItem,
  type TaskClosedLink,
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
  const taskOrder = state.taskOrder ? [task.id, ...state.taskOrder] : undefined;
  const withTask: TimelineState = {
    ...state,
    tasks: [...state.tasks, task],
    ...(taskOrder ? { taskOrder } : {}),
  };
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
  const taskOrder = state.taskOrder?.filter((id) => id !== taskId);
  const { taskMru: _m, taskOrder: _o, ...rest } = state;
  return {
    ...rest,
    tasks,
    sessions: activeTaskId ? sessions : closeOpenSessions(sessions, now),
    activeTaskId,
    ...(taskMru && taskMru.length > 0 ? { taskMru } : {}),
    ...(taskOrder && taskOrder.length > 0 ? { taskOrder } : {}),
  };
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

function pruneLayoutField(task: TimelineTask, surfaceKey: string): TimelineTask {
  const layout = removeSurfaceFromLayout(task.layout, surfaceKey);
  const splitGroups = pruneSplitGroupsByKey(task.splitGroups, surfaceKey);
  if (layout === task.layout && splitGroups === task.splitGroups) return task;
  const { layout: _l, splitGroups: _g, ...rest } = task;
  return { ...rest, ...(layout ? { layout } : {}), ...(splitGroups ? { splitGroups } : {}) };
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

export function unsplitTaskGroupInState(state: TimelineState, taskId: string, memberKey: string): TimelineState {
  return updateTask(state, taskId, (t) => unsplitGroupInTask(t, memberKey));
}

export function reorderTaskItemInState(state: TimelineState, req: ReorderTaskItemRequest): TimelineState {
  return updateTask(state, req.taskId, (t) => reorderTaskItemInTask(t, req.dragKey, req.targetKey, req.position));
}

const MAX_CLOSED_LINKS_PER_TASK = 30;

function recordClosedLink(task: TimelineTask, entry: TaskClosedLink): TimelineTask {
  const key = closedItemKey(entry);
  const existing = (task.closedLinks ?? []).filter((c) => closedItemKey(c) !== key);
  return { ...task, closedLinks: [entry, ...existing].slice(0, MAX_CLOSED_LINKS_PER_TASK) };
}

function dropClosedLink(task: TimelineTask, key: string): TimelineTask {
  const prev = task.closedLinks ?? [];
  const next = prev.filter((c) => closedItemKey(c) !== key);
  if (next.length === prev.length) return task;
  const { closedLinks: _c, ...rest } = task;
  return next.length > 0 ? { ...rest, closedLinks: next } : rest;
}

/** Soft `dd` on an agent/outliner/canvas link: remove from active task list & record in task's closed drawer. */
export function closeTaskLink(
  state: TimelineState,
  taskId: string,
  item: Exclude<TaskLinkRef, { kind: "browser" }>,
  now: number,
): TimelineState {
  const unlinked = unlinkSurfaceRef(state, taskId, item);
  const entry: TaskClosedLink =
    item.kind === "agent"
      ? { kind: "agent", environmentId: item.environmentId, threadId: item.threadId, title: item.title, closedAt: now }
      : item.kind === "canvas"
        ? { kind: "canvas", boardId: item.boardId, title: item.title, closedAt: now }
        : { kind: "outliner", threadId: item.threadId, title: item.title, closedAt: now };
  return updateTask(unlinked, taskId, (t) => recordClosedLink(t, entry));
}

/** Soft `dd` on a shared browser tab: unlink from `taskId` and tuck a closed snapshot without killing the live tab. */
export function closeSharedTabInTask(
  state: TimelineState,
  taskId: string,
  tab: LiveTabRef,
  now: number,
): TimelineState {
  const snapshot: TaskTabSnapshot = {
    uid: tab.uid,
    url: tab.url,
    title: tab.title || tab.url,
    favicon: tab.favicon,
    closedAt: now,
  };
  return updateTask(state, taskId, (t) => {
    if (!t.tabUids.includes(tab.uid)) return t;
    const isBlank = !tab.url || tab.url === "about:blank";
    const next = isBlank
      ? { ...t, tabUids: t.tabUids.filter((u) => u !== tab.uid) }
      : recordClosedSnapshot(t, snapshot);
    return pruneLayoutField(next, `tab:${tab.uid}`);
  });
}

/** Restore a closed agent/outliner/canvas item back into its task's active list. */
export function restoreClosedLink(state: TimelineState, taskId: string, item: TaskClosedLink): TimelineState {
  const key = closedItemKey(item);
  const linked = linkSurfaceRef(state, taskId, item);
  return updateTask(linked, taskId, (t) => dropClosedLink(t, key));
}

/** Dismiss any closed item (tab snapshot or closed link) from `taskId`. */
export function dismissClosedItem(state: TimelineState, taskId: string, item: TaskClosedItem): TimelineState {
  if (item.kind === "tab") return removeClosedTab(state, taskId, item.url);
  return updateTask(state, taskId, (t) => dropClosedLink(t, closedItemKey(item)));
}

/** Hard `D`: remove an item from `taskId` (or every task when `allTasks = true`) and purge any closed record. */
export function removeTaskItemHard(
  state: TimelineState,
  taskId: string,
  item: TaskLinkRef,
  allTasks = false,
  tabUrl?: string,
): TimelineState {
  const targets = allTasks ? state.tasks.map((t) => t.id) : [taskId];
  let next = state;
  for (const tid of targets) {
    next = unlinkSurfaceRef(next, tid, item);
    if (item.kind === "browser" && tabUrl) {
      next = removeClosedTab(next, tid, tabUrl);
    } else if (item.kind !== "browser") {
      const key = closedItemKey({ ...item, closedAt: 0 });
      next = updateTask(next, tid, (t) => dropClosedLink(t, key));
    }
  }
  return next;
}

export function joinTaskItemWithAboveInState(
  state: TimelineState,
  taskId: string,
  itemKey: string,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
): TimelineState {
  return updateTask(state, taskId, (t) => joinItemWithSiblingAbove(t, itemKey, liveTabsByUid).task);
}

export function removeTaskItemFromSplitInState(
  state: TimelineState,
  taskId: string,
  itemKey: string,
  place: "before" | "after" = "after",
): TimelineState {
  return updateTask(state, taskId, (t) => removeItemFromSplitGroup(t, itemKey, place));
}

export function renameSplitGroupInState(
  state: TimelineState,
  taskId: string,
  groupKey: string,
  label: string,
): TimelineState {
  return updateTask(state, taskId, (t) => renameSplitGroupInTask(t, groupKey, label));
}

/** Update cached link/closed titles for a renamed durable surface across every task. */
function mapWithChanged<T>(
  items: readonly T[],
  map: (item: T) => T,
): { readonly items: readonly T[]; readonly changed: boolean } {
  let changed = false;
  const out: T[] = [];
  for (const item of items) {
    const next = map(item);
    if (next !== item) changed = true;
    out.push(next);
  }
  return { items: changed ? out : items, changed };
}

export function updateSurfaceTitleInState(state: TimelineState, surface: PaneSurface, title: string): TimelineState {
  const trimmed = title.trim();
  if (!trimmed || surface.kind === "browser" || surface.kind === "picker") return state;
  const updated = mapWithChanged(state.tasks, (task) => {
    if (surface.kind === "agent") {
      const target = agentLinkKey(surface.environmentId, surface.threadId);
      const links = mapWithChanged(task.agentThreads, (a) =>
        agentLinkKey(a.environmentId, a.threadId) === target && a.title !== trimmed ? { ...a, title: trimmed } : a,
      );
      const closed = task.closedLinks
        ? mapWithChanged(task.closedLinks, (c) =>
            c.kind === "agent" && agentLinkKey(c.environmentId, c.threadId) === target && c.title !== trimmed
              ? { ...c, title: trimmed }
              : c,
          )
        : null;
      if (!links.changed && !closed?.changed) return task;
      return { ...task, agentThreads: links.items, ...(closed ? { closedLinks: closed.items } : {}) };
    }
    if (surface.kind === "outliner") {
      const links = mapWithChanged(task.outlinerThreads, (o) =>
        o.threadId === surface.threadId && o.title !== trimmed ? { ...o, title: trimmed } : o,
      );
      const closed = task.closedLinks
        ? mapWithChanged(task.closedLinks, (c) =>
            c.kind === "outliner" && c.threadId === surface.threadId && c.title !== trimmed
              ? { ...c, title: trimmed }
              : c,
          )
        : null;
      if (!links.changed && !closed?.changed) return task;
      return { ...task, outlinerThreads: links.items, ...(closed ? { closedLinks: closed.items } : {}) };
    }
    const links = mapWithChanged(task.canvasBoards, (c) =>
      c.boardId === surface.boardId && c.title !== trimmed ? { ...c, title: trimmed } : c,
    );
    const closed = task.closedLinks
      ? mapWithChanged(task.closedLinks, (c) =>
          c.kind === "canvas" && c.boardId === surface.boardId && c.title !== trimmed ? { ...c, title: trimmed } : c,
        )
      : null;
    if (!links.changed && !closed?.changed) return task;
    return { ...task, canvasBoards: links.items, ...(closed ? { closedLinks: closed.items } : {}) };
  });
  return updated.changed ? { ...state, tasks: updated.items } : state;
}

export function focusSplitGroupInState(state: TimelineState, taskId: string, groupKey: string): TimelineState {
  return updateTask(state, taskId, (t) => focusSplitGroupInTask(t, groupKey));
}

/** Vim `J`/`K` on a Task header: persist explicit `taskOrder` and step `taskId` up or down by 1. */
export function reorderTasksInState(state: TimelineState, taskId: string, delta: -1 | 1, now: number): TimelineState {
  const currentIds = buildTaskCardEntries(state, now).map((c) => c.task.id);
  const idx = currentIds.indexOf(taskId);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= currentIds.length) return state;
  const nextOrder = [...currentIds];
  const target = nextOrder[swapIdx];
  if (!target) return state;
  nextOrder[swapIdx] = taskId;
  nextOrder[idx] = target;
  return { ...state, taskOrder: nextOrder };
}

function prependKeysToTaskOrder(task: TimelineTask, keys: readonly string[], atEnd: boolean): TimelineTask {
  const existing = resolveTaskItemOrder(task).filter((k) => !keys.includes(k));
  const nextOrder = atEnd ? [...existing, ...keys] : [...keys, ...existing];
  return { ...task, itemOrder: nextOrder };
}

/**
 * Vim `J`/`K` on a depth-2 split member, depth-1 item, or depth-1 split group header:
 * - Inside a split: swaps panes or pops out past the split boundary.
 * - Within a task: reorders single item or whole split group.
 * - Past top/bottom edge of a task: moves the item (or every member of the split group) into the
 *   adjacent task (placing it at the bottom when moving up, or top when moving down).
 */
export function stepTaskItemInState(
  state: TimelineState,
  taskId: string,
  targetKey: string,
  delta: -1 | 1,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  asSplitMember: boolean,
  now: number,
): { readonly state: TimelineState; readonly nextTaskId: string } {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return { state, nextTaskId: taskId };
  const stepped = stepItemInTask(task, targetKey, delta, liveTabsByUid, asSplitMember);
  if (!stepped.crossedTaskEdge) {
    return { state: updateTask(state, taskId, () => stepped.task), nextTaskId: taskId };
  }

  const orderedIds = buildTaskCardEntries(state, now).map((c) => c.task.id);
  const taskIdx = orderedIds.indexOf(taskId);
  const adjacentTaskId = orderedIds[taskIdx + delta];
  if (!adjacentTaskId) return { state, nextTaskId: taskId };

  const entries = buildTaskSidebarEntries(task, liveTabsByUid);
  const movingEntry = entries.find((e) => (e.kind === "single" ? e.item.key === targetKey : e.groupKey === targetKey));
  if (!movingEntry) return { state, nextTaskId: taskId };

  const items = movingEntry.kind === "single" ? [movingEntry.item] : movingEntry.items;
  let next = state;
  const movedKeys: string[] = [];
  for (const item of items) {
    movedKeys.push(item.key);
    next = moveSurfaceBetweenTasks(next, {
      item: sidebarItemLinkRef(item),
      fromTaskId: taskId,
      toTaskId: adjacentTaskId,
    });
  }
  // Place at the bottom of the task above (delta = -1) or the top of the task below (delta = +1).
  next = updateTask(next, adjacentTaskId, (t) => prependKeysToTaskOrder(t, movedKeys, delta === -1));
  if (movingEntry.kind === "split-group") {
    const movedSet = new Set(movedKeys);
    const sourceLayouts = [task.layout, ...(task.splitGroups ?? [])];
    const groupLayout = sourceLayouts.find(
      (l) =>
        l &&
        listLeaves(l.root).length > 1 &&
        listLeaves(l.root).some((leaf) => {
          const k = paneSurfaceKey(leaf.surface);
          return k !== null && movedSet.has(k);
        }),
    );
    if (groupLayout) {
      next = updateTask(next, adjacentTaskId, (t) => ({
        ...t,
        splitGroups: [groupLayout, ...(t.splitGroups ?? [])],
      }));
    }
  }
  return { state: next, nextTaskId: adjacentTaskId };
}

/** Create a new task positioned right before or after `anchorTaskId` in `taskOrder`. */
export function createTaskRelative(
  state: TimelineState,
  anchorTaskId: string,
  name: string,
  position: "before" | "after",
  now: number,
): { state: TimelineState; task: TimelineTask } | null {
  const currentIds = buildTaskCardEntries(state, now).map((c) => c.task.id);
  const created = createTask(state, name, now);
  if (!created) return null;
  const idx = currentIds.indexOf(anchorTaskId);
  if (idx < 0) return created;
  const insertAt = position === "before" ? idx : idx + 1;
  const taskOrder = [...currentIds.slice(0, insertAt), created.task.id, ...currentIds.slice(insertAt)];
  return { state: { ...created.state, taskOrder }, task: created.task };
}

export function setTaskLayout(
  state: TimelineState,
  taskId: string,
  layout: WorkspaceLayout | undefined,
  splitGroups?: readonly WorkspaceLayout[],
): TimelineState {
  return updateTask(state, taskId, (t) => {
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
  const taskOrder = state.taskOrder ? [task.id, ...state.taskOrder] : undefined;
  const withTask: TimelineState = {
    ...state,
    tasks: [...state.tasks, task],
    ...(taskOrder ? { taskOrder } : {}),
  };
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

export function formatDuration(ms: number): string {
  const mins = Math.max(1, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}
