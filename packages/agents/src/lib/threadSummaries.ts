import { machineNote } from "./formItems";
import { connectionPhase, machines } from "./machines";
import {
  buildProjectGroups,
  isListedTopLevelThread,
  machineActivityMs,
  projectActivityMs,
  sortMachineSections,
  threadActivityMs,
  threadNavKey,
  type SidebarMachineSection,
} from "./sidebarSections";
import { shellView, threadQuestionPreview, type EnvironmentId, type ThreadId } from "./t3";
import {
  agentStatusNeedsAttention,
  deriveSubagentPendingRequests,
  presentAgentThread,
  resolveAgentThreadStatus,
  resolveEffectiveLastVisitedAt,
  resolveThreadWorkingStartedAt,
  type AgentQuestionPreview,
  type AgentThreadStatus,
} from "./threadStatus";
import { localVisitedAt } from "./threadVisits.svelte";

export interface AgentThreadSummary {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectId?: string | undefined;
  readonly projectName: string;
  readonly machineLabel: string;
  readonly archived: boolean;
  readonly status?: AgentThreadStatus | undefined;
  readonly needsAttention?: boolean | undefined;
  readonly questionPreview?: AgentQuestionPreview | null | undefined;
  readonly workingStartedAt?: string | null | undefined;
  readonly completedAt?: string | null | undefined;
  readonly updatedAt?: string | undefined;
  readonly lastVisitedAt?: string | null | undefined;
  readonly pendingRequestId?: string | null | undefined;
  readonly isBackgroundWake?: boolean | undefined;
  readonly stopRequested?: boolean | undefined;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly modelSelection?:
    | {
        readonly instanceId: string;
        readonly model: string;
        readonly options?: readonly { readonly id: string; readonly value: string | boolean }[] | undefined;
      }
    | undefined;
  readonly runtimeMode?: string | undefined;
  readonly interactionMode?: string | undefined;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly rootThreadId?: ThreadId | null | undefined;
  readonly delegatedFrom?: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null | undefined;
}

export interface AgentSidebarThreadSummary {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: AgentThreadStatus;
  readonly questionPreview?: AgentQuestionPreview | null | undefined;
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

function collectActiveThreadKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const machine of machines()) {
    const shell = shellView(machine.id);
    for (const thread of shell.threads) {
      if (!thread.archivedAt) keys.add(threadNavKey(machine.id, thread.id));
    }
  }
  return keys;
}

/** Keys (`envId/threadId`) of non-listed child threads (subagents, side chats, workflow steps, delegated children). */
export function agentUnlistedThreadKeys(): ReadonlySet<string> {
  const knownActiveKeys = collectActiveThreadKeys();
  const out = new Set<string>();
  for (const machine of machines()) {
    const shell = shellView(machine.id);
    for (const thread of shell.threads) {
      if (!isListedTopLevelThread(thread, knownActiveKeys)) out.add(threadNavKey(machine.id, thread.id));
    }
    for (const thread of shell.archivedThreads) {
      if (!isListedTopLevelThread(thread, knownActiveKeys)) out.add(threadNavKey(machine.id, thread.id));
    }
  }
  return out;
}

function buildSortedMachineSections(): readonly SidebarMachineSection[] {
  const allActiveThreadKeys = collectActiveThreadKeys();
  return sortMachineSections(
    machines().map((machine) => {
      const shell = shellView(machine.id);
      const phase = connectionPhase(machine.id);
      return {
        machine,
        phase,
        status: shell.status,
        groups: buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads, {
          connectionPhase: phase,
          allActiveThreadKeys,
          localVisitedAt,
          questionPreview: threadQuestionPreview,
        }),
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
        status: entry.status ?? "idle",
        questionPreview: entry.questionPreview ?? null,
        pinned: entry.thread.pinnedAt != null,
        archived: false,
        activityMs: threadActivityMs(entry.thread),
      })),
      archivedThreads: group.archivedEntries.map((entry) => ({
        key: entry.key,
        environmentId: entry.environmentId,
        threadId: entry.thread.id,
        title: entry.thread.title,
        status: "idle" as const,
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
    const shell = shellView(section.machine.id);
    const subagentRequests = deriveSubagentPendingRequests(shell.threads);
    for (const group of section.groups) {
      for (const entry of group.entries) {
        const presented = presentAgentThread(
          entry.environmentId,
          entry.thread,
          subagentRequests.get(entry.thread.id) ?? null,
          section.phase,
        );
        const localVisit = localVisitedAt(entry.environmentId, entry.thread.id);
        const status = entry.status ?? resolveAgentThreadStatus(presented, localVisit);
        const questionPreview =
          entry.questionPreview ??
          threadQuestionPreview(entry.environmentId, entry.thread.id, presented.hasPendingUserInput);
        const workingStartedAt = resolveThreadWorkingStartedAt({
          latestRun: presented.latestRun,
          runtime: presented.runtime,
        });
        const effectiveVisit = resolveEffectiveLastVisitedAt(presented.lastVisitedAt, localVisit);
        out.push({
          key: threadNavKey(entry.environmentId, entry.thread.id),
          environmentId: entry.environmentId,
          threadId: entry.thread.id,
          title: entry.thread.title,
          projectId: entry.thread.projectId,
          projectName: group.project.title,
          machineLabel: section.machine.label,
          archived: entry.archived,
          status,
          needsAttention: agentStatusNeedsAttention(status),
          questionPreview,
          workingStartedAt,
          completedAt: presented.latestRun?.completedAt ?? null,
          updatedAt: presented.updatedAt,
          lastVisitedAt: effectiveVisit,
          pendingRequestId: entry.thread.pendingRuntimeRequest?.id ?? null,
          isBackgroundWake: entry.thread.latestRunBackgroundWake === true,
          stopRequested: entry.thread.latestRunStopRequested === true,
          cwd: entry.thread.worktreePath ?? group.project.workspaceRoot,
          worktreePath: entry.thread.worktreePath,
          branch: entry.thread.branch,
          modelSelection: {
            instanceId: entry.thread.modelSelection.instanceId,
            model: entry.thread.modelSelection.model,
            ...(entry.thread.modelSelection.options ? { options: entry.thread.modelSelection.options } : {}),
          },
          runtimeMode: entry.thread.runtimeMode,
          interactionMode: entry.thread.interactionMode,
          parentThreadId: entry.thread.lineage.parentThreadId,
          rootThreadId: entry.thread.lineage.rootThreadId,
          delegatedFrom: entry.thread.delegatedFrom
            ? {
                environmentId: entry.thread.delegatedFrom.environmentId,
                threadId: entry.thread.delegatedFrom.threadId,
              }
            : null,
        });
      }
    }
  }
  return out;
}
