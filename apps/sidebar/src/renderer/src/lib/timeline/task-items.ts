// Pure task sidebar item ordering, arbitrary drag-to-reorder within a task, unified closed items,
// and linked split-group projection & tree mutations (Tab/S-Tab, J/K, rename, focus).
import type { BrowserTabSummary } from "$shared/browser-ipc";
import {
  findPaneById,
  listLeaves,
  moveOrInsertInLayout,
  paneSurfaceKey,
  removeSurfaceFromLayout,
  setLayoutLabel,
  singlePaneLayout,
  splitPane,
  swapAdjacentLeaves,
} from "./layout";
import { upsertSplitGroup } from "./splits";
import { resolveDisplayTitle } from "./titles";
import {
  agentLinkKey,
  type PaneSurface,
  type TaskAgentLink,
  type TaskCanvasLink,
  type TaskClosedItem,
  type TaskDropPlacement,
  type TaskLinkRef,
  type TaskOutlinerLink,
  type TaskTerminalLink,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";
import {
  agentWorkspaceKey,
  canvasWorkspaceKey,
  outlinerWorkspaceKey,
  tabWorkspaceKey,
  terminalWorkspaceKey,
} from "./workspace";

export type TaskSidebarItem =
  | { readonly kind: "outliner"; readonly key: string; readonly link: TaskOutlinerLink }
  | { readonly kind: "agent"; readonly key: string; readonly link: TaskAgentLink }
  | { readonly kind: "canvas"; readonly key: string; readonly link: TaskCanvasLink }
  | { readonly kind: "terminal"; readonly key: string; readonly link: TaskTerminalLink }
  | { readonly kind: "tab"; readonly key: string; readonly tab: BrowserTabSummary };

export type TaskSidebarEntry =
  | { readonly kind: "single"; readonly item: TaskSidebarItem }
  | {
      readonly kind: "split-group";
      readonly groupKey: string;
      readonly label?: string;
      readonly items: readonly TaskSidebarItem[];
    };

export function sidebarItemSurface(item: TaskSidebarItem): PaneSurface {
  if (item.kind === "tab") return { kind: "browser", tabUid: item.tab.uid };
  if (item.kind === "agent") {
    return { kind: "agent", environmentId: item.link.environmentId, threadId: item.link.threadId };
  }
  if (item.kind === "canvas") return { kind: "canvas", boardId: item.link.boardId };
  if (item.kind === "terminal") {
    return {
      kind: "terminal",
      environmentId: item.link.environmentId,
      threadId: item.link.threadId,
      terminalId: item.link.terminalId,
      ...(item.link.cwd ? { cwd: item.link.cwd } : {}),
    };
  }
  return { kind: "outliner", threadId: item.link.threadId };
}

export function sidebarItemLinkRef(item: TaskSidebarItem): TaskLinkRef {
  if (item.kind === "tab") return { kind: "browser", tabUid: item.tab.uid };
  if (item.kind === "agent") return { kind: "agent", ...item.link };
  if (item.kind === "canvas") return { kind: "canvas", ...item.link };
  if (item.kind === "terminal") return { kind: "terminal", ...item.link };
  return { kind: "outliner", ...item.link };
}

export function closedItemKey(item: TaskClosedItem): string {
  if (item.kind === "tab") return `tab:${item.url}`;
  if (item.kind === "agent") return `agent:${agentLinkKey(item.environmentId, item.threadId)}`;
  if (item.kind === "canvas") return `canvas:${item.boardId}`;
  return `outliner:${item.threadId}`;
}

/** Unified closed/put-away items for `task` (browser tab snapshots + put-away links), newest first. */
export function listTaskClosedItems(task: TimelineTask): readonly TaskClosedItem[] {
  const tabs: TaskClosedItem[] = task.closedTabs.map((t) => ({ kind: "tab", ...t }));
  const links: readonly TaskClosedItem[] = task.closedLinks ?? [];
  if (links.length === 0) return tabs;
  return [...tabs, ...links].sort((a, b) => b.closedAt - a.closedAt);
}

function defaultItemKeys(task: TimelineTask): string[] {
  return [
    ...task.outlinerThreads.map((o) => outlinerWorkspaceKey(o.threadId)),
    ...task.agentThreads.map((a) => agentWorkspaceKey(a.environmentId, a.threadId)),
    ...task.canvasBoards.map((b) => canvasWorkspaceKey(b.boardId)),
    ...(task.terminals ?? []).map((t) => terminalWorkspaceKey(t.environmentId, t.threadId, t.terminalId)),
    ...task.tabUids.map((uid) => tabWorkspaceKey(uid)),
  ];
}

/** Canonical ordered list of surface keys for `task` (persisted `itemOrder` + any newly linked items). */
export function resolveTaskItemOrder(task: TimelineTask): string[] {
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

interface CollectedSplitGroup {
  readonly keys: readonly string[];
  readonly layout: WorkspaceLayout;
}

function collectTaskSplitGroups(task: TimelineTask): readonly CollectedSplitGroup[] {
  const groups: CollectedSplitGroup[] = [];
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
    groups.push({ keys, layout });
  };
  addLayout(task.layout);
  for (const g of task.splitGroups ?? []) addLayout(g);
  return groups;
}

function withLiveTitle<T extends { readonly title: string }>(
  link: T,
  liveTitle: string | undefined,
  fallback: string,
): T {
  const title = resolveDisplayTitle(liveTitle, link.title, fallback);
  return title !== link.title ? { ...link, title } : link;
}

function addNonTabItems(
  task: TimelineTask,
  byKey: Map<string, TaskSidebarItem>,
  liveTitlesByKey?: ReadonlyMap<string, string>,
): void {
  for (const link of task.outlinerThreads) {
    const key = outlinerWorkspaceKey(link.threadId);
    byKey.set(key, { kind: "outliner", key, link: withLiveTitle(link, liveTitlesByKey?.get(key), "Note") });
  }
  for (const link of task.agentThreads) {
    const key = agentWorkspaceKey(link.environmentId, link.threadId);
    byKey.set(key, { kind: "agent", key, link: withLiveTitle(link, liveTitlesByKey?.get(key), "New thread") });
  }
  for (const link of task.canvasBoards) {
    const key = canvasWorkspaceKey(link.boardId);
    byKey.set(key, { kind: "canvas", key, link: withLiveTitle(link, liveTitlesByKey?.get(key), "Board") });
  }
  for (const link of task.terminals ?? []) {
    const key = terminalWorkspaceKey(link.environmentId, link.threadId, link.terminalId);
    byKey.set(key, { kind: "terminal", key, link: withLiveTitle(link, liveTitlesByKey?.get(key), "Terminal") });
  }
}

function buildItemLookup(
  task: TimelineTask,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  liveTitlesByKey?: ReadonlyMap<string, string>,
): Map<string, TaskSidebarItem> {
  const byKey = new Map<string, TaskSidebarItem>();
  addNonTabItems(task, byKey, liveTitlesByKey);
  for (const uid of task.tabUids) {
    const tab = liveTabsByUid.get(uid);
    if (!tab) continue;
    const key = tabWorkspaceKey(uid);
    byKey.set(key, { kind: "tab", key, tab });
  }
  return byKey;
}

function indexGroupMembers(groups: readonly CollectedSplitGroup[]): Map<string, CollectedSplitGroup> {
  const map = new Map<string, CollectedSplitGroup>();
  for (const group of groups) {
    for (const k of group.keys) map.set(k, group);
  }
  return map;
}

function resolvePresentMembers(
  group: CollectedSplitGroup | undefined,
  byKey: ReadonlyMap<string, TaskSidebarItem>,
): TaskSidebarItem[] {
  if (!group) return [];
  const out: TaskSidebarItem[] = [];
  for (const k of group.keys) {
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
  const groupByMember = indexGroupMembers(collectTaskSplitGroups(task));
  const emitted = new Set<string>();
  const entries: TaskSidebarEntry[] = [];
  for (const key of resolveTaskItemOrder(task)) {
    if (emitted.has(key)) continue;
    const item = byKey.get(key);
    if (!item) continue;
    const group = groupByMember.get(key);
    const members = resolvePresentMembers(group, byKey);
    if (members.length >= 2) {
      for (const m of members) emitted.add(m.key);
      entries.push({
        kind: "split-group",
        groupKey: members[0]?.key ?? key,
        ...(group?.layout.label ? { label: group.layout.label } : {}),
        items: members,
      });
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

function withLayouts(
  task: TimelineTask,
  layout: WorkspaceLayout | undefined,
  splitGroups: readonly WorkspaceLayout[] | undefined,
  itemOrder?: readonly string[],
): TimelineTask {
  const { layout: _l, splitGroups: _g, itemOrder: _o, ...rest } = task;
  const nextOrder = itemOrder ?? task.itemOrder;
  return {
    ...rest,
    ...(layout ? { layout } : {}),
    ...(splitGroups && splitGroups.length > 0 ? { splitGroups } : {}),
    ...(nextOrder && nextOrder.length > 0 ? { itemOrder: nextOrder } : {}),
  };
}

/** Separate a split group back into independent items (collapsing `task.layout` to its focused pane if active). */
export function unsplitTaskGroup(task: TimelineTask, memberKey: string): TimelineTask {
  const prevGroups = task.splitGroups ?? [];
  const nextGroups = prevGroups.filter((g) => !layoutContainsKey(g, memberKey));
  const nextLayout = collapseLayoutIfContaining(task.layout, memberKey);
  if (nextGroups.length === prevGroups.length && nextLayout === task.layout) return task;
  return withLayouts(task, nextLayout, nextGroups);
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
  const groups = collectTaskSplitGroups(task).map((g) => g.keys);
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

/**
 * Unified 2-level outline placement for pointer drag-and-drop:
 * - `root`: place at depth 1 (pulling a single split member out of its split, or moving a whole split group).
 * - `into-split`: insert or reorder a single item inside a target split view (appending on header drop,
 *   or inserting before/after a specific member leaf).
 */
export function placeItemInTask(
  task: TimelineTask,
  dragKey: string,
  dragSurface: PaneSurface,
  placement: TaskDropPlacement,
  dragWholeGroup = false,
): TimelineTask {
  if (placement.kind === "root") {
    if (dragWholeGroup) return reorderTaskItem(task, dragKey, placement.targetKey, placement.position);
    const sourceGroup = collectTaskSplitGroups(task).find((g) => g.keys.includes(dragKey));
    if (!sourceGroup) return reorderTaskItem(task, dragKey, placement.targetKey, placement.position);
    const remainingAnchor =
      placement.targetKey === dragKey
        ? (sourceGroup.keys.find((k) => k !== dragKey) ?? placement.targetKey)
        : placement.targetKey;
    const popped = removeItemFromSplitGroup(task, dragKey, placement.position);
    return reorderTaskItem(popped, dragKey, remainingAnchor, placement.position);
  }

  if (dragWholeGroup) return task;
  const groups = collectTaskSplitGroups(task);
  const initialTarget = groups.find((g) => g.keys.includes(placement.groupKey));
  if (!initialTarget) return task;
  if (placement.memberKey && placement.memberKey === dragKey) return task;

  const sourceGroup = groups.find((g) => g.keys.includes(dragKey));
  const baseTask =
    sourceGroup && sourceGroup.layout !== initialTarget.layout ? removeItemFromSplitGroup(task, dragKey) : task;
  const targetGroup = collectTaskSplitGroups(baseTask).find((g) => g.keys.includes(placement.groupKey));
  if (!targetGroup) return baseTask;

  const leaves = listLeaves(targetGroup.layout.root);
  const targetLeaf = placement.memberKey
    ? leaves.find((l) => paneSurfaceKey(l.surface) === placement.memberKey)
    : leaves.at(-1);
  if (!targetLeaf || paneSurfaceKey(targetLeaf.surface) === dragKey) return baseTask;

  const side: "before" | "after" = placement.memberKey ? (placement.position ?? "after") : "after";
  const nextSplit = moveOrInsertInLayout(targetGroup.layout, dragSurface, targetLeaf.id, "row", side);
  if (nextSplit === targetGroup.layout) return baseTask;

  const touchesActive =
    baseTask.layout === targetGroup.layout ||
    layoutContainsKey(baseTask.layout, placement.groupKey) ||
    layoutContainsKey(baseTask.layout, dragKey);
  const nextLayout = touchesActive ? nextSplit : baseTask.layout;
  const nextGroups = upsertSplitGroup(baseTask.splitGroups ?? [], nextSplit);

  const anchorKeys = placement.memberKey ? [placement.memberKey] : targetGroup.keys.filter((k) => k !== dragKey);
  const order = resolveTaskItemOrder(baseTask).filter((k) => k !== dragKey);
  const insertAt = computeInsertIndex(order, anchorKeys, side);
  const nextOrder =
    insertAt >= 0 ? [...order.slice(0, insertAt), dragKey, ...order.slice(insertAt)] : [...order, dragKey];
  return withLayouts(baseTask, nextLayout, nextGroups, nextOrder);
}

/**
 * Outliner `Tab` / `>>` on a depth-1 item: join the preceding sibling into a split view
 * (wrapping a plain sibling + this item, or appending this item into a preceding split group).
 */
export function joinItemWithSiblingAbove(
  task: TimelineTask,
  itemKey: string,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
): { readonly task: TimelineTask; readonly changed: boolean } {
  const entries = buildTaskSidebarEntries(task, liveTabsByUid);
  const idx = entries.findIndex((e) => e.kind === "single" && e.item.key === itemKey);
  if (idx <= 0) return { task, changed: false };
  const cur = entries[idx];
  const prev = entries[idx - 1];
  if (cur?.kind !== "single" || !prev) return { task, changed: false };

  const curSurface = sidebarItemSurface(cur.item);
  let nextSplit: WorkspaceLayout;
  let anchorKeys: readonly string[];

  if (prev.kind === "single") {
    const base = singlePaneLayout(sidebarItemSurface(prev.item));
    nextSplit = splitPane(base, base.focusedPaneId, "row", curSurface);
    anchorKeys = [prev.item.key];
  } else {
    const existingLayout = collectTaskSplitGroups(task).find((g) => g.keys.includes(prev.groupKey))?.layout;
    if (!existingLayout) return { task, changed: false };
    const leaves = listLeaves(existingLayout.root);
    const tail = leaves.at(-1);
    if (!tail) return { task, changed: false };
    nextSplit = splitPane(existingLayout, tail.id, "row", curSurface);
    anchorKeys = prev.items.map((m) => m.key);
  }

  const touchesActive =
    layoutContainsKey(task.layout, itemKey) || anchorKeys.some((k) => layoutContainsKey(task.layout, k));
  const nextLayout = touchesActive ? nextSplit : task.layout;
  const nextGroups = upsertSplitGroup(task.splitGroups ?? [], nextSplit);
  const order = resolveTaskItemOrder(task).filter((k) => k !== itemKey);
  const insertAt = computeInsertIndex(order, anchorKeys, "after");
  const nextOrder =
    insertAt >= 0 ? [...order.slice(0, insertAt), itemKey, ...order.slice(insertAt)] : [...order, itemKey];
  return { task: withLayouts(task, nextLayout, nextGroups, nextOrder), changed: true };
}

/**
 * Outliner `S-Tab` / `<<` on a depth-2 split member (or `J`/`K` popping out of a split edge):
 * remove `itemKey` from its split view and place it right before or after the remaining members.
 * Automatically dissolves the split if only one member remains.
 */
export function removeItemFromSplitGroup(
  task: TimelineTask,
  itemKey: string,
  place: "before" | "after" = "after",
): TimelineTask {
  const group = collectTaskSplitGroups(task).find((g) => g.keys.includes(itemKey));
  if (!group) return task;
  const remainingMembers = group.keys.filter((k) => k !== itemKey);

  const nextLayout =
    task.layout && listLeaves(task.layout.root).length > 1 && layoutContainsKey(task.layout, itemKey)
      ? removeSurfaceFromLayout(task.layout, itemKey)
      : task.layout;
  const nextGroups = (task.splitGroups ?? [])
    .map((g) => (layoutContainsKey(g, itemKey) ? removeSurfaceFromLayout(g, itemKey) : g))
    .filter((g): g is WorkspaceLayout => g !== undefined && listLeaves(g.root).length > 1);

  const order = resolveTaskItemOrder(task).filter((k) => k !== itemKey);
  const insertAt = computeInsertIndex(order, remainingMembers, place);
  const nextOrder =
    insertAt >= 0 ? [...order.slice(0, insertAt), itemKey, ...order.slice(insertAt)] : [...order, itemKey];
  return withLayouts(task, nextLayout, nextGroups, nextOrder);
}

/** Rename a split view (`r`/`i` on a Split view header); empty string clears back to default "Split view". */
export function renameSplitGroupInTask(task: TimelineTask, groupKey: string, label: string): TimelineTask {
  const relabel = (layout: WorkspaceLayout | undefined): WorkspaceLayout | undefined =>
    layout && listLeaves(layout.root).length > 1 && layoutContainsKey(layout, groupKey)
      ? setLayoutLabel(layout, label)
      : layout;
  const nextLayout = relabel(task.layout);
  const prevGroups = task.splitGroups ?? [];
  const nextGroups = prevGroups.map((g) => relabel(g) ?? g);
  const groupsChanged = nextGroups.some((g, i) => g !== prevGroups[i]);
  if (nextLayout === task.layout && !groupsChanged) return task;
  return withLayouts(task, nextLayout, nextGroups);
}

/** Restore/focus a split view as `task.layout` (`Enter` on a Split view header). */
export function focusSplitGroupInTask(task: TimelineTask, groupKey: string): TimelineTask {
  const match = collectTaskSplitGroups(task).find((g) => g.keys.includes(groupKey));
  if (!match || match.layout === task.layout) return task;
  const saved = task.layout ? upsertSplitGroup(task.splitGroups ?? [], task.layout) : (task.splitGroups ?? []);
  return withLayouts(task, match.layout, upsertSplitGroup(saved, match.layout));
}

function swapKeysInOrder(order: readonly string[], keyA: string, keyB: string): string[] {
  const idxA = order.indexOf(keyA);
  const idxB = order.indexOf(keyB);
  if (idxA < 0 || idxB < 0) return [...order];
  const copy = [...order];
  copy[idxA] = keyB;
  copy[idxB] = keyA;
  return copy;
}

/**
 * Step `itemKey` up (`-1`) or down (`+1`) for vim `J`/`K`:
 * - Inside a split view (`memberMode = true`): swaps with adjacent sibling leaf, or pops out past edge.
 * - At task top level (`memberMode = false`): reorders single item or whole split group, returning
 *   `crossedTaskEdge: true` when past the first/last entry so the caller can cross into the adjacent task.
 */
export function stepItemInTask(
  task: TimelineTask,
  targetKey: string,
  delta: -1 | 1,
  liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>,
  asSplitMember: boolean,
): { readonly task: TimelineTask; readonly crossedTaskEdge: boolean } {
  const entries = buildTaskSidebarEntries(task, liveTabsByUid);
  if (asSplitMember) {
    const group = entries.find(
      (e): e is Extract<TaskSidebarEntry, { kind: "split-group" }> =>
        e.kind === "split-group" && e.items.some((m) => m.key === targetKey),
    );
    if (!group) return { task, crossedTaskEdge: false };
    const idx = group.items.findIndex((m) => m.key === targetKey);
    const swapItem = group.items[idx + delta];
    if (!swapItem) {
      return {
        task: removeItemFromSplitGroup(task, targetKey, delta === -1 ? "before" : "after"),
        crossedTaskEdge: false,
      };
    }
    const swapLayout = (l: WorkspaceLayout | undefined): WorkspaceLayout | undefined =>
      l && layoutContainsKey(l, targetKey) ? (swapAdjacentLeaves(l, targetKey, delta) ?? l) : l;
    const nextLayout = swapLayout(task.layout);
    const nextGroups = (task.splitGroups ?? []).map((g) => swapLayout(g) ?? g);
    const nextOrder = swapKeysInOrder(resolveTaskItemOrder(task), targetKey, swapItem.key);
    return { task: withLayouts(task, nextLayout, nextGroups, nextOrder), crossedTaskEdge: false };
  }

  const idx = entries.findIndex((e) => (e.kind === "single" ? e.item.key === targetKey : e.groupKey === targetKey));
  if (idx < 0) return { task, crossedTaskEdge: false };
  const targetEntry = entries[idx + delta];
  if (!targetEntry) return { task, crossedTaskEdge: true };
  const anchorKey = targetEntry.kind === "single" ? targetEntry.item.key : targetEntry.groupKey;
  return {
    task: reorderTaskItem(task, targetKey, anchorKey, delta === -1 ? "before" : "after"),
    crossedTaskEdge: false,
  };
}
