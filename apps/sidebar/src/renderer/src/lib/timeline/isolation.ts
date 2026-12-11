// Single authoritative workspace isolation invariants:
// every task's split layout may only display surfaces linked to that task (or a picker),
// and Unassigned layout may only display browser tabs not owned by any task.
import { closePane, listLeaves } from "./layout";
import { agentLinkKey, type PaneSurface, type TimelineState, type TimelineTask, type WorkspaceLayout } from "./types";

export function isSurfaceAllowedInTask(task: TimelineTask, surface: PaneSurface): boolean {
  if (surface.kind === "picker") return true;
  if (surface.kind === "browser") return task.tabUids.includes(surface.tabUid);
  if (surface.kind === "agent") {
    const key = agentLinkKey(surface.environmentId, surface.threadId);
    return task.agentThreads.some((a) => agentLinkKey(a.environmentId, a.threadId) === key);
  }
  if (surface.kind === "canvas") return task.canvasBoards.some((c) => c.boardId === surface.boardId);
  return task.outlinerThreads.some((o) => o.threadId === surface.threadId);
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

function sanitizeTask(task: TimelineTask): TimelineTask {
  if (!task.layout) return task;
  const nextLayout = filterLayoutSurfaces(task.layout, (surface) => isSurfaceAllowedInTask(task, surface));
  if (nextLayout === task.layout) return task;
  if (nextLayout) return { ...task, layout: nextLayout };
  const { layout: _removed, ...rest } = task;
  return rest;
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

/** Only allow a browser close-tab fallback `nextUid` if it belongs to the currently active workspace. */
export function resolveClosedTabReplacement(state: TimelineState, nextUid: string | null): string | null {
  if (nextUid === null) return null;
  return isTabAllowedInActiveWorkspace(state, nextUid) ? nextUid : null;
}
