// Task-level privacy propagation, surface visibility boundary, and Chrome partition mapping.
import type { AgentStatusRollup, AgentThreadStatus } from "@context/agents";
import { BROWSER_PARTITION, taskBrowserPartition } from "$shared/browser-ipc";
import type { Id, Model } from "$shared/model";
import {
  agentLinkKey,
  isTaskBrowserScoped,
  isTaskPrivate,
  terminalLinkKey,
  type TaskBrowserSessionMode,
  type TimelineState,
  type TimelineTask,
} from "./types";

export interface TaskPartitionUpdate {
  readonly taskId: string;
  readonly tabUids: readonly string[];
  readonly partition: string;
}

export interface HiddenPrivateSurfaces {
  readonly tabs: ReadonlySet<string>;
  readonly outliner: ReadonlySet<string>;
  readonly agents: ReadonlySet<string>;
  readonly boards: ReadonlySet<string>;
  readonly terminals: ReadonlySet<string>;
}

/** Partition a task's browser tabs should run in. */
export function partitionForTask(task: TimelineTask | null | undefined): string {
  return task && isTaskBrowserScoped(task) ? taskBrowserPartition(task.id) : BROWSER_PARTITION;
}

/** Case-insensitive exact full-name match used to summon hidden private threads/tasks without fuzzy leaks. */
export function isExactNameMatch(query: string, title: string): boolean {
  const q = query.trim().toLowerCase();
  return q.length > 0 && q === title.trim().toLowerCase();
}

/** Mirror Outliner thread privacy onto linked TimelineTasks (fail-closed to scoped browser session on transition).
 *  Never clears a cached `private: true` flag until `allowClear` is true and every linked thread is loaded in `model`. */
export function syncTaskPrivacyFromModel(
  state: TimelineState,
  model: Model,
  opts: { readonly allowClear?: boolean } = {},
): { readonly state: TimelineState; readonly partitionUpdates: readonly TaskPartitionUpdate[] } {
  const scope = model.privacy.scope(model);
  const allowClear = opts.allowClear !== false;
  let changed = false;
  const partitionUpdates: TaskPartitionUpdate[] = [];

  const nextTasks: TimelineTask[] = [];
  for (const task of state.tasks) {
    const privateThread = task.outlinerThreads.find((o) => scope.has(o.threadId));
    const derivedPrivate = privateThread !== undefined;
    if (!derivedPrivate && isTaskPrivate(task)) {
      const canClear =
        allowClear && model.entries.size > 0 && task.outlinerThreads.every((o) => model.get(o.threadId) !== undefined);
      if (!canClear) {
        nextTasks.push(task);
        continue;
      }
    }
    const nextPrivate = derivedPrivate ? true : undefined;
    const nextLabel = privateThread ? model.privacy.genericLabel(model, privateThread.threadId) : undefined;
    const transitionedPrivate = derivedPrivate && !isTaskPrivate(task);
    const nextSession: TaskBrowserSessionMode | undefined =
      transitionedPrivate && task.browserSession === undefined ? "scoped" : task.browserSession;

    if (task.private === nextPrivate && task.privateLabel === nextLabel && task.browserSession === nextSession) {
      nextTasks.push(task);
      continue;
    }
    changed = true;
    if (transitionedPrivate && nextSession === "scoped" && task.tabUids.length > 0) {
      partitionUpdates.push({
        taskId: task.id,
        tabUids: task.tabUids,
        partition: taskBrowserPartition(task.id),
      });
    }
    const { private: _p, privateLabel: _l, browserSession: _s, ...rest } = task;
    nextTasks.push({
      ...rest,
      ...(nextPrivate ? { private: true } : {}),
      ...(nextLabel ? { privateLabel: nextLabel } : {}),
      ...(nextSession ? { browserSession: nextSession } : {}),
    });
  }

  if (!changed) return { state, partitionUpdates };
  return { state: { ...state, tasks: nextTasks }, partitionUpdates };
}

/** All tab UIDs currently owned by any private task (used by main to pause history & global Cmd+Shift+T). */
export function privateTabUidsInState(state: TimelineState): readonly string[] {
  const out = new Set<string>();
  for (const task of state.tasks) {
    if (!isTaskPrivate(task)) continue;
    for (const uid of task.tabUids) out.add(uid);
  }
  return [...out];
}

/** Private root thread ids unlocked because the currently active task is private. */
export function activeUnlockedPrivateRoots(state: TimelineState, model: Model): readonly Id[] {
  if (!state.activeTaskId) return [];
  const active = state.tasks.find((t) => t.id === state.activeTaskId);
  if (!active || !isTaskPrivate(active)) return [];
  const scope = model.privacy.scope(model);
  const roots = new Set<Id>();
  for (const link of active.outlinerThreads) {
    if (!scope.has(link.threadId)) continue;
    roots.add(model.privacy.rootOf(model, link.threadId) ?? link.threadId);
  }
  return [...roots];
}

export interface AgentThreadLineageRef {
  readonly environmentId: string;
  readonly threadId: string;
  readonly parentThreadId?: string | null;
  readonly rootThreadId?: string | null;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null;
}

/** Surfaces owned exclusively by inactive private tasks (hidden from public palettes, pickers, and omniboxes). */
export function hiddenSurfacesForInactivePrivateTasks(
  state: TimelineState,
  liveThreads?: readonly AgentThreadLineageRef[],
): HiddenPrivateSurfaces {
  const visibleTabs = new Set<string>();
  const visibleOutliner = new Set<string>();
  const visibleAgents = new Set<string>();
  const visibleBoards = new Set<string>();
  const visibleTerminals = new Set<string>();

  const hiddenTabs = new Set<string>();
  const hiddenOutliner = new Set<string>();
  const hiddenAgents = new Set<string>();
  const hiddenBoards = new Set<string>();
  const hiddenTerminals = new Set<string>();

  for (const task of state.tasks) {
    const inactivePrivate = isTaskPrivate(task) && task.id !== state.activeTaskId;
    const tSet = inactivePrivate ? hiddenTabs : visibleTabs;
    const oSet = inactivePrivate ? hiddenOutliner : visibleOutliner;
    const aSet = inactivePrivate ? hiddenAgents : visibleAgents;
    const bSet = inactivePrivate ? hiddenBoards : visibleBoards;
    const termSet = inactivePrivate ? hiddenTerminals : visibleTerminals;

    for (const uid of task.tabUids) tSet.add(uid);
    for (const o of task.outlinerThreads) oSet.add(o.threadId);
    for (const a of task.agentThreads) aSet.add(agentLinkKey(a.environmentId, a.threadId));
    for (const b of task.canvasBoards) bSet.add(b.boardId);
    for (const tm of task.terminals ?? []) termSet.add(terminalLinkKey(tm.environmentId, tm.threadId, tm.terminalId));
  }

  for (const k of visibleTabs) hiddenTabs.delete(k);
  for (const k of visibleOutliner) hiddenOutliner.delete(k);
  for (const k of visibleAgents) hiddenAgents.delete(k);
  for (const k of visibleBoards) hiddenBoards.delete(k);
  for (const k of visibleTerminals) hiddenTerminals.delete(k);

  // Fail-closed lineage closure: any child thread whose ancestor belongs to an inactive private task
  // stays hidden unless explicitly shared with a visible task.
  if (liveThreads && hiddenAgents.size > 0) {
    for (const thread of liveThreads) {
      const key = agentLinkKey(thread.environmentId, thread.threadId);
      if (visibleAgents.has(key) || hiddenAgents.has(key)) continue;
      const delegatedKey = thread.delegatedFrom
        ? agentLinkKey(thread.delegatedFrom.environmentId, thread.delegatedFrom.threadId)
        : null;
      const parentKey = thread.parentThreadId ? agentLinkKey(thread.environmentId, thread.parentThreadId) : null;
      const rootKey = thread.rootThreadId ? agentLinkKey(thread.environmentId, thread.rootThreadId) : null;
      if (
        (delegatedKey && hiddenAgents.has(delegatedKey)) ||
        (parentKey && hiddenAgents.has(parentKey)) ||
        (rootKey && hiddenAgents.has(rootKey))
      ) {
        hiddenAgents.add(key);
      }
    }
  }

  return {
    tabs: hiddenTabs,
    outliner: hiddenOutliner,
    agents: hiddenAgents,
    boards: hiddenBoards,
    terminals: hiddenTerminals,
  };
}

/**
 * Computes per-task agent status rollups (attention > failed > done; quiet while merely working)
 * across both public and private tasks. Inactive private tasks clamp `count` to 1 at this boundary
 * so no thread count, title, or question detail ever leaks past `ContextWindowApp`.
 */
export function buildTaskAgentRollups(
  state: TimelineState,
  statusByKey: ReadonlyMap<string, AgentThreadStatus>,
  rollupStatuses: (statuses: readonly AgentThreadStatus[]) => AgentStatusRollup | null,
): ReadonlyMap<string, AgentStatusRollup> {
  const out = new Map<string, AgentStatusRollup>();
  for (const task of state.tasks) {
    if (task.agentThreads.length === 0) continue;
    const rollup = rollupStatuses(
      task.agentThreads.map((a) => statusByKey.get(agentLinkKey(a.environmentId, a.threadId)) ?? "idle"),
    );
    if (!rollup) continue;
    const hiddenPrivate = isTaskPrivate(task) && task.id !== state.activeTaskId;
    out.set(task.id, hiddenPrivate ? { kind: rollup.kind, count: 1 } : rollup);
  }
  return out;
}
