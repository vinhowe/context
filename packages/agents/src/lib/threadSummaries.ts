import { machineNote } from "./formItems";
import { connectionPhase, machines } from "./machines";
import {
  buildProjectGroups,
  machineActivityMs,
  projectActivityMs,
  sortMachineSections,
  threadActivityMs,
  threadNavKey,
  type SidebarMachineSection,
} from "./sidebarSections";
import { shellView, type EnvironmentId, type ThreadId } from "./t3";

export interface AgentThreadSummary {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectName: string;
  readonly machineLabel: string;
  readonly archived: boolean;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly branch?: string | null | undefined;
}

export interface AgentSidebarThreadSummary {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly activityMs: number;
}

export interface AgentSidebarProjectSummary {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly activityMs: number;
  readonly threads: readonly AgentSidebarThreadSummary[];
  readonly archivedThreads: readonly AgentSidebarThreadSummary[];
}

export interface AgentSidebarMachineSummary {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly kind: "local" | "ssh" | "remote";
  readonly phase: string;
  readonly note: string | null;
  readonly activityMs: number;
  readonly projects: readonly AgentSidebarProjectSummary[];
}

function buildSortedMachineSections(): readonly SidebarMachineSection[] {
  return sortMachineSections(
    machines().map((machine) => {
      const shell = shellView(machine.id);
      return {
        machine,
        phase: connectionPhase(machine.id),
        status: shell.status,
        groups: buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads),
      };
    }),
  );
}

/** Reactive hierarchical view of machines → projects → threads, all sorted by recency. */
export function agentSidebarSections(): readonly AgentSidebarMachineSummary[] {
  return buildSortedMachineSections().map((section) => ({
    environmentId: section.machine.id,
    label: section.machine.label,
    kind: section.machine.kind,
    phase: section.phase,
    note: machineNote(section.machine) ?? null,
    activityMs: machineActivityMs(section),
    projects: section.groups.map((group) => ({
      key: `${section.machine.id}/${group.project.id}`,
      environmentId: section.machine.id,
      projectId: group.project.id,
      title: group.project.title,
      workspaceRoot: group.project.workspaceRoot,
      activityMs: projectActivityMs(group.project, group.entries),
      threads: group.entries.map((entry) => ({
        key: entry.key,
        environmentId: entry.environmentId,
        threadId: entry.thread.id,
        title: entry.thread.title,
        status: entry.thread.status,
        pinned: entry.thread.pinnedAt != null,
        archived: false,
        activityMs: threadActivityMs(entry.thread),
      })),
      archivedThreads: group.archivedEntries.map((entry) => ({
        key: entry.key,
        environmentId: entry.environmentId,
        threadId: entry.thread.id,
        title: entry.thread.title,
        status: entry.thread.status,
        pinned: false,
        archived: true,
        activityMs: threadActivityMs(entry.thread),
      })),
    })),
  }));
}

/** Reactive flat list of active (non-archived) agent threads across connected machines, most recent first. */
export function agentThreadSummaries(): readonly AgentThreadSummary[] {
  const out: AgentThreadSummary[] = [];
  for (const section of buildSortedMachineSections()) {
    for (const group of section.groups) {
      for (const entry of group.entries) {
        out.push({
          key: threadNavKey(entry.environmentId, entry.thread.id),
          environmentId: entry.environmentId,
          threadId: entry.thread.id,
          title: entry.thread.title,
          projectName: group.project.title,
          machineLabel: section.machine.label,
          archived: entry.archived,
          cwd: entry.thread.worktreePath ?? group.project.workspaceRoot,
          worktreePath: entry.thread.worktreePath,
          branch: entry.thread.branch,
        });
      }
    }
  }
  return out;
}
