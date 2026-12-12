import { connectionPhase, machines } from "./machines";
import { buildProjectGroups, threadNavKey } from "./sidebarSections";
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
}

/** Reactive flat list of active (non-archived) agent threads across connected machines. */
export function agentThreadSummaries(): readonly AgentThreadSummary[] {
  const out: AgentThreadSummary[] = [];
  for (const machine of machines()) {
    const shell = shellView(machine.id);
    const phase = connectionPhase(machine.id);
    const subagentRequests = deriveSubagentPendingRequests(shell.threads);
    const groups = buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads);
    for (const group of groups) {
      for (const entry of group.entries) {
        const presented = presentAgentThread(
          entry.environmentId,
          entry.thread,
          subagentRequests.get(entry.thread.id) ?? null,
          phase,
        );
        const localVisit = localVisitedAt(entry.environmentId, entry.thread.id);
        const status = resolveAgentThreadStatus(presented, localVisit);
        const questionPreview = threadQuestionPreview(
          entry.environmentId,
          entry.thread.id,
          presented.hasPendingUserInput,
        );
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
          projectName: group.project.title,
          machineLabel: machine.label,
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
        });
      }
    }
  }
  return out;
}
