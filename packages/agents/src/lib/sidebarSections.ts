import type { PendingSubagentRequest } from "@t3tools/client-runtime/state/models";
import { isListedThreadLineage } from "@t3tools/contracts";
import type { Machine } from "./machines";
import type { EnvironmentId, Project, ThreadId, ThreadShell } from "./t3";
import {
  deriveSubagentPendingRequests,
  presentAgentThread,
  resolveAgentThreadStatus,
  type AgentQuestionPreview,
  type AgentThreadStatus,
} from "./threadStatus";

/** A thread's cursor id: thread ids are only unique on their machine. */
export const threadNavKey = (environmentId: EnvironmentId, threadId: ThreadId): string =>
  `${environmentId}/${threadId}`;

/**
 * Matches upstream T3 Code's `isShownUnderParent` + `movedThreadCopyKeys`: subagents, side chats,
 * workflow steps, delegated tasks whose delegating parent is listed, and departed handoff copies
 * whose continuation is listed never appear in top-level thread lists, switchers, or task sidebars.
 */
export function isListedTopLevelThread(
  thread: Pick<ThreadShell, "delegatedFrom"> & {
    readonly lineage?: ThreadShell["lineage"] | undefined;
    readonly handoff?: ThreadShell["handoff"] | undefined;
  },
  knownActiveThreadKeys?: ReadonlySet<string>,
): boolean {
  if (thread.lineage && !isListedThreadLineage(thread.lineage)) return false;
  if (knownActiveThreadKeys) {
    if (thread.delegatedFrom != null) {
      const parentKey = `${thread.delegatedFrom.environmentId}/${thread.delegatedFrom.threadId}`;
      if (knownActiveThreadKeys.has(parentKey)) return false;
    }
    if (thread.handoff?.state === "departed") {
      const continuationKey = `${thread.handoff.environmentId}/${thread.handoff.threadId}`;
      if (knownActiveThreadKeys.has(continuationKey)) return false;
    }
  }
  return true;
}

/** A project's collapsible Archived section cursor id. */
export const archiveSectionKey = (environmentId: EnvironmentId, projectId: Project["id"]): string =>
  `archive:${environmentId}/${projectId}`;

export const isArchiveSectionKey = (id: string | null): id is string => id?.startsWith("archive:") ?? false;

export interface SidebarThreadEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly thread: ThreadShell;
  readonly archived: boolean;
  readonly status?: AgentThreadStatus;
  readonly questionPreview?: AgentQuestionPreview | null;
}

export interface ProjectGroupsStatusOptions {
  readonly connectionPhase?: string | undefined;
  readonly allActiveThreadKeys?: ReadonlySet<string> | undefined;
  /** Pre-computed subagent pending requests from raw shell threads (used when `activeThreads` is already filtered). */
  readonly subagentPendingRequests?: ReadonlyMap<ThreadId, PendingSubagentRequest> | undefined;
  readonly localVisitedAt?: (environmentId: EnvironmentId, threadId: ThreadId) => string | undefined;
  readonly questionPreview?: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    hasPendingUserInput: boolean,
  ) => AgentQuestionPreview | null;
}

export interface SidebarProjectGroup {
  readonly project: Project;
  readonly archiveKey: string;
  readonly entries: readonly SidebarThreadEntry[];
  readonly archivedEntries: readonly SidebarThreadEntry[];
}

export interface SidebarMachineSection {
  readonly machine: Machine;
  readonly phase: string;
  readonly status: string;
  readonly groups: readonly SidebarProjectGroup[];
}

export interface SidebarNavIndex {
  /** Every keyboard-navigable row id in screen order (threads + visible Archived toggles). */
  readonly navIds: readonly string[];
  /** Visible thread entries in screen order, for J/K stepping. */
  readonly visibleThreads: readonly SidebarThreadEntry[];
  /** Every thread (including collapsed archived ones), keyed by cursor id. */
  readonly threadsByKey: ReadonlyMap<string, SidebarThreadEntry>;
  /** Maps any archived thread's cursor id to its project's archive toggle id. */
  readonly archiveKeyByThread: ReadonlyMap<string, string>;
}

function timestampMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === "object" && value !== null && "epochMilliseconds" in value) {
    const ms = (value as { readonly epochMilliseconds?: unknown }).epochMilliseconds;
    return typeof ms === "number" && Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

/**
 * Activity timestamp for sorting a thread: prefers the latest message authored by the user
 * (ignoring background/agent wakes), falling back through run start, visible message, and creation.
 */
export function threadActivityMs(thread: ThreadShell): number {
  const candidates = [
    thread.latestUserAuthoredMessageAt,
    thread.latestUserMessageAt,
    thread.latestRunRequestedAt,
    thread.latestRunStartedAt,
    thread.latestVisibleMessage?.updatedAt,
    thread.createdAt,
  ];
  const at = candidates.find((value) => value != null);
  return at ? at.epochMilliseconds : 0;
}

/** Activity timestamp for sorting a project: latest active thread activity, falling back to project timestamps. */
export function projectActivityMs(project: Project, entries: readonly SidebarThreadEntry[]): number {
  let latest = 0;
  for (const entry of entries) {
    const ms = threadActivityMs(entry.thread);
    if (ms > latest) latest = ms;
  }
  if (latest > 0) return latest;
  const raw = project as unknown as { readonly updatedAt?: unknown; readonly createdAt?: unknown };
  return Math.max(timestampMs(raw.updatedAt), timestampMs(raw.createdAt));
}

/** Activity timestamp for sorting a machine: latest project activity across its visible projects. */
export function machineActivityMs(section: SidebarMachineSection): number {
  let latest = 0;
  for (const group of section.groups) {
    const ms = projectActivityMs(group.project, group.entries);
    if (ms > latest) latest = ms;
  }
  return latest;
}

/** Sorts machines by latest active thread recency, breaking ties by connection state then label/id. */
export function sortMachineSections(sections: readonly SidebarMachineSection[]): readonly SidebarMachineSection[] {
  return sections
    .map((section) => ({ section, activity: machineActivityMs(section) }))
    .toSorted((a, b) => {
      if (b.activity !== a.activity) return b.activity - a.activity;
      const aConn = a.section.phase === "connected" ? 1 : 0;
      const bConn = b.section.phase === "connected" ? 1 : 0;
      if (bConn !== aConn) return bConn - aConn;
      return (
        a.section.machine.label.localeCompare(b.section.machine.label) ||
        a.section.machine.id.localeCompare(b.section.machine.id)
      );
    })
    .map(({ section }) => section);
}

function comparePinOrder(a: ThreadShell, b: ThreadShell): number {
  const aKey = a.pinOrderKey ?? null;
  const bKey = b.pinOrderKey ?? null;
  if (aKey === bKey) return 0;
  if (aKey === null) return 1;
  if (bKey === null) return -1;
  return aKey < bKey ? -1 : 1;
}

/** Sorts active threads with pinned first (respecting pinOrderKey), then newest user activity first. */
export function compareActiveThreads(a: ThreadShell, b: ThreadShell): number {
  const aPinned = a.pinnedAt != null;
  const bPinned = b.pinnedAt != null;
  if (aPinned !== bPinned) return aPinned ? -1 : 1;
  if (aPinned) {
    const pinDiff = comparePinOrder(a, b);
    if (pinDiff !== 0) return pinDiff;
  }
  return threadActivityMs(b) - threadActivityMs(a) || a.id.localeCompare(b.id);
}

function archivedActivity(thread: ThreadShell): number {
  if (thread.archivedAt) return thread.archivedAt.epochMilliseconds;
  return threadActivityMs(thread) || thread.updatedAt.epochMilliseconds;
}

function toEntry(environmentId: EnvironmentId, thread: ThreadShell, archived: boolean): SidebarThreadEntry {
  return { key: threadNavKey(environmentId, thread.id), environmentId, thread, archived };
}

/** Groups active and archived threads under each non-archived project, projects & threads sorted by recency. */
export function buildProjectGroups(
  environmentId: EnvironmentId,
  projects: readonly Project[],
  activeThreads: readonly ThreadShell[],
  archivedThreads: readonly ThreadShell[],
  statusOptions?: ProjectGroupsStatusOptions,
): readonly SidebarProjectGroup[] {
  const activeIds = new Set(activeThreads.map((thread) => thread.id));
  const knownActiveKeys =
    statusOptions?.allActiveThreadKeys ??
    new Set(activeThreads.filter((t) => !t.archivedAt).map((t) => threadNavKey(environmentId, t.id)));
  const subagentRequests = statusOptions
    ? (statusOptions.subagentPendingRequests ?? deriveSubagentPendingRequests(activeThreads))
    : null;
  return projects
    .filter((project) => !project.archivedAt)
    .map((project) => {
      const entries = activeThreads
        .filter(
          (thread) =>
            thread.projectId === project.id && !thread.archivedAt && isListedTopLevelThread(thread, knownActiveKeys),
        )
        .toSorted(compareActiveThreads)
        .map((thread): SidebarThreadEntry => {
          const base = toEntry(environmentId, thread, false);
          if (!statusOptions) return base;
          const presented = presentAgentThread(
            environmentId,
            thread,
            subagentRequests?.get(thread.id) ?? null,
            statusOptions.connectionPhase,
          );
          const status = resolveAgentThreadStatus(presented, statusOptions.localVisitedAt?.(environmentId, thread.id));
          const questionPreview =
            status === "input"
              ? (statusOptions.questionPreview?.(environmentId, thread.id, presented.hasPendingUserInput) ?? null)
              : null;
          return { ...base, status, questionPreview };
        });
      const archivedEntries = archivedThreads
        .filter(
          (thread) =>
            thread.projectId === project.id &&
            !activeIds.has(thread.id) &&
            isListedTopLevelThread(thread, knownActiveKeys),
        )
        .toSorted((a, b) => archivedActivity(b) - archivedActivity(a) || a.id.localeCompare(b.id))
        .map((thread) => toEntry(environmentId, thread, true));
      return {
        group: {
          project,
          archiveKey: archiveSectionKey(environmentId, project.id),
          entries,
          archivedEntries,
        },
        activity: projectActivityMs(project, entries),
      };
    })
    .toSorted(
      (a, b) =>
        b.activity - a.activity ||
        a.group.project.title.localeCompare(b.group.project.title) ||
        a.group.project.id.localeCompare(b.group.project.id),
    )
    .map(({ group }) => group);
}

function appendGroupNav(
  group: SidebarProjectGroup,
  expandedArchives: ReadonlySet<string>,
  acc: {
    navIds: string[];
    visibleThreads: SidebarThreadEntry[];
    threadsByKey: Map<string, SidebarThreadEntry>;
    archiveKeyByThread: Map<string, string>;
  },
): void {
  for (const entry of group.entries) {
    acc.navIds.push(entry.key);
    acc.visibleThreads.push(entry);
    acc.threadsByKey.set(entry.key, entry);
  }
  if (group.archivedEntries.length === 0) return;
  acc.navIds.push(group.archiveKey);
  const open = expandedArchives.has(group.archiveKey);
  for (const entry of group.archivedEntries) {
    acc.threadsByKey.set(entry.key, entry);
    acc.archiveKeyByThread.set(entry.key, group.archiveKey);
    if (open) {
      acc.navIds.push(entry.key);
      acc.visibleThreads.push(entry);
    }
  }
}

/** Builds flat keyboard navigation indices from grouped sidebar sections and expanded archives. */
export function buildSidebarNav(
  sections: readonly SidebarMachineSection[],
  expandedArchives: ReadonlySet<string>,
): SidebarNavIndex {
  const acc = {
    navIds: [] as string[],
    visibleThreads: [] as SidebarThreadEntry[],
    threadsByKey: new Map<string, SidebarThreadEntry>(),
    archiveKeyByThread: new Map<string, string>(),
  };
  for (const section of sections) {
    for (const group of section.groups) appendGroupNav(group, expandedArchives, acc);
  }
  return acc;
}
