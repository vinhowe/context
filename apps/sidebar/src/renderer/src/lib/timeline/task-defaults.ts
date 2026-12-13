// Pure Ambient Task Context resolver for new agent threads (`gn`).
// Follows the same focus -> task MRU -> open panes -> task links precedence as `terminal-targets.ts`:
//   1. Task's remembered `agentDefaults` (from the last `gn` committed in this task)
//   2. Live agent thread metadata (machine, project, model, options, modes, worktree) in focus/MRU order
//   3. Live terminal's machine + project matched by cwd prefix (when a task has terminals but no chats yet)
//   4. `null` so `NewThread` falls back to global `choices.ts`
import type {
  AgentSidebarMachineSummary,
  AgentTerminalSummary,
  AgentThreadSummary,
  NewThreadChoice,
} from "@context/agents";
import { findPaneById, listLeaves } from "./layout";
import {
  agentLinkKey,
  taskAgentLinks,
  taskTerminalLinks,
  terminalLinkKey,
  type PaneSurface,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";

export interface TaskAgentDefaultsContext {
  readonly task: TimelineTask | null;
  readonly layout?: WorkspaceLayout | undefined;
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly terminals: readonly AgentTerminalSummary[];
  readonly agentSections: readonly AgentSidebarMachineSummary[];
}

function defaultsFromAgent(summary: AgentThreadSummary): Partial<NewThreadChoice> {
  return {
    environmentId: summary.environmentId,
    ...(summary.projectId ? { projectId: summary.projectId } : {}),
    ...(summary.modelSelection
      ? {
          instanceId: summary.modelSelection.instanceId,
          model: summary.modelSelection.model,
          ...(summary.modelSelection.options ? { modelOptions: summary.modelSelection.options } : {}),
        }
      : {}),
    ...(summary.runtimeMode ? { runtimeMode: summary.runtimeMode } : {}),
    ...(summary.interactionMode ? { interactionMode: summary.interactionMode } : {}),
    ...(summary.worktreePath ? { workspaceMode: "worktree" } : {}),
  };
}

function normalizePath(path: string): string {
  return path.replace(/\/+$/, "");
}

function matchProjectByCwd(
  sections: readonly AgentSidebarMachineSummary[],
  environmentId: string,
  cwd: string | undefined,
): string | undefined {
  if (!cwd) return undefined;
  const machine = sections.find((s) => s.environmentId === environmentId);
  if (!machine) return undefined;
  const target = normalizePath(cwd);
  let bestId: string | undefined;
  let bestLen = -1;
  for (const project of machine.projects) {
    const root = normalizePath(project.workspaceRoot);
    if (!root) continue;
    if (target === root || target.startsWith(`${root}/`)) {
      if (root.length > bestLen) {
        bestLen = root.length;
        bestId = project.projectId;
      }
    }
  }
  return bestId;
}

function defaultsFromTerminal(
  sections: readonly AgentSidebarMachineSummary[],
  environmentId: string,
  cwd: string | undefined,
): Partial<NewThreadChoice> {
  const projectId = matchProjectByCwd(sections, environmentId, cwd);
  return {
    environmentId,
    ...(projectId ? { projectId } : {}),
  };
}

function resolveSurface(
  surface: PaneSurface,
  agentsByKey: ReadonlyMap<string, AgentThreadSummary>,
  terminalsByKey: ReadonlyMap<string, AgentTerminalSummary>,
  sections: readonly AgentSidebarMachineSummary[],
): Partial<NewThreadChoice> | null {
  if (surface.kind === "agent") {
    const summary = agentsByKey.get(agentLinkKey(surface.environmentId, surface.threadId));
    return summary ? defaultsFromAgent(summary) : { environmentId: surface.environmentId };
  }
  if (surface.kind === "terminal") {
    const agent = agentsByKey.get(agentLinkKey(surface.environmentId, surface.threadId));
    if (agent) return defaultsFromAgent(agent);
    const term = terminalsByKey.get(terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId));
    return defaultsFromTerminal(sections, surface.environmentId, term?.cwd ?? surface.cwd);
  }
  return null;
}

function resolveMruKey(
  mruKey: string,
  agentsByKey: ReadonlyMap<string, AgentThreadSummary>,
  terminalsByKey: ReadonlyMap<string, AgentTerminalSummary>,
  sections: readonly AgentSidebarMachineSummary[],
): Partial<NewThreadChoice> | null {
  if (mruKey.startsWith("agent:")) {
    const rest = mruKey.slice("agent:".length);
    const sep = rest.indexOf("/");
    if (sep <= 0) return null;
    const envId = rest.slice(0, sep);
    const threadId = rest.slice(sep + 1);
    const summary = agentsByKey.get(agentLinkKey(envId, threadId));
    return summary ? defaultsFromAgent(summary) : null;
  }
  if (mruKey.startsWith("terminal:")) {
    const rest = mruKey.slice("terminal:".length);
    const parts = rest.split("/");
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return null;
    const envId = parts[0];
    const threadId = parts[1];
    const terminalId = parts.slice(2).join("/");
    const agent = agentsByKey.get(agentLinkKey(envId, threadId));
    if (agent) return defaultsFromAgent(agent);
    const term = terminalsByKey.get(terminalLinkKey(envId, threadId, terminalId));
    return term ? defaultsFromTerminal(sections, envId, term.cwd) : null;
  }
  return null;
}

export function resolveTaskAgentDefaults(ctx: TaskAgentDefaultsContext): Partial<NewThreadChoice> | null {
  const { task } = ctx;
  if (!task) return null;
  if (task.agentDefaults) return task.agentDefaults;

  const agentsByKey = new Map<string, AgentThreadSummary>();
  for (const thread of ctx.agentThreads) {
    agentsByKey.set(agentLinkKey(thread.environmentId, thread.threadId), thread);
  }
  const terminalsByKey = new Map<string, AgentTerminalSummary>();
  for (const term of ctx.terminals) {
    terminalsByKey.set(terminalLinkKey(term.environmentId, term.threadId, term.terminalId), term);
  }

  const layout = ctx.layout ?? task.layout;
  if (layout) {
    const focused = findPaneById(layout.root, layout.focusedPaneId);
    if (focused) {
      const hit = resolveSurface(focused.surface, agentsByKey, terminalsByKey, ctx.agentSections);
      if (hit) return hit;
    }
  }

  for (const key of task.itemMru ?? []) {
    const hit = resolveMruKey(key, agentsByKey, terminalsByKey, ctx.agentSections);
    if (hit) return hit;
  }

  if (layout) {
    for (const leaf of listLeaves(layout.root)) {
      const hit = resolveSurface(leaf.surface, agentsByKey, terminalsByKey, ctx.agentSections);
      if (hit) return hit;
    }
  }

  for (const link of taskAgentLinks(task)) {
    const summary = agentsByKey.get(agentLinkKey(link.environmentId, link.threadId));
    if (summary) return defaultsFromAgent(summary);
  }

  for (const link of taskTerminalLinks(task)) {
    const term = terminalsByKey.get(terminalLinkKey(link.environmentId, link.threadId, link.terminalId));
    return defaultsFromTerminal(ctx.agentSections, link.environmentId, term?.cwd ?? link.cwd);
  }

  return null;
}
