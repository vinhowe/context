// Pure Chrome-style split-group state transitions and closed-tab fallbacks for workspace tasks.
// Plain-clicking another item switches cleanly to it (or restores its saved split group) without
// overwriting one half of an active split; closing a tab collapses a split or falls back to the
// task's next live item instead of stranding the user on an empty picker.
import {
  closePane,
  focusPane,
  listLeaves,
  openSurfaceInLayout,
  paneSurfaceKey,
  setPaneSurface,
  singlePaneLayout,
} from "./layout";
import { agentLinkKey, terminalLinkKey, type PaneSurface, type TimelineTask, type WorkspaceLayout } from "./types";

export interface SplitTransitionResult {
  readonly layout: WorkspaceLayout;
  readonly splitGroups: readonly WorkspaceLayout[];
}

function concreteSurfaceKeys(layout: WorkspaceLayout): Set<string> {
  const keys = new Set<string>();
  for (const leaf of listLeaves(layout.root)) {
    const key = paneSurfaceKey(leaf.surface);
    if (key) keys.add(key);
  }
  return keys;
}

function stripPickerLeaves(layout: WorkspaceLayout): WorkspaceLayout | null {
  let next: WorkspaceLayout | null = layout;
  for (const leaf of listLeaves(layout.root)) {
    if (leaf.surface.kind !== "picker") continue;
    if (!next) return null;
    next = closePane(next, leaf.id);
  }
  return next && listLeaves(next.root).length > 1 ? next : null;
}

function overlaps(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const key of a) {
    if (b.has(key)) return true;
  }
  return false;
}

export function upsertSplitGroup(
  groups: readonly WorkspaceLayout[],
  layout: WorkspaceLayout,
): readonly WorkspaceLayout[] {
  const clean = stripPickerLeaves(layout);
  if (!clean) return groups;
  const keys = concreteSurfaceKeys(clean);
  if (keys.size < 2) return groups;
  return [clean, ...groups.filter((g) => !overlaps(concreteSurfaceKeys(g), keys))];
}

function dropGroupsOverlapping(
  groups: readonly WorkspaceLayout[],
  keys: ReadonlySet<string>,
): readonly WorkspaceLayout[] {
  if (keys.size === 0) return groups;
  return groups.filter((g) => !overlaps(concreteSurfaceKeys(g), keys));
}

function findLeafByKey(layout: WorkspaceLayout, key: string) {
  return listLeaves(layout.root).find((l) => paneSurfaceKey(l.surface) === key) ?? null;
}

function restoreGroupForSurface(groups: readonly WorkspaceLayout[], key: string | null): WorkspaceLayout | null {
  if (!key) return null;
  for (const group of groups) {
    const leaf = findLeafByKey(group, key);
    if (leaf) return focusPane(group, leaf.id);
  }
  return null;
}

/**
 * Chrome-style open:
 * - Already visible in `current`: focus that pane.
 * - Explicit split (`split-right` / `split-down`): split focused pane (or fill focused picker) and record group.
 * - Plain open (`focus-or-replace`): save current split group (if >1 concrete panes), then restore `surface`'s
 *   saved split group (if any) or switch to a clean single pane `[surface]`.
 */
export function openSurfaceChromeStyle(
  current: WorkspaceLayout | undefined,
  groups: readonly WorkspaceLayout[],
  surface: PaneSurface,
  mode: "focus-or-replace" | "split-right" | "split-down" = "focus-or-replace",
): SplitTransitionResult {
  const key = paneSurfaceKey(surface);
  const existing = current && key ? findLeafByKey(current, key) : null;
  if (current && existing) {
    const focused = focusPane(current, existing.id);
    return { layout: focused, splitGroups: upsertSplitGroup(groups, focused) };
  }
  if (mode === "split-right" || mode === "split-down") {
    const next = openSurfaceInLayout(current, surface, mode);
    return { layout: next, splitGroups: upsertSplitGroup(groups, next) };
  }
  const savedGroups = current ? upsertSplitGroup(groups, current) : groups;
  const restored = restoreGroupForSurface(savedGroups, key);
  return { layout: restored ?? singlePaneLayout(surface), splitGroups: savedGroups };
}

export function replacePaneAndSyncGroups(
  current: WorkspaceLayout | undefined,
  groups: readonly WorkspaceLayout[],
  paneId: string,
  surface: PaneSurface,
): SplitTransitionResult {
  if (!current) return { layout: singlePaneLayout(surface), splitGroups: groups };
  const oldKeys = concreteSurfaceKeys(current);
  const next = setPaneSurface(current, paneId, surface);
  const pruned = dropGroupsOverlapping(groups, oldKeys);
  return { layout: next, splitGroups: upsertSplitGroup(pruned, next) };
}

export function closePaneAndSyncGroups(
  current: WorkspaceLayout,
  groups: readonly WorkspaceLayout[],
  paneId: string,
): SplitTransitionResult | null {
  const oldKeys = concreteSurfaceKeys(current);
  const next = closePane(current, paneId);
  if (!next) return null;
  const pruned = dropGroupsOverlapping(groups, oldKeys);
  return { layout: next, splitGroups: upsertSplitGroup(pruned, next) };
}

function terminalSurfaceOf(match: NonNullable<TimelineTask["terminals"]>[number]): PaneSurface {
  return {
    kind: "terminal",
    environmentId: match.environmentId,
    threadId: match.threadId,
    terminalId: match.terminalId,
    ...(match.cwd ? { cwd: match.cwd } : {}),
  };
}

type MruKeyResolver = (task: TimelineTask, rest: string, liveTabUids?: ReadonlySet<string>) => PaneSurface | null;

const MRU_KEY_RESOLVERS: Readonly<Record<string, MruKeyResolver>> = {
  tab: (task, uid, liveTabUids) =>
    task.tabUids.includes(uid) && (!liveTabUids || liveTabUids.has(uid)) ? { kind: "browser", tabUid: uid } : null,
  agent: (task, ref) => {
    const match = task.agentThreads.find((a) => agentLinkKey(a.environmentId, a.threadId) === ref);
    return match ? { kind: "agent", environmentId: match.environmentId, threadId: match.threadId } : null;
  },
  outliner: (task, id) =>
    task.outlinerThreads.some((o) => o.threadId === id) ? { kind: "outliner", threadId: id } : null,
  canvas: (task, id) => (task.canvasBoards.some((c) => c.boardId === id) ? { kind: "canvas", boardId: id } : null),
  terminal: (task, ref) => {
    const match = (task.terminals ?? []).find(
      (t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === ref,
    );
    return match ? terminalSurfaceOf(match) : null;
  },
};

function surfaceFromMruKey(
  task: TimelineTask,
  key: string,
  excludedKey?: string,
  liveTabUids?: ReadonlySet<string>,
): PaneSurface | null {
  if (excludedKey && key === excludedKey) return null;
  const sep = key.indexOf(":");
  if (sep < 0) return null;
  return MRU_KEY_RESOLVERS[key.slice(0, sep)]?.(task, key.slice(sep + 1), liveTabUids) ?? null;
}

/** Collapse or replace any dead browser panes in `layout` when tabs close, returning the updated layout. */
export function reconcileClosedBrowserPanes(
  layout: WorkspaceLayout,
  liveTabUids: ReadonlySet<string>,
  fallbackFor: (deadUid: string) => PaneSurface,
): WorkspaceLayout {
  let next = layout;
  for (const leaf of listLeaves(layout.root)) {
    if (leaf.surface.kind !== "browser" || liveTabUids.has(leaf.surface.tabUid)) continue;
    const closed = closePane(next, leaf.id);
    if (closed) next = closed;
    else next = setPaneSurface(next, leaf.id, fallbackFor(leaf.surface.tabUid));
  }
  return next;
}

function firstLinkedFallbackSurface(
  task: TimelineTask,
  excludedKey?: string,
  liveTabUids?: ReadonlySet<string>,
): PaneSurface {
  const nextTab = task.tabUids.find((u) => `tab:${u}` !== excludedKey && (!liveTabUids || liveTabUids.has(u)));
  if (nextTab) return { kind: "browser", tabUid: nextTab };
  const agent = task.agentThreads.find((a) => `agent:${agentLinkKey(a.environmentId, a.threadId)}` !== excludedKey);
  if (agent) return { kind: "agent", environmentId: agent.environmentId, threadId: agent.threadId };
  const outliner = task.outlinerThreads.find((o) => `outliner:${o.threadId}` !== excludedKey);
  if (outliner) return { kind: "outliner", threadId: outliner.threadId };
  const canvas = task.canvasBoards.find((c) => `canvas:${c.boardId}` !== excludedKey);
  if (canvas) return { kind: "canvas", boardId: canvas.boardId };
  const terminal = (task.terminals ?? []).find(
    (t) => `terminal:${terminalLinkKey(t.environmentId, t.threadId, t.terminalId)}` !== excludedKey,
  );
  return terminal ? terminalSurfaceOf(terminal) : { kind: "picker" };
}

/** Pick the best remaining live surface in `task` after closing `excludedKey` (MRU first, then any linked item). */
function fallbackSurfaceAfterClose(
  task: TimelineTask,
  excludedKey?: string,
  liveTabUids?: ReadonlySet<string>,
): PaneSurface {
  for (const key of task.itemMru ?? []) {
    const found = surfaceFromMruKey(task, key, excludedKey, liveTabUids);
    if (found) return found;
  }
  return firstLinkedFallbackSurface(task, excludedKey, liveTabUids);
}

/** Pick the best remaining live surface in `task` after closing browser tab `closedUid`. */
export function fallbackSurfaceAfterTabClose(task: TimelineTask, closedUid: string): PaneSurface {
  return fallbackSurfaceAfterClose(task, `tab:${closedUid}`);
}

function cleanSplitGroupForFallback(
  group: WorkspaceLayout,
  excludedKey?: string,
  liveTabUids?: ReadonlySet<string>,
): WorkspaceLayout | null {
  let next: WorkspaceLayout | null = group;
  for (const leaf of listLeaves(group.root)) {
    const key = paneSurfaceKey(leaf.surface);
    const deadBrowser =
      leaf.surface.kind === "browser" && liveTabUids !== undefined && !liveTabUids.has(leaf.surface.tabUid);
    if ((excludedKey && key === excludedKey) || deadBrowser) {
      if (!next) return null;
      next = closePane(next, leaf.id);
    }
  }
  return next && listLeaves(next.root).length > 1 ? next : null;
}

/**
 * Pick the full fallback layout in `task` after closing its active item: restores the most recent
 * remaining item (and its saved split group, matching Option+Tab), or falls back to the new-tab
 * picker only when `task` has no remaining open items.
 */
export function fallbackLayoutForTask(
  task: TimelineTask,
  excludedKey?: string,
  liveTabUids?: ReadonlySet<string>,
): WorkspaceLayout {
  const surface = fallbackSurfaceAfterClose(task, excludedKey, liveTabUids);
  if (surface.kind === "picker") return singlePaneLayout(surface);
  const targetKey = paneSurfaceKey(surface);
  const groups = (task.splitGroups ?? [])
    .map((g) => cleanSplitGroupForFallback(g, excludedKey, liveTabUids))
    .filter((g): g is WorkspaceLayout => g !== null);
  return restoreGroupForSurface(groups, targetKey) ?? singlePaneLayout(surface);
}

/** Collapse dead browser panes from a task's layout + splitGroups, restoring the MRU item/split if emptied. */
export function reconcileTaskClosedBrowserLayout(
  task: TimelineTask,
  liveTabUids: ReadonlySet<string>,
): SplitTransitionResult | null {
  const current = task.layout;
  if (!current) return null;
  let nextLayout: WorkspaceLayout | null = current;
  let changed = false;
  for (const leaf of listLeaves(current.root)) {
    if (leaf.surface.kind !== "browser" || liveTabUids.has(leaf.surface.tabUid)) continue;
    changed = true;
    nextLayout = nextLayout ? closePane(nextLayout, leaf.id) : null;
  }
  const origGroups = task.splitGroups ?? [];
  const nextGroups = origGroups
    .map((g) => cleanSplitGroupForFallback(g, undefined, liveTabUids))
    .filter((g): g is WorkspaceLayout => g !== null);
  const groupsChanged = nextGroups.length !== origGroups.length || nextGroups.some((g, i) => g !== origGroups[i]);
  if (!changed && !groupsChanged) return null;
  return {
    layout: nextLayout ?? fallbackLayoutForTask({ ...task, splitGroups: nextGroups }, undefined, liveTabUids),
    splitGroups: nextGroups,
  };
}
