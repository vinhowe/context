// Task-level privacy propagation, surface visibility boundary, and Chrome partition mapping.
import type { AgentStatusRollup, AgentThreadStatus } from "@context/agents";
import { BROWSER_PARTITION, taskBrowserPartition } from "$shared/browser-ipc";
import type { Id, Model } from "$shared/model";
import {
  agentLinkKey,
  isTaskBrowserScoped,
  isTaskPrivate,
  taskAgentLinks,
  taskOutlinerLinks,
  taskTabUids,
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
    const outliners = taskOutlinerLinks(task);
    const privateThread = outliners.find((o) => scope.has(o.threadId));
    const derivedPrivate = privateThread !== undefined;
    if (!derivedPrivate && isTaskPrivate(task)) {
      const canClear =
        allowClear && model.entries.size > 0 && outliners.every((o) => model.get(o.threadId) !== undefined);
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
    const tabUids = taskTabUids(task);
    if (transitionedPrivate && nextSession === "scoped" && tabUids.length > 0) {
      partitionUpdates.push({
        taskId: task.id,
        tabUids,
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
    for (const uid of taskTabUids(task)) out.add(uid);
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
  for (const link of taskOutlinerLinks(active)) {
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

    for (const item of task.items) {
      if (item.kind === "browser") tSet.add(item.tabUid);
      else if (item.kind === "outliner") oSet.add(item.threadId);
      else if (item.kind === "agent") aSet.add(agentLinkKey(item.environmentId, item.threadId));
      else if (item.kind === "canvas") bSet.add(item.boardId);
      else termSet.add(terminalLinkKey(item.environmentId, item.threadId, item.terminalId));
    }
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

export interface RawWorkspaceCatalog<
  TTab extends { readonly uid: string },
  TSection extends {
    readonly projects: readonly {
      readonly threads: readonly { readonly environmentId: string; readonly threadId: string }[];
      readonly archivedThreads: readonly { readonly environmentId: string; readonly threadId: string }[];
    }[];
  },
  TThread extends AgentThreadLineageRef & {
    readonly key: string;
    readonly status?: AgentThreadStatus | undefined;
  },
  TBoard extends { readonly id: string },
  TTerminal extends {
    readonly environmentId: string;
    readonly threadId: string;
    readonly terminalId: string;
    readonly title: string;
  },
> {
  readonly liveTabs: readonly TTab[];
  readonly agentSections: readonly TSection[];
  readonly agentThreads: readonly TThread[];
  readonly canvasBoards: readonly TBoard[];
  readonly terminals: readonly TTerminal[];
}

export interface VisibleWorkspaceCatalog<TTab, TSection, TThread, TBoard, TTerminal> {
  readonly hiddenSurfaces: HiddenPrivateSurfaces;
  readonly liveTabs: readonly TTab[];
  readonly agentSections: readonly TSection[];
  readonly agentThreads: readonly TThread[];
  readonly canvasBoards: readonly TBoard[];
  readonly terminals: readonly TTerminal[];
  readonly taskAgentRollups: ReadonlyMap<string, AgentStatusRollup>;
}

/**
 * Single fail-closed privacy projection for all live workspace surfaces: strips items owned
 * exclusively by inactive private tasks (including lineage descendants of private agent threads),
 * applies custom terminal titles, and computes count-clamped per-task agent urgency rollups.
 */
export function buildVisibleWorkspaceCatalog<
  TTab extends { readonly uid: string },
  TSection extends {
    readonly projects: readonly {
      readonly threads: readonly { readonly environmentId: string; readonly threadId: string }[];
      readonly archivedThreads: readonly { readonly environmentId: string; readonly threadId: string }[];
    }[];
  },
  TThread extends AgentThreadLineageRef & {
    readonly key: string;
    readonly status?: AgentThreadStatus | undefined;
  },
  TBoard extends { readonly id: string },
  TTerminal extends {
    readonly environmentId: string;
    readonly threadId: string;
    readonly terminalId: string;
    readonly title: string;
  },
>(
  state: TimelineState,
  raw: RawWorkspaceCatalog<TTab, TSection, TThread, TBoard, TTerminal>,
  rollupStatuses: (statuses: readonly AgentThreadStatus[]) => AgentStatusRollup | null,
): VisibleWorkspaceCatalog<TTab, TSection, TThread, TBoard, TTerminal> {
  const hiddenSurfaces = hiddenSurfacesForInactivePrivateTasks(state, raw.agentThreads);
  const taskAgentRollups = buildTaskAgentRollups(
    state,
    new Map(raw.agentThreads.map((t) => [t.key, t.status ?? "idle"])),
    rollupStatuses,
  );
  const liveTabs =
    hiddenSurfaces.tabs.size === 0 ? raw.liveTabs : raw.liveTabs.filter((t) => !hiddenSurfaces.tabs.has(t.uid));
  const agentSections =
    hiddenSurfaces.agents.size === 0
      ? raw.agentSections
      : raw.agentSections.map((machine) => ({
          ...machine,
          projects: machine.projects.map((project) => ({
            ...project,
            threads: project.threads.filter(
              (t) => !hiddenSurfaces.agents.has(agentLinkKey(t.environmentId, t.threadId)),
            ),
            archivedThreads: project.archivedThreads.filter(
              (t) => !hiddenSurfaces.agents.has(agentLinkKey(t.environmentId, t.threadId)),
            ),
          })),
        }));
  const agentThreads =
    hiddenSurfaces.agents.size === 0
      ? raw.agentThreads
      : raw.agentThreads.filter((a) => !hiddenSurfaces.agents.has(agentLinkKey(a.environmentId, a.threadId)));
  const canvasBoards =
    hiddenSurfaces.boards.size === 0
      ? raw.canvasBoards
      : raw.canvasBoards.filter((b) => !hiddenSurfaces.boards.has(b.id));
  const visibleTerminals =
    hiddenSurfaces.terminals.size === 0
      ? raw.terminals
      : raw.terminals.filter(
          (t) => !hiddenSurfaces.terminals.has(terminalLinkKey(t.environmentId, t.threadId, t.terminalId)),
        );
  const customTitles = state.terminalTitles;
  const terminals = !customTitles
    ? visibleTerminals
    : visibleTerminals.map((t) => {
        const custom = customTitles[terminalLinkKey(t.environmentId, t.threadId, t.terminalId)];
        return custom && custom !== t.title ? { ...t, title: custom } : t;
      });
  return {
    hiddenSurfaces,
    liveTabs,
    agentSections,
    agentThreads,
    canvasBoards,
    terminals,
    taskAgentRollups,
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
    const agents = taskAgentLinks(task);
    if (agents.length === 0) continue;
    const rollup = rollupStatuses(
      agents.map((a) => statusByKey.get(agentLinkKey(a.environmentId, a.threadId)) ?? "idle"),
    );
    if (!rollup) continue;
    const hiddenPrivate = isTaskPrivate(task) && task.id !== state.activeTaskId;
    out.set(task.id, hiddenPrivate ? { kind: rollup.kind, count: 1 } : rollup);
  }
  return out;
}
