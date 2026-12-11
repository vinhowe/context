// Single authoritative workspace isolation & routing invariants:
// every task's split layout may only display surfaces linked to that task (or a picker),
// Unassigned layout may only display browser tabs not owned by any task,
// and opening an item owned by another workspace switches there unless explicitly split.
import { closePane, listLeaves } from "./layout";
import {
  agentLinkKey,
  terminalLinkKey,
  type PaneSurface,
  type TaskCardEntry,
  type TimelineState,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";
import { orderTasksMru } from "./workspace";

export type SurfaceRouteDecision =
  { readonly kind: "current" } | { readonly kind: "switch"; readonly taskId: string | null };

export function isBarePickerLayout(layout: WorkspaceLayout | undefined): boolean {
  return !layout || (layout.root.kind === "leaf" && layout.root.surface.kind === "picker");
}

export function isSurfaceAllowedInTask(task: TimelineTask, surface: PaneSurface): boolean {
  if (surface.kind === "picker") return true;
  if (surface.kind === "browser") return task.tabUids.includes(surface.tabUid);
  if (surface.kind === "agent") {
    const key = agentLinkKey(surface.environmentId, surface.threadId);
    return task.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key);
  }
  if (surface.kind === "canvas") return task.canvasBoards.some((c) => c.boardId === surface.boardId);
  if (surface.kind === "terminal") {
    const key = terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId);
    return (task.terminals ?? []).some((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === key);
  }
  return task.outlinerThreads.some((o) => o.threadId === surface.threadId);
}

function preferredOwnerTaskId(state: TimelineState, owners: readonly TimelineTask[]): string | null {
  const ownerIds = new Set(owners.map((t) => t.id));
  const preferred = orderTasksMru(state).find((t) => ownerIds.has(t.id)) ?? owners[0];
  return preferred?.id ?? null;
}

/**
 * Determine which workspace should handle a plain (non-split) open of `surface`:
 * - If `explicitWorkspaceId` is given (e.g. clicking inside a specific task card or Unassigned), switch there.
 * - Otherwise (Cmd+T / All sidebar): stay if the active task owns it; switch to the most-recent owning task
 *   if another task owns it; switch to Unassigned for an unassigned browser tab; stay in current workspace for
 *   brand-new / unowned non-browser surfaces.
 */
export function resolveTargetWorkspaceForSurface(
  state: TimelineState,
  surface: PaneSurface,
  explicitWorkspaceId?: string | null,
): SurfaceRouteDecision {
  if (explicitWorkspaceId !== undefined) {
    return explicitWorkspaceId === state.activeTaskId
      ? { kind: "current" }
      : { kind: "switch", taskId: explicitWorkspaceId };
  }
  if (surface.kind === "picker") return { kind: "current" };
  const owners = state.tasks.filter((task) => isSurfaceAllowedInTask(task, surface));
  if (owners.some((t) => t.id === state.activeTaskId)) return { kind: "current" };
  if (owners.length > 0) {
    const ownerId = preferredOwnerTaskId(state, owners);
    return ownerId ? { kind: "switch", taskId: ownerId } : { kind: "current" };
  }
  return surface.kind === "browser" && state.activeTaskId !== null
    ? { kind: "switch", taskId: null }
    : { kind: "current" };
}

/** Build one card per task ordered by explicit `taskOrder` (when set) or recency (active task pinned first). */
export function buildTaskCardEntries(state: TimelineState, now: number): readonly TaskCardEntry[] {
  const durationByTask = new Map<string, number>();
  for (const session of state.sessions) {
    const end = session.endAt ?? now;
    const ms = Math.max(0, end - session.startAt);
    durationByTask.set(session.taskId, (durationByTask.get(session.taskId) ?? 0) + ms);
  }
  const mru = orderTasksMru(state);
  let ordered: readonly TimelineTask[] = mru;
  if (state.taskOrder && state.taskOrder.length > 0) {
    const byId = new Map(mru.map((t) => [t.id, t]));
    const out: TimelineTask[] = [];
    const seen = new Set<string>();
    for (const id of state.taskOrder) {
      const task = byId.get(id);
      if (task && !seen.has(id)) {
        seen.add(id);
        out.push(task);
      }
    }
    for (const task of mru) {
      if (!seen.has(task.id)) out.push(task);
    }
    ordered = out;
  }
  return ordered.map((task) => ({
    task,
    active: task.id === state.activeTaskId,
    durationMs: durationByTask.get(task.id) ?? 0,
  }));
}

function isTabOwnedByAnyTask(state: TimelineState, tabUid: string): boolean {
  return state.tasks.some((t) => t.tabUids.includes(tabUid));
}

export function isTabAllowedInActiveWorkspace(state: TimelineState, tabUid: string): boolean {
  if (state.activeTaskId) {
    const task = state.tasks.find((t) => t.id === state.activeTaskId);
    return task ? task.tabUids.includes(tabUid) : false;
  }
  return !isTabOwnedByAnyTask(state, tabUid);
}

/** Strip any leaf whose surface fails `allow`, collapsing splits; returns undefined if every leaf was stripped. */
function filterLayoutSurfaces(
  layout: WorkspaceLayout | undefined,
  allow: (surface: PaneSurface) => boolean,
): WorkspaceLayout | undefined {
  if (!layout) return undefined;
  const disallowed = listLeaves(layout.root).filter((leaf) => !allow(leaf.surface));
  if (disallowed.length === 0) return layout;
  let next: WorkspaceLayout | null = layout;
  for (const leaf of disallowed) {
    if (!next) return undefined;
    next = closePane(next, leaf.id);
  }
  return next ?? undefined;
}

function sanitizeSplitGroups(
  task: TimelineTask,
  groups: readonly WorkspaceLayout[] | undefined,
): readonly WorkspaceLayout[] | undefined {
  if (!groups || groups.length === 0) return groups;
  let changed = false;
  const next: WorkspaceLayout[] = [];
  for (const group of groups) {
    const clean = filterLayoutSurfaces(group, (surface) => isSurfaceAllowedInTask(task, surface));
    if (clean !== group) changed = true;
    if (clean && listLeaves(clean.root).length > 1) next.push(clean);
    else if (clean !== undefined) changed = true;
  }
  if (!changed) return groups;
  return next.length > 0 ? next : undefined;
}

function sanitizeTask(task: TimelineTask): TimelineTask {
  const nextLayout = task.layout
    ? filterLayoutSurfaces(task.layout, (surface) => isSurfaceAllowedInTask(task, surface))
    : undefined;
  const nextGroups = sanitizeSplitGroups(task, task.splitGroups);
  if (nextLayout === task.layout && nextGroups === task.splitGroups) return task;
  const { layout: _l, splitGroups: _g, ...rest } = task;
  return {
    ...rest,
    ...(nextLayout ? { layout: nextLayout } : {}),
    ...(nextGroups ? { splitGroups: nextGroups } : {}),
  };
}

/** Enforce task and Unassigned layout ownership across the entire TimelineState (zero-copy when already clean). */
export function sanitizeTimelineState(state: TimelineState): TimelineState {
  const tasks = state.tasks.map(sanitizeTask);
  const tasksChanged = tasks.some((task, i) => task !== state.tasks[i]);
  const nextUnassigned = filterLayoutSurfaces(
    state.unassignedLayout,
    (surface) => surface.kind !== "browser" || !isTabOwnedByAnyTask(state, surface.tabUid),
  );
  const unassignedChanged = nextUnassigned !== state.unassignedLayout;
  if (!tasksChanged && !unassignedChanged) return state;
  const { unassignedLayout: _removed, ...base } = state;
  return {
    ...base,
    tasks: tasksChanged ? tasks : state.tasks,
    ...(nextUnassigned ? { unassignedLayout: nextUnassigned } : {}),
  };
}

function preferredTabForTask(task: TimelineTask, liveSet: ReadonlySet<string>): string | null {
  for (const key of task.itemMru ?? []) {
    if (!key.startsWith("tab:")) continue;
    const uid = key.slice(4);
    if (liveSet.has(uid) && task.tabUids.includes(uid)) return uid;
  }
  return task.tabUids.find((uid) => liveSet.has(uid)) ?? null;
}

/** Pick the best live browser tab owned by the active workspace (never a foreign task's tab). */
export function preferredBrowserTabForActiveWorkspace(
  state: TimelineState,
  liveTabUids: readonly string[],
  activeTabUid: string | null,
): string | null {
  const liveSet = new Set(liveTabUids);
  if (activeTabUid && liveSet.has(activeTabUid) && isTabAllowedInActiveWorkspace(state, activeTabUid)) {
    return activeTabUid;
  }
  if (state.activeTaskId) {
    const task = state.tasks.find((t) => t.id === state.activeTaskId);
    return task ? preferredTabForTask(task, liveSet) : null;
  }
  return liveTabUids.find((uid) => !isTabOwnedByAnyTask(state, uid)) ?? null;
}

/** Only allow a browser close-tab fallback `nextUid` if it belongs to the currently active workspace. */
export function resolveClosedTabReplacement(state: TimelineState, nextUid: string | null): string | null {
  if (nextUid === null) return null;
  return isTabAllowedInActiveWorkspace(state, nextUid) ? nextUid : null;
}
