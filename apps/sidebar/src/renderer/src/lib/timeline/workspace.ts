// Pure workspace MRU ordering and item-key helpers for within-task (Ctrl+Tab) and
// across-task (Option+Tab) hold-tap-release switchers and workspace restoration.
import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import { normalizedUrlMatchKey } from "$shared/browser-url";
import { resolveDisplayTitle } from "./titles";
import {
  agentLinkKey,
  terminalLinkKey,
  type CanvasBoardOption,
  type OutlinerThreadOption,
  type TimelineState,
  type TimelineTask,
} from "./types";

export type WorkspaceItem =
  | {
      readonly kind: "tab";
      readonly key: string;
      readonly uid: string;
      readonly title: string;
      readonly subtitle: string;
      readonly favicon: string;
    }
  | {
      readonly kind: "closed-tab";
      readonly key: string;
      readonly taskId: string;
      readonly url: string;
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
      readonly kind: "canvas";
      readonly key: string;
      readonly boardId: string;
      readonly title: string;
      readonly subtitle: string;
    }
  | {
      readonly kind: "outliner";
      readonly key: string;
      readonly threadId: string;
      readonly title: string;
      readonly subtitle: string;
    }
  | {
      readonly kind: "terminal";
      readonly key: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
      readonly title: string;
      readonly subtitle: string;
    };

export const tabWorkspaceKey = (uid: string): string => `tab:${uid}`;
const closedTabWorkspaceKey = (taskId: string, url: string): string => `closed:${taskId}:${url}`;
export const agentWorkspaceKey = (environmentId: string, threadId: string): string =>
  `agent:${agentLinkKey(environmentId, threadId)}`;
export const canvasWorkspaceKey = (boardId: string): string => `canvas:${boardId}`;
export const outlinerWorkspaceKey = (threadId: string): string => `outliner:${threadId}`;
export const terminalWorkspaceKey = (environmentId: string, threadId: string, terminalId: string): string =>
  `terminal:${terminalLinkKey(environmentId, threadId, terminalId)}`;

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
  readonly canvasById: ReadonlyMap<string, CanvasBoardOption>;
  readonly terminalsByKey?: ReadonlyMap<string, AgentTerminalSummary>;
}

function addLiveTabs(task: TimelineTask, lookup: WorkspaceLookup, byKey: Map<string, WorkspaceItem>): void {
  for (const uid of task.tabUids) {
    const tab = lookup.liveTabsByUid.get(uid);
    if (!tab) continue;
    const key = tabWorkspaceKey(uid);
    byKey.set(key, {
      kind: "tab",
      key,
      uid,
      title: tab.title || tab.url,
      subtitle: tab.url,
      favicon: tab.favicon,
    });
  }
}

function addLinkedCanvasBoards(task: TimelineTask, lookup: WorkspaceLookup, byKey: Map<string, WorkspaceItem>): void {
  for (const link of task.canvasBoards) {
    const live = lookup.canvasById.get(link.boardId);
    const key = canvasWorkspaceKey(link.boardId);
    byKey.set(key, {
      kind: "canvas",
      key,
      boardId: link.boardId,
      title: resolveDisplayTitle(live?.title, link.title, "Board"),
      subtitle: "Canvas board",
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
      title: resolveDisplayTitle(live?.title, link.title, "New thread"),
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
      title: resolveDisplayTitle(live?.title, link.title, "Note"),
      subtitle: "Outliner thread",
    });
  }
}

function addLinkedTerminals(task: TimelineTask, lookup: WorkspaceLookup, byKey: Map<string, WorkspaceItem>): void {
  for (const link of task.terminals ?? []) {
    const lk = terminalLinkKey(link.environmentId, link.threadId, link.terminalId);
    const live = lookup.terminalsByKey?.get(lk);
    const key = terminalWorkspaceKey(link.environmentId, link.threadId, link.terminalId);
    const cwd = live?.cwd ?? link.cwd;
    byKey.set(key, {
      kind: "terminal",
      key,
      environmentId: link.environmentId,
      threadId: link.threadId,
      terminalId: link.terminalId,
      ...(cwd ? { cwd } : {}),
      title: resolveDisplayTitle(live?.title, link.title, "Terminal"),
      subtitle: live ? `${live.machineLabel}, ${live.cwd}` : (cwd ?? "Terminal"),
    });
  }
}

function collectTaskItems(task: TimelineTask, lookup: WorkspaceLookup): Map<string, WorkspaceItem> {
  const byKey = new Map<string, WorkspaceItem>();
  addLiveTabs(task, lookup, byKey);
  addLinkedThreads(task, lookup, byKey);
  addLinkedCanvasBoards(task, lookup, byKey);
  addLinkedTerminals(task, lookup, byKey);
  return byKey;
}

function collectClosedTaskTabs(task: TimelineTask, liveItems: ReadonlyMap<string, WorkspaceItem>): WorkspaceItem[] {
  const openUrls = new Set<string>();
  for (const item of liveItems.values()) {
    if (item.kind === "tab") openUrls.add(normalizedUrlMatchKey(item.subtitle));
  }
  const out: WorkspaceItem[] = [];
  for (const snap of task.closedTabs) {
    if (openUrls.has(normalizedUrlMatchKey(snap.url))) continue;
    out.push({
      kind: "closed-tab",
      key: closedTabWorkspaceKey(task.id, snap.url),
      taskId: task.id,
      url: snap.url,
      title: snap.title || snap.url,
      subtitle: snap.url,
      favicon: snap.favicon,
    });
  }
  return out;
}

/** Order every live item inside `task` by MRU (`currentKey` at index 0), followed by closed task tabs. */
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
  for (const closed of collectClosedTaskTabs(task, byKey)) out.push(closed);
  return out;
}

const MAX_UNASSIGNED_AGENTS = 8;

function addUnassignedTabs(
  liveTabs: readonly BrowserTabSummary[],
  assignedTabs: ReadonlySet<string>,
  byKey: Map<string, WorkspaceItem>,
): void {
  for (const tab of liveTabs) {
    if (assignedTabs.has(tab.uid)) continue;
    const key = tabWorkspaceKey(tab.uid);
    byKey.set(key, {
      kind: "tab",
      key,
      uid: tab.uid,
      title: tab.title || tab.url,
      subtitle: tab.url,
      favicon: tab.favicon,
    });
  }
}

function addUnassignedAgents(
  agentThreads: readonly AgentThreadSummary[],
  assignedAgents: ReadonlySet<string>,
  byKey: Map<string, WorkspaceItem>,
): void {
  let added = 0;
  for (const agent of agentThreads) {
    if (agent.archived || added >= MAX_UNASSIGNED_AGENTS) continue;
    if (assignedAgents.has(agentLinkKey(agent.environmentId, agent.threadId))) continue;
    const key = agentWorkspaceKey(agent.environmentId, agent.threadId);
    byKey.set(key, {
      kind: "agent",
      key,
      environmentId: agent.environmentId,
      threadId: agent.threadId,
      title: agent.title,
      subtitle: `${agent.projectName}, ${agent.machineLabel}`,
    });
    added += 1;
  }
}

/** Order unassigned live tabs and unassigned recent agent threads when no task is active. */
export function orderUnassignedWorkspaceItems(
  state: TimelineState,
  liveTabs: readonly BrowserTabSummary[],
  agentThreads: readonly AgentThreadSummary[],
  currentKey: string | null,
): readonly WorkspaceItem[] {
  const assignedTabs = new Set(state.tasks.flatMap((t) => t.tabUids));
  const assignedAgents = new Set(
    state.tasks.flatMap((t) => t.agentThreads.map((a) => agentLinkKey(a.environmentId, a.threadId))),
  );
  const byKey = new Map<string, WorkspaceItem>();
  addUnassignedTabs(liveTabs, assignedTabs, byKey);
  addUnassignedAgents(agentThreads, assignedAgents, byKey);
  const current = currentKey ? byKey.get(currentKey) : undefined;
  const rest = [...byKey.values()].filter((item) => item.key !== currentKey);
  return current ? [current, ...rest] : rest;
}

/** Pick the primary item to restore in the main pane when switching back to `task`. */
export function restoreTargetForTask(task: TimelineTask, lookup: WorkspaceLookup): WorkspaceItem | null {
  const ordered = orderWorkspaceItems(task, lookup, null);
  return (
    ordered.find(
      (item) => item.kind === "tab" || item.kind === "agent" || item.kind === "canvas" || item.kind === "terminal",
    ) ??
    ordered.find((item) => item.kind === "outliner") ??
    null
  );
}
