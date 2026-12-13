import type { BrowserTabSummary } from "$shared/browser-ipc";
import { buildTaskCardEntries } from "./isolation";
import { listLeaves, paneSurfaceKey, singlePaneLayout } from "./layout";
import { EMPTY_TIMELINE, parseTimelineState } from "./parse";
import {
  linkAgentThread,
  linkSurfaceRef,
  linkTab,
  moveSurfaceBetweenTasks,
  pruneLayoutField,
  tasksForAgent,
  unlinkSurfaceRef,
  updateTaskInState,
} from "./surface-links";
import {
  applyTaskItemOrder,
  buildTaskSidebarEntries,
  closedItemKey,
  focusSplitGroupInTask,
  groupItemsIntoSplitInTask,
  joinItemWithSiblingAbove,
  outdentItemsInTask,
  placeItemInTask,
  removeItemFromSplitGroup,
  renameSplitGroupInTask,
  reorderTaskItem as reorderTaskItemInTask,
  resolveTaskItemOrder,
  sidebarItemLinkRef,
  stepItemInTask,
  stepItemsBlockInTask,
  unsplitTaskGroup as unsplitGroupInTask,
} from "./task-items";
import { bumpKey } from "./workspace";
import {
  agentLinkKey,
  nextTaskColor,
  taskAgentLinks,
  taskHasTab,
  taskLinkKey,
  taskLinkSurface,
  taskOutlinerLinks,
  taskTabUids,
  terminalLinkKey,
  type LiveTabRef,
  type PaneSurface,
  type PlaceTaskItemRequest,
  type ReorderTaskItemRequest,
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
export {
  linkAgentThread,
  linkCanvasBoard,
  linkOutlinerThread,
  linkSurfaceRef,
  linkTab,
  linkTerminal,
  moveSurfaceBetweenTasks,
  moveSurfacesBatch,
  tasksForAgent,
  tasksForCanvas,
  tasksForOutliner,
  tasksForSurface,
  tasksForTab,
  toggleAgentThread,
  toggleOutlinerThread,
  toggleSurfaceRef,
  toggleSurfacesInTaskBatch,
  toggleTabTask,
  unlinkTab,
} from "./surface-links";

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
    items: [],
    closedTabs: [],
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
  return updateTaskInState(state, taskId, (t) => (t.name === trimmed ? t : { ...t, name: trimmed }));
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

function removeClosedTab(state: TimelineState, taskId: string, url: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => ({ ...t, closedTabs: t.closedTabs.filter((c) => c.url !== url) }));
}

function removeTabFromItems(items: readonly TaskLinkRef[], tabUid: string): readonly TaskLinkRef[] {
  return items.filter((item) => !(item.kind === "browser" && item.tabUid === tabUid));
}

function recordClosedSnapshot(task: TimelineTask, snapshot: TaskTabSnapshot): TimelineTask {
  const filtered = task.closedTabs.filter((c) => c.url !== snapshot.url);
  return {
    ...task,
    items: removeTabFromItems(task.items, snapshot.uid),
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
      if (!taskHasTab(task, prevTab.uid)) return task;
      const nextTask = isBlank
        ? { ...task, items: removeTabFromItems(task.items, prevTab.uid) }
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
  if (state.tasks.some((t) => taskHasTab(t, tab.uid))) return state;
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

export interface LiveAgentThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly archived?: boolean;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly historyOrigin?: string;
  readonly parentThreadId?: string | null;
  readonly rootThreadId?: string | null;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null;
}

const MAX_NEW_AGENT_THREAD_AGE_MS = 5 * 60_000;

function ancestorTasksForAgentThread(state: TimelineState, thread: LiveAgentThreadRef): readonly TimelineTask[] {
  const candidates: { readonly environmentId: string; readonly threadId: string }[] = [];
  if (thread.delegatedFrom) candidates.push(thread.delegatedFrom);
  if (thread.parentThreadId && thread.parentThreadId !== thread.threadId) {
    candidates.push({ environmentId: thread.environmentId, threadId: thread.parentThreadId });
  }
  if (thread.rootThreadId && thread.rootThreadId !== thread.threadId && thread.rootThreadId !== thread.parentThreadId) {
    candidates.push({ environmentId: thread.environmentId, threadId: thread.rootThreadId });
  }
  for (const ref of candidates) {
    const owners = tasksForAgent(state, ref.environmentId, ref.threadId);
    if (owners.length > 0) return owners;
  }
  return [];
}

/**
 * Reconcile live top-level agent threads across connected machines against per-machine seen sets:
 * - Purges any non-listed child threads (subagents, side chats, workflow steps, delegated children)
 *   that may have previously leaked into task lists.
 * - First hydration per machine seeds its seen set without capturing historical threads.
 * - Freshly created listed threads with an ancestor owned by a task inherit that ancestor's task(s)
 *   rather than being captured into whatever task happens to be active (preventing cross-task and
 *   private-task leakage). Independent root threads auto-capture into the active task.
 */
export function reconcileLiveAgentThreads(
  state: TimelineState,
  opts: {
    readonly liveThreads: readonly LiveAgentThreadRef[];
    readonly connectedEnvIds?: readonly string[];
    readonly unlistedKeys?: ReadonlySet<string>;
    readonly seenByEnv: Map<string, Set<string>>;
    readonly now: number;
  },
): TimelineState {
  let next = state;
  if (opts.unlistedKeys && opts.unlistedKeys.size > 0) {
    for (const task of state.tasks) {
      for (const link of taskAgentLinks(task)) {
        if (!opts.unlistedKeys.has(agentLinkKey(link.environmentId, link.threadId))) continue;
        next = removeTaskItemHard(next, task.id, { kind: "agent", ...link });
      }
    }
  }
  const byEnv = new Map<string, LiveAgentThreadRef[]>();
  for (const envId of opts.connectedEnvIds ?? []) {
    if (!byEnv.has(envId)) byEnv.set(envId, []);
  }
  for (const thread of opts.liveThreads) {
    const list = byEnv.get(thread.environmentId);
    if (list) list.push(thread);
    else byEnv.set(thread.environmentId, [thread]);
  }
  for (const [envId, envThreads] of byEnv) {
    const seen = opts.seenByEnv.get(envId);
    if (!seen) {
      opts.seenByEnv.set(envId, new Set(envThreads.map((t) => t.threadId)));
      continue;
    }
    for (const thread of envThreads) {
      if (seen.has(thread.threadId)) continue;
      seen.add(thread.threadId);
      if (thread.archived) continue;
      if (thread.historyOrigin === "v1_import") continue;
      if (opts.unlistedKeys?.has(agentLinkKey(envId, thread.threadId))) continue;
      if (tasksForAgent(next, envId, thread.threadId).length > 0) continue;
      const ageTimestamp = thread.createdAt ?? thread.updatedAt;
      if (ageTimestamp) {
        const createdMs = Date.parse(ageTimestamp);
        if (Number.isFinite(createdMs) && opts.now - createdMs > MAX_NEW_AGENT_THREAD_AGE_MS) continue;
      }
      const ancestorOwners = ancestorTasksForAgentThread(next, thread);
      if (ancestorOwners.length > 0) {
        for (const owner of ancestorOwners) {
          next = linkAgentThread(next, owner.id, {
            environmentId: envId,
            threadId: thread.threadId,
            title: thread.title,
          });
        }
        continue;
      }
      if (!next.activeTaskId) continue;
      next = linkAgentThread(next, next.activeTaskId, {
        environmentId: envId,
        threadId: thread.threadId,
        title: thread.title,
      });
    }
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

/** Place a dragged sidebar item into a task root or split view (moving/copying across tasks when needed). */
export function placeTaskItemInState(state: TimelineState, req: PlaceTaskItemRequest): TimelineState {
  const moved =
    req.fromTaskId !== req.toTaskId
      ? moveSurfaceBetweenTasks(state, {
          item: req.item,
          fromTaskId: req.fromTaskId,
          toTaskId: req.toTaskId,
          copy: req.copy,
        })
      : state;
  const surface = taskLinkSurface(req.item);
  return updateTaskInState(moved, req.toTaskId, (t) =>
    placeItemInTask(t, req.dragKey, surface, req.placement, req.dragWholeGroup === true),
  );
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
  item: Exclude<TaskLinkRef, { kind: "browser" | "terminal" }>,
  now: number,
): TimelineState {
  const unlinked = unlinkSurfaceRef(state, taskId, item);
  const entry: TaskClosedLink =
    item.kind === "agent"
      ? { kind: "agent", environmentId: item.environmentId, threadId: item.threadId, title: item.title, closedAt: now }
      : item.kind === "canvas"
        ? { kind: "canvas", boardId: item.boardId, title: item.title, closedAt: now }
        : { kind: "outliner", threadId: item.threadId, title: item.title, closedAt: now };
  return updateTaskInState(unlinked, taskId, (t) => recordClosedLink(t, entry));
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
  return updateTaskInState(state, taskId, (t) => {
    if (!taskHasTab(t, tab.uid)) return t;
    const isBlank = !tab.url || tab.url === "about:blank";
    const next = isBlank ? { ...t, items: removeTabFromItems(t.items, tab.uid) } : recordClosedSnapshot(t, snapshot);
    return pruneLayoutField(next, `tab:${tab.uid}`);
  });
}

/** Restore a closed agent/outliner/canvas item back into its task's active list. */
export function restoreClosedLink(state: TimelineState, taskId: string, item: TaskClosedLink): TimelineState {
  const key = closedItemKey(item);
  const linked = linkSurfaceRef(state, taskId, item);
  return updateTaskInState(linked, taskId, (t) => dropClosedLink(t, key));
}

/** Dismiss any closed item (tab snapshot or closed link) from `taskId`. */
export function dismissClosedItem(state: TimelineState, taskId: string, item: TaskClosedItem): TimelineState {
  if (item.kind === "tab") return removeClosedTab(state, taskId, item.url);
  return updateTaskInState(state, taskId, (t) => dropClosedLink(t, closedItemKey(item)));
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
    } else if (item.kind !== "browser" && item.kind !== "terminal") {
      const key = closedItemKey({ ...item, closedAt: 0 });
      next = updateTaskInState(next, tid, (t) => dropClosedLink(t, key));
    }
  }
  return next;
}

export interface BatchRemoveTaskItemTarget {
  readonly taskId: string;
  readonly item: TaskLinkRef;
  readonly sharedTab?: LiveTabRef;
  readonly tabUrl?: string;
  readonly allTasks?: boolean;
}

/** Batch soft (`dd`) or hard (`D`) item removal across 1+ tasks in one atomic state transition. */
export function removeTaskItemsBatch(
  state: TimelineState,
  targets: readonly BatchRemoveTaskItemTarget[],
  mode: "soft" | "hard",
  now: number,
): TimelineState {
  let next = state;
  for (const target of targets) {
    if (mode === "hard") {
      next = removeTaskItemHard(next, target.taskId, target.item, target.allTasks ?? true, target.tabUrl);
      continue;
    }
    if (target.item.kind === "browser") {
      if (target.sharedTab) next = closeSharedTabInTask(next, target.taskId, target.sharedTab, now);
      else next = unlinkSurfaceRef(next, target.taskId, target.item);
    } else if (target.item.kind === "terminal") {
      next = unlinkSurfaceRef(next, target.taskId, target.item);
    } else {
      next = closeTaskLink(next, target.taskId, target.item, now);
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
  return updateTaskInState(state, taskId, (t) => joinItemWithSiblingAbove(t, itemKey, liveTabsByUid).task);
}

export function groupTaskItemsIntoSplitInState(
  state: TimelineState,
  taskId: string,
  itemKeys: readonly string[],
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
): TimelineState {
  return updateTaskInState(state, taskId, (t) => groupItemsIntoSplitInTask(t, itemKeys, liveTabsByUid));
}

export function removeTaskItemFromSplitInState(
  state: TimelineState,
  taskId: string,
  itemKey: string,
  place: "before" | "after" = "after",
): TimelineState {
  return updateTaskInState(state, taskId, (t) => removeItemFromSplitGroup(t, itemKey, place));
}

export function outdentTaskItemsInState(
  state: TimelineState,
  taskId: string,
  itemKeys: readonly string[],
): TimelineState {
  return updateTaskInState(state, taskId, (t) => outdentItemsInTask(t, itemKeys));
}

export function stepTaskItemsBlockInState(
  state: TimelineState,
  taskId: string,
  itemKeys: readonly string[],
  delta: -1 | 1,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
): TimelineState {
  return updateTaskInState(state, taskId, (t) => stepItemsBlockInTask(t, itemKeys, delta, liveTabsByUid));
}

export function renameSplitGroupInState(
  state: TimelineState,
  taskId: string,
  groupKey: string,
  label: string,
): TimelineState {
  return updateTaskInState(state, taskId, (t) => renameSplitGroupInTask(t, groupKey, label));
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

function updateTerminalTitleInState(
  state: TimelineState,
  surface: Extract<PaneSurface, { kind: "terminal" }>,
  trimmed: string,
): TimelineState {
  const key = terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId);
  const existing = state.terminalTitles ?? {};
  const nextTitles: Record<string, string> = { ...existing };
  let titlesChanged = false;
  if (trimmed) {
    if (nextTitles[key] !== trimmed) {
      nextTitles[key] = trimmed;
      titlesChanged = true;
    }
  } else if (key in nextTitles) {
    delete nextTitles[key];
    titlesChanged = true;
  }
  const updatedTasks = trimmed
    ? mapWithChanged(state.tasks, (task) => {
        const items = mapWithChanged(task.items, (item) =>
          item.kind === "terminal" &&
          terminalLinkKey(item.environmentId, item.threadId, item.terminalId) === key &&
          item.title !== trimmed
            ? { ...item, title: trimmed }
            : item,
        );
        return items.changed ? { ...task, items: items.items } : task;
      })
    : { items: state.tasks, changed: false };
  if (!titlesChanged && !updatedTasks.changed) return state;
  const { terminalTitles: _prev, ...rest } = state;
  return {
    ...rest,
    tasks: updatedTasks.items,
    ...(Object.keys(nextTitles).length > 0 ? { terminalTitles: nextTitles } : {}),
  };
}

function updateClosedTitles(
  closedLinks: readonly TaskClosedLink[] | undefined,
  targetKey: string,
  trimmed: string,
): { readonly items: readonly TaskClosedLink[]; readonly changed: boolean } | null {
  if (!closedLinks) return null;
  return mapWithChanged(closedLinks, (c) =>
    closedItemKey(c) === targetKey && c.title !== trimmed ? { ...c, title: trimmed } : c,
  );
}

export function updateSurfaceTitleInState(state: TimelineState, surface: PaneSurface, title: string): TimelineState {
  const trimmed = title.trim();
  if (surface.kind === "terminal") return updateTerminalTitleInState(state, surface, trimmed);
  if (!trimmed || surface.kind === "browser" || surface.kind === "picker") return state;
  const targetKey = paneSurfaceKey(surface);
  if (!targetKey) return state;
  const updated = mapWithChanged(state.tasks, (task) => {
    const closed = updateClosedTitles(task.closedLinks, targetKey, trimmed);
    const closedPatch = closed?.changed ? { closedLinks: closed.items } : {};
    const items = mapWithChanged(task.items, (item) =>
      item.kind !== "browser" && taskLinkKey(item) === targetKey && item.title !== trimmed
        ? { ...item, title: trimmed }
        : item,
    );
    return items.changed || closed?.changed ? { ...task, items: items.items, ...closedPatch } : task;
  });
  return updated.changed ? { ...state, tasks: updated.items } : state;
}

export function focusSplitGroupInState(state: TimelineState, taskId: string, groupKey: string): TimelineState {
  return updateTaskInState(state, taskId, (t) => focusSplitGroupInTask(t, groupKey));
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
  return applyTaskItemOrder(task, nextOrder);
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
    return { state: updateTaskInState(state, taskId, () => stepped.task), nextTaskId: taskId };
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
  next = updateTaskInState(next, adjacentTaskId, (t) => prependKeysToTaskOrder(t, movedKeys, delta === -1));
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
      next = updateTaskInState(next, adjacentTaskId, (t) => ({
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

function findTaskByOutlinerThread(state: TimelineState, threadId: string): TimelineTask | null {
  return state.tasks.find((t) => taskOutlinerLinks(t).some((o) => o.threadId === threadId)) ?? null;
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
    items: [{ kind: "outliner", ...link }],
    closedTabs: [],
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

export function unassignedTabs<T extends { readonly uid: string }>(
  state: TimelineState,
  liveTabs: readonly T[],
): readonly T[] {
  const assigned = new Set<string>();
  for (const task of state.tasks) {
    for (const uid of taskTabUids(task)) assigned.add(uid);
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
