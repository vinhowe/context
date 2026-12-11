// Workspace-aware terminal creation: inherits the active task's agent thread/worktree
// when available, or opens a task-scoped shell on the chosen (or local) T3 machine.
import { agentsEnvironmentId, agentsMachines, openTerminalSession, type OpenedTerminalHandle } from "@context/agents";
import type { TimelineTask } from "./types";

export interface CreateWorkspaceTerminalOptions {
  readonly task: TimelineTask | null;
  readonly environmentId?: string | undefined;
  readonly cwd?: string | undefined;
}

function pickAgentForTask(task: TimelineTask | null, preferredEnvId?: string) {
  if (!task) return undefined;
  return preferredEnvId ? task.agentThreads.find((a) => a.environmentId === preferredEnvId) : task.agentThreads[0];
}

function resolveTerminalTarget(
  task: TimelineTask | null,
  preferredEnvId?: string,
): { readonly environmentId: string; readonly threadId: string } | null {
  const matched = pickAgentForTask(task, preferredEnvId);
  const environmentId = preferredEnvId ?? matched?.environmentId ?? agentsEnvironmentId() ?? agentsMachines()[0]?.id;
  if (!environmentId) return null;
  return { environmentId, threadId: matched?.threadId ?? (task ? `task:${task.id}` : "workspace:default") };
}

export async function createWorkspaceTerminal(
  opts: CreateWorkspaceTerminalOptions,
): Promise<OpenedTerminalHandle | null> {
  const target = resolveTerminalTarget(opts.task, opts.environmentId);
  if (!target) return null;
  return openTerminalSession({
    environmentId: target.environmentId,
    threadId: target.threadId,
    ...(opts.cwd ? { cwd: opts.cwd } : {}),
  });
}
