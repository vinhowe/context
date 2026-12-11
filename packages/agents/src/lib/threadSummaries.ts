import { machines } from "./machines";
import { buildProjectGroups, threadNavKey } from "./sidebarSections";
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

/** Reactive flat list of active (non-archived) agent threads across connected machines. */
export function agentThreadSummaries(): readonly AgentThreadSummary[] {
  const out: AgentThreadSummary[] = [];
  for (const machine of machines()) {
    const shell = shellView(machine.id);
    const groups = buildProjectGroups(machine.id, shell.projects, shell.threads, shell.archivedThreads);
    for (const group of groups) {
      for (const entry of group.entries) {
        out.push({
          key: threadNavKey(entry.environmentId, entry.thread.id),
          environmentId: entry.environmentId,
          threadId: entry.thread.id,
          title: entry.thread.title,
          projectName: group.project.title,
          machineLabel: machine.label,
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
