import type { Machine } from "./machines";
import type { EnvironmentId, Project, ThreadId, ThreadShell } from "./t3";

/** A thread's cursor id: thread ids are only unique on their machine. */
export const threadNavKey = (environmentId: EnvironmentId, threadId: ThreadId): string =>
  `${environmentId}/${threadId}`;

/** A project's collapsible Archived section cursor id. */
export const archiveSectionKey = (environmentId: EnvironmentId, projectId: Project["id"]): string =>
  `archive:${environmentId}/${projectId}`;

export const isArchiveSectionKey = (id: string | null): id is string => id !== null && id.startsWith("archive:");

export interface SidebarThreadEntry {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly thread: ThreadShell;
  readonly archived: boolean;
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

function activeActivity(thread: ThreadShell): number {
  const at = thread.latestRunRequestedAt ?? thread.latestRunStartedAt;
  return at ? at.epochMilliseconds : 0;
}

function archivedActivity(thread: ThreadShell): number {
  const at = thread.archivedAt ?? thread.latestRunRequestedAt ?? thread.latestRunStartedAt ?? thread.updatedAt;
  return at.epochMilliseconds;
}

function toEntry(environmentId: EnvironmentId, thread: ThreadShell, archived: boolean): SidebarThreadEntry {
  return { key: threadNavKey(environmentId, thread.id), environmentId, thread, archived };
}

/** Groups active and archived threads under each non-archived project, most recent first. */
export function buildProjectGroups(
  environmentId: EnvironmentId,
  projects: readonly Project[],
  activeThreads: readonly ThreadShell[],
  archivedThreads: readonly ThreadShell[],
): readonly SidebarProjectGroup[] {
  const activeIds = new Set(activeThreads.map((thread) => thread.id));
  return projects
    .filter((project) => !project.archivedAt)
    .map((project) => {
      const entries = activeThreads
        .filter((thread) => thread.projectId === project.id && !thread.archivedAt)
        .toSorted((a, b) => activeActivity(b) - activeActivity(a))
        .map((thread) => toEntry(environmentId, thread, false));
      const archivedEntries = archivedThreads
        .filter((thread) => thread.projectId === project.id && !activeIds.has(thread.id))
        .toSorted((a, b) => archivedActivity(b) - archivedActivity(a))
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
