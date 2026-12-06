// Pure workspace MRU ordering and item-key helpers for within-task (Ctrl+Tab) and
// across-task (Option+Tab) hold-tap-release switchers and workspace restoration.
import type { AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { agentLinkKey, type OutlinerThreadOption, type TimelineState, type TimelineTask } from "./types";

export type WorkspaceItem =
  | {
      readonly kind: "tab";
      readonly key: string;
      readonly tabId: number;
      readonly uid: string;
      readonly title: string;
      readonly subtitle: string;
      readonly favicon: string;
    }
  | {
      readonly kind: "agent";
      readonly key: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly title: string;
      readonly subtitle: string;
    }
  | {
      readonly kind: "outliner";
      readonly key: string;
      readonly threadId: string;
      readonly title: string;
      readonly subtitle: string;
    };

export const tabWorkspaceKey = (uid: string): string => `tab:${uid}`;
export const agentWorkspaceKey = (environmentId: string, threadId: string): string =>
  `agent:${agentLinkKey(environmentId, threadId)}`;
export const outlinerWorkspaceKey = (threadId: string): string => `outliner:${threadId}`;

const MAX_ITEM_MRU = 32;

export function bumpKey(list: readonly string[] | undefined, key: string, max = MAX_ITEM_MRU): readonly string[] {
  if (list?.[0] === key) return list;
  return [key, ...(list ?? []).filter((k) => k !== key)].slice(0, max);
}

/** Order all tasks by MRU (active task at index 0, previous task at index 1 for Option+Tab ping-pong). */
export function orderTasksMru(state: TimelineState): readonly TimelineTask[] {
  const byId = new Map(state.tasks.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: TimelineTask[] = [];
  const push = (id: string | null | undefined) => {
    if (!id || seen.has(id)) return;
    const task = byId.get(id);
    if (!task) return;
    seen.add(id);
    out.push(task);
  };

  push(state.activeTaskId);
  for (const id of state.taskMru ?? []) push(id);
  for (let i = state.sessions.length - 1; i >= 0; i--) {
    push(state.sessions[i]?.taskId);
  }
  for (const task of state.tasks) push(task.id);
  return out;
}

export interface WorkspaceLookup {
  readonly liveTabsByUid: ReadonlyMap<string, BrowserTabSummary>;
  readonly agentsByKey: ReadonlyMap<string, AgentThreadSummary>;
  readonly outlinerById: ReadonlyMap<string, OutlinerThreadOption>;
}

function addLiveTabs(task: TimelineTask, lookup: WorkspaceLookup, byKey: Map<string, WorkspaceItem>): void {
  for (const uid of task.tabUids) {
    const tab = lookup.liveTabsByUid.get(uid);
    if (!tab) continue;
    const key = tabWorkspaceKey(uid);
    byKey.set(key, {
      kind: "tab",
      key,
      tabId: tab.id,
      uid,
      title: tab.title || tab.url,
      subtitle: tab.url,
      favicon: tab.favicon,
    });
  }
}

function addLinkedThreads(task: TimelineTask, lookup: WorkspaceLookup, byKey: Map<string, WorkspaceItem>): void {
  for (const link of task.agentThreads) {
    const live = lookup.agentsByKey.get(agentLinkKey(link.environmentId, link.threadId));
    const key = agentWorkspaceKey(link.environmentId, link.threadId);
    byKey.set(key, {
      kind: "agent",
      key,
      environmentId: link.environmentId,
      threadId: link.threadId,
      title: live?.title ?? link.title,
      subtitle: live ? `${live.projectName}, ${live.machineLabel}` : "Agent thread",
    });
  }
  for (const link of task.outlinerThreads) {
    const live = lookup.outlinerById.get(link.threadId);
    const key = outlinerWorkspaceKey(link.threadId);
    byKey.set(key, {
      kind: "outliner",
      key,
      threadId: link.threadId,
      title: live?.title ?? link.title,
      subtitle: "Outliner thread",
    });
  }
}

function collectTaskItems(task: TimelineTask, lookup: WorkspaceLookup): Map<string, WorkspaceItem> {
  const byKey = new Map<string, WorkspaceItem>();
  addLiveTabs(task, lookup, byKey);
  addLinkedThreads(task, lookup, byKey);
  return byKey;
}

/** Order every live item inside `task` by MRU (`currentKey` at index 0, previous item at index 1). */
export function orderWorkspaceItems(
  task: TimelineTask,
  lookup: WorkspaceLookup,
  currentKey: string | null,
): readonly WorkspaceItem[] {
  const byKey = collectTaskItems(task, lookup);
  const seen = new Set<string>();
  const out: WorkspaceItem[] = [];
  const push = (key: string | null) => {
    if (!key || seen.has(key)) return;
    const item = byKey.get(key);
    if (!item) return;
    seen.add(key);
    out.push(item);
  };
  push(currentKey);
  for (const key of task.itemMru ?? []) push(key);
  for (const key of byKey.keys()) push(key);
  return out;
}

/** Pick the primary item to restore in the main pane when switching back to `task`. */
export function restoreTargetForTask(task: TimelineTask, lookup: WorkspaceLookup): WorkspaceItem | null {
  const ordered = orderWorkspaceItems(task, lookup, null);
  return ordered.find((item) => item.kind === "tab" || item.kind === "agent") ?? ordered[0] ?? null;
}
