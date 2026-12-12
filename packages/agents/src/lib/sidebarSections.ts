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

/** Groups active and archived threads under each non-archived project, pinned then most recent first. */
export function buildProjectGroups(
  environmentId: EnvironmentId,
  projects: readonly Project[],
  activeThreads: readonly ThreadShell[],
  archivedThreads: readonly ThreadShell[],
  statusOptions?: ProjectGroupsStatusOptions,
): readonly SidebarProjectGroup[] {
  const activeIds = new Set(activeThreads.map((thread) => thread.id));
  const subagentRequests = statusOptions ? deriveSubagentPendingRequests(activeThreads) : null;
  return projects
    .filter((project) => !project.archivedAt)
    .map((project) => {
      const entries = activeThreads
        .filter((thread) => thread.projectId === project.id && !thread.archivedAt)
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
        .filter((thread) => thread.projectId === project.id && !activeIds.has(thread.id))
        .toSorted((a, b) => archivedActivity(b) - archivedActivity(a) || a.id.localeCompare(b.id))
        .map((thread) => toEntry(environmentId, thread, true));
      return {
        project,
        archiveKey: archiveSectionKey(environmentId, project.id),
        entries,
        archivedEntries,
      };
    });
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
