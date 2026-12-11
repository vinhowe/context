// Pure task sidebar item ordering, arbitrary drag-to-reorder within a task, and linked split-group projection.
import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { findPaneById, listLeaves, paneSurfaceKey, singlePaneLayout } from "./layout";
import type {
  CanvasBoardOption,
  OutlinerThreadOption,
  TaskAgentLink,
  TaskCanvasLink,
  TaskOutlinerLink,
  TimelineTask,
  WorkspaceLayout,
} from "./types";
import { agentWorkspaceKey, canvasWorkspaceKey, outlinerWorkspaceKey, tabWorkspaceKey } from "./workspace";

export interface LiveTitleSources {
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly canvasBoards: readonly CanvasBoardOption[];
}

/** Build a canonical surfaceKey -> live title map so task cards never display stale or raw-ID cached titles. */
export function buildLiveTitleMap(sources: LiveTitleSources): ReadonlyMap<string, string> {
  const titles = new Map<string, string>();
  for (const a of sources.agentThreads) {
    if (a.title) titles.set(agentWorkspaceKey(a.environmentId, a.threadId), a.title);
  }
  for (const o of sources.outlinerThreads) {
    if (o.title) titles.set(outlinerWorkspaceKey(o.id), o.title);
  }
  for (const c of sources.canvasBoards) {
    if (c.title) titles.set(canvasWorkspaceKey(c.id), c.title);
  }
  return titles;
}

export type TaskSidebarItem =
  | { readonly kind: "outliner"; readonly key: string; readonly link: TaskOutlinerLink }
  | { readonly kind: "agent"; readonly key: string; readonly link: TaskAgentLink }
  | { readonly kind: "canvas"; readonly key: string; readonly link: TaskCanvasLink }
  | { readonly kind: "tab"; readonly key: string; readonly tab: BrowserTabSummary };

export type TaskSidebarEntry =
  | { readonly kind: "single"; readonly item: TaskSidebarItem }
  | { readonly kind: "split-group"; readonly groupKey: string; readonly items: readonly TaskSidebarItem[] };

function defaultItemKeys(task: TimelineTask): string[] {
  return [
    ...task.outlinerThreads.map((o) => outlinerWorkspaceKey(o.threadId)),
    ...task.agentThreads.map((a) => agentWorkspaceKey(a.environmentId, a.threadId)),
    ...task.canvasBoards.map((b) => canvasWorkspaceKey(b.boardId)),
    ...task.tabUids.map((uid) => tabWorkspaceKey(uid)),
  ];
}

/** Canonical ordered list of surface keys for `task` (persisted `itemOrder` + any newly linked items). */
function resolveTaskItemOrder(task: TimelineTask): string[] {
  const defaults = defaultItemKeys(task);
  const valid = new Set(defaults);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const key of task.itemOrder ?? []) {
    if (!valid.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  for (const key of defaults) {
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(key);
  }
  return out;
}

function collectTaskSplitKeyGroups(task: TimelineTask): readonly (readonly string[])[] {
  const groups: string[][] = [];
  const claimed = new Set<string>();
  const addLayout = (layout: WorkspaceLayout | undefined): void => {
    if (!layout) return;
    const keys: string[] = [];
    for (const leaf of listLeaves(layout.root)) {
      const k = paneSurfaceKey(leaf.surface);
      if (k && !keys.includes(k) && !claimed.has(k)) keys.push(k);
    }
    if (keys.length < 2) return;
    for (const k of keys) claimed.add(k);
    groups.push(keys);
  };
  addLayout(task.layout);
  for (const g of task.splitGroups ?? []) addLayout(g);
  return groups;
}

function withLiveTitle<T extends { readonly title: string }>(
  link: T,
  key: string,
  liveTitlesByKey?: ReadonlyMap<string, string>,
): T {
  const title = liveTitlesByKey?.get(key);
  return title && title !== link.title ? { ...link, title } : link;
}

function buildItemLookup(
  task: TimelineTask,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  liveTitlesByKey?: ReadonlyMap<string, string>,
): Map<string, TaskSidebarItem> {
  const byKey = new Map<string, TaskSidebarItem>();
  for (const link of task.outlinerThreads) {
    const key = outlinerWorkspaceKey(link.threadId);
    byKey.set(key, { kind: "outliner", key, link: withLiveTitle(link, key, liveTitlesByKey) });
  }
  for (const link of task.agentThreads) {
    const key = agentWorkspaceKey(link.environmentId, link.threadId);
    byKey.set(key, { kind: "agent", key, link: withLiveTitle(link, key, liveTitlesByKey) });
  }
  for (const link of task.canvasBoards) {
    const key = canvasWorkspaceKey(link.boardId);
    byKey.set(key, { kind: "canvas", key, link: withLiveTitle(link, key, liveTitlesByKey) });
  }
  for (const uid of task.tabUids) {
    const tab = liveTabsByUid.get(uid);
    if (!tab) continue;
    const key = tabWorkspaceKey(uid);
    byKey.set(key, { kind: "tab", key, tab });
  }
  return byKey;
}

function indexGroupMembers(groups: readonly (readonly string[])[]): Map<string, readonly string[]> {
  const map = new Map<string, readonly string[]>();
  for (const group of groups) {
    for (const k of group) map.set(k, group);
  }
  return map;
}

function resolvePresentMembers(
  group: readonly string[] | undefined,
  byKey: ReadonlyMap<string, TaskSidebarItem>,
): TaskSidebarItem[] {
  if (!group) return [];
  const out: TaskSidebarItem[] = [];
  for (const k of group) {
    const item = byKey.get(k);
    if (item) out.push(item);
  }
  return out;
}

/**
 * Project `task`'s linked items in canonical `itemOrder`, grouping split-pair members contiguously
 * inside a single `split-group` entry at the position of their earliest member.
 */
export function buildTaskSidebarEntries(
  task: TimelineTask,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  liveTitlesByKey?: ReadonlyMap<string, string>,
): readonly TaskSidebarEntry[] {
  const byKey = buildItemLookup(task, liveTabsByUid, liveTitlesByKey);
  const groupByMember = indexGroupMembers(collectTaskSplitKeyGroups(task));
  const emitted = new Set<string>();
  const entries: TaskSidebarEntry[] = [];
  for (const key of resolveTaskItemOrder(task)) {
    if (emitted.has(key)) continue;
    const item = byKey.get(key);
    if (!item) continue;
    const members = resolvePresentMembers(groupByMember.get(key), byKey);
    if (members.length >= 2) {
      for (const m of members) emitted.add(m.key);
      entries.push({ kind: "split-group", groupKey: members[0]?.key ?? key, items: members });
    } else {
      emitted.add(key);
      entries.push({ kind: "single", item });
    }
  }
  return entries;
}

function layoutContainsKey(layout: WorkspaceLayout | undefined, key: string): boolean {
  if (!layout) return false;
  return listLeaves(layout.root).some((leaf) => paneSurfaceKey(leaf.surface) === key);
}

function collapseLayoutIfContaining(
  layout: WorkspaceLayout | undefined,
  memberKey: string,
): WorkspaceLayout | undefined {
  if (!layout || listLeaves(layout.root).length <= 1 || !layoutContainsKey(layout, memberKey)) return layout;
  const focused = findPaneById(layout.root, layout.focusedPaneId) ?? listLeaves(layout.root)[0];
  return focused ? singlePaneLayout(focused.surface, focused.id) : undefined;
}

/** Separate a split group back into independent items (collapsing `task.layout` to its focused pane if active). */
export function unsplitTaskGroup(task: TimelineTask, memberKey: string): TimelineTask {
  const prevGroups = task.splitGroups ?? [];
  const nextGroups = prevGroups.filter((g) => !layoutContainsKey(g, memberKey));
  const nextLayout = collapseLayoutIfContaining(task.layout, memberKey);
  if (nextGroups.length === prevGroups.length && nextLayout === task.layout) return task;
  const { layout: _l, splitGroups: _g, ...rest } = task;
  return {
    ...rest,
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(nextGroups.length > 0 ? { splitGroups: nextGroups } : {}),
  };
}

function computeInsertIndex(
  remaining: readonly string[],
  anchorKeys: readonly string[],
  position: "before" | "after",
): number {
  const indices = anchorKeys.map((k) => remaining.indexOf(k)).filter((i) => i >= 0);
  if (indices.length === 0) return -1;
  return position === "before" ? Math.min(...indices) : Math.max(...indices) + 1;
}

/** Reorder `dragKey` before or after `targetKey` inside `task` (keeping split-group members contiguous). */
export function reorderTaskItem(
  task: TimelineTask,
  dragKey: string,
  targetKey: string,
  position: "before" | "after",
): TimelineTask {
  const order = resolveTaskItemOrder(task);
  if (dragKey === targetKey || !order.includes(dragKey) || !order.includes(targetKey)) return task;
  const groups = collectTaskSplitKeyGroups(task);
  const dragGroup = groups.find((g) => g.includes(dragKey));
  const targetGroup = groups.find((g) => g.includes(targetKey));
  if (dragGroup && dragGroup === targetGroup) return task;

  const moving = dragGroup ? order.filter((k) => dragGroup.includes(k)) : [dragKey];
  const remaining = order.filter((k) => !moving.includes(k));
  const insertAt = computeInsertIndex(remaining, targetGroup ?? [targetKey], position);
  if (insertAt < 0) return task;
  const nextOrder = [...remaining.slice(0, insertAt), ...moving, ...remaining.slice(insertAt)];
  return nextOrder.every((k, i) => k === order[i]) ? task : { ...task, itemOrder: nextOrder };
}
