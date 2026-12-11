// Runtime workspace terminal creation bound to live T3 machines, cwds, and openTerminalSession.
import {
  agentsEnvironmentId,
  agentsMachines,
  defaultTerminalCwd,
  openTerminalSession,
  type AgentTerminalSummary,
  type AgentThreadSummary,
  type OpenedTerminalHandle,
} from "@context/agents";
import {
  resolveTerminalLaunchPlan,
  shortenTerminalPath,
  type TerminalLaunchPlan,
  type TerminalLaunchTarget,
} from "./terminal-targets";
import type { TimelineTask, WorkspaceLayout } from "./types";

export { shortenTerminalPath, type TerminalLaunchPlan, type TerminalLaunchTarget };

export interface CreateWorkspaceTerminalOptions {
  readonly task: TimelineTask | null;
  readonly layout?: WorkspaceLayout | undefined;
  readonly paneId?: string | undefined;
  readonly target?: Pick<TerminalLaunchTarget, "environmentId" | "threadId" | "cwd" | "worktreePath"> | undefined;
  readonly environmentId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly agentThreads?: readonly AgentThreadSummary[] | undefined;
  readonly terminals?: readonly AgentTerminalSummary[] | undefined;
}

/** Reactive helper that resolves the workspace terminal launch plan against live T3 machines & cwds. */
export function getWorkspaceTerminalLaunchPlan(opts: {
  readonly task: TimelineTask | null;
  readonly layout?: WorkspaceLayout | undefined;
  readonly paneId?: string | undefined;
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly terminals: readonly AgentTerminalSummary[];
}): TerminalLaunchPlan {
  return resolveTerminalLaunchPlan({
    task: opts.task,
    layout: opts.layout,
    paneId: opts.paneId,
    agentThreads: opts.agentThreads,
    terminals: opts.terminals,
    machines: agentsMachines(),
    defaultEnvironmentId: agentsEnvironmentId(),
    defaultCwdForEnv: (envId, threadId) => defaultTerminalCwd(envId, threadId),
  });
}

export async function createWorkspaceTerminal(
  opts: CreateWorkspaceTerminalOptions,
): Promise<OpenedTerminalHandle | null> {
  if (opts.target) {
    return openTerminalSession({
      environmentId: opts.target.environmentId,
      threadId: opts.target.threadId,
      ...(opts.cwd ? { cwd: opts.cwd } : opts.target.cwd ? { cwd: opts.target.cwd } : {}),
      ...(opts.target.worktreePath !== undefined ? { worktreePath: opts.target.worktreePath } : {}),
    });
  }

  const plan = getWorkspaceTerminalLaunchPlan({
    task: opts.task,
    layout: opts.layout,
    paneId: opts.paneId,
    agentThreads: opts.agentThreads ?? [],
    terminals: opts.terminals ?? [],
  });

  const chosen = opts.environmentId
    ? (plan.targets.find((t) => t.environmentId === opts.environmentId) ?? {
        environmentId: opts.environmentId,
        threadId: opts.task ? `task:${opts.task.id}` : "workspace:default",
        cwd: undefined,
        worktreePath: undefined,
      })
    : plan.defaultTarget;

  if (!chosen) return null;

  return openTerminalSession({
    environmentId: chosen.environmentId,
    threadId: chosen.threadId,
    ...(opts.cwd ? { cwd: opts.cwd } : chosen.cwd ? { cwd: chosen.cwd } : {}),
    ...(chosen.worktreePath !== undefined ? { worktreePath: chosen.worktreePath } : {}),
  });
}
