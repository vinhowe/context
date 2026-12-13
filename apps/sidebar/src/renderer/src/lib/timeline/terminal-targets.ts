// Pure terminal launch target resolution: resolves focused pane -> split sibling (for Cmd+\ picker)
// -> task itemMru -> visible panes -> task links -> connected machines, and enumerates all targets.
import type { AgentMachineSummary, AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import { findPaneById, listLeaves } from "./layout";
import {
  agentLinkKey,
  taskAgentLinks,
  taskTerminalLinks,
  terminalLinkKey,
  type PaneNode,
  type PaneSurface,
  type TimelineTask,
  type WorkspaceLayout,
} from "./types";

export interface TerminalLaunchTarget {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly machineLabel: string;
  /** Compact label for inline chips and buttons (e.g. "neutron, main"). */
  readonly shortLabel: string;
  /** Human source name (agent title, terminal title, or machine label). */
  readonly sourceLabel: string;
  /** Full subtitle for palettes and pickers (comma-separated machine, source, path). */
  readonly detail: string;
  readonly kind: "agent" | "terminal" | "machine";
}

export interface TerminalLaunchContext {
  readonly task: TimelineTask | null;
  readonly layout?: WorkspaceLayout | undefined;
  readonly paneId?: string | undefined;
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly terminals: readonly AgentTerminalSummary[];
  readonly machines: readonly AgentMachineSummary[];
  readonly defaultEnvironmentId: string | null;
  readonly defaultCwdForEnv?: ((envId: string, threadId?: string) => string | undefined) | undefined;
}

export interface TerminalLaunchPlan {
  readonly defaultTarget: TerminalLaunchTarget | null;
  /** All distinct launch targets in priority order (`defaultTarget` first when present). */
  readonly targets: readonly TerminalLaunchTarget[];
}

export function shortenTerminalPath(path: string | undefined): string {
  if (!path) return "";
  return path.replace(/^\/(?:Users|home)\/[^/]+/, "~");
}

function pathTail(path: string | undefined): string {
  if (!path) return "";
  const clean = path.replace(/\/+$/, "");
  const idx = clean.lastIndexOf("/");
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

function joinParts(parts: readonly (string | null | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part?.trim();
    if (!trimmed) continue;
    const norm = trimmed.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(trimmed);
  }
  return out.join(", ");
}

function findSplitSiblingLeaves(node: PaneNode, paneId: string): readonly PaneSurface[] | null {
  if (node.kind === "leaf") return null;
  if (node.first.kind === "leaf" && node.first.id === paneId) {
    return listLeaves(node.second).map((l) => l.surface);
  }
  if (node.second.kind === "leaf" && node.second.id === paneId) {
    return listLeaves(node.first).map((l) => l.surface);
  }
  return findSplitSiblingLeaves(node.first, paneId) ?? findSplitSiblingLeaves(node.second, paneId);
}

interface LookupTables {
  readonly agentsByKey: ReadonlyMap<string, AgentThreadSummary>;
  readonly terminalsByKey: ReadonlyMap<string, AgentTerminalSummary>;
  readonly machinesById: ReadonlyMap<string, AgentMachineSummary>;
  readonly taskAgentsByKey: ReadonlyMap<string, { readonly title: string }>;
  readonly taskTerminalsByKey: ReadonlyMap<string, { readonly title: string; readonly cwd?: string }>;
  readonly fallbackThreadId: string;
  readonly defaultCwdForEnv?: ((envId: string, threadId?: string) => string | undefined) | undefined;
}

function buildLookupTables(ctx: TerminalLaunchContext): LookupTables {
  const agentsByKey = new Map<string, AgentThreadSummary>();
  for (const agent of ctx.agentThreads) {
    agentsByKey.set(agentLinkKey(agent.environmentId, agent.threadId), agent);
  }
  const terminalsByKey = new Map<string, AgentTerminalSummary>();
  for (const term of ctx.terminals) {
    terminalsByKey.set(terminalLinkKey(term.environmentId, term.threadId, term.terminalId), term);
  }
  const machinesById = new Map<string, AgentMachineSummary>();
  for (const machine of ctx.machines) {
    machinesById.set(machine.id, machine);
  }
  const taskAgentsByKey = new Map<string, { readonly title: string }>();
  for (const link of ctx.task ? taskAgentLinks(ctx.task) : []) {
    taskAgentsByKey.set(agentLinkKey(link.environmentId, link.threadId), link);
  }
  const taskTerminalsByKey = new Map<string, { readonly title: string; readonly cwd?: string }>();
  for (const link of ctx.task ? taskTerminalLinks(ctx.task) : []) {
    taskTerminalsByKey.set(terminalLinkKey(link.environmentId, link.threadId, link.terminalId), link);
  }
  return {
    agentsByKey,
    terminalsByKey,
    machinesById,
    taskAgentsByKey,
    taskTerminalsByKey,
    fallbackThreadId: ctx.task ? `task:${ctx.task.id}` : "workspace:default",
    defaultCwdForEnv: ctx.defaultCwdForEnv,
  };
}

function machineLabelFor(tables: LookupTables, environmentId: string): string {
  return tables.machinesById.get(environmentId)?.label ?? environmentId;
}

function buildAgentTarget(tables: LookupTables, environmentId: string, threadId: string): TerminalLaunchTarget {
  const key = agentLinkKey(environmentId, threadId);
  const summary = tables.agentsByKey.get(key);
  const taskLink = tables.taskAgentsByKey.get(key);
  const machineLabel = summary?.machineLabel ?? machineLabelFor(tables, environmentId);
  const sourceLabel = summary?.title ?? taskLink?.title ?? "Agent";
  const cwd = summary?.cwd ?? tables.defaultCwdForEnv?.(environmentId, threadId);
  const shortContext = summary?.branch ?? summary?.projectName ?? pathTail(cwd);
  return {
    key: `agent:${key}`,
    environmentId,
    threadId,
    ...(cwd ? { cwd } : {}),
    ...(summary?.worktreePath !== undefined ? { worktreePath: summary.worktreePath } : {}),
    machineLabel,
    shortLabel: joinParts([machineLabel, shortContext]),
    sourceLabel,
    detail: joinParts([machineLabel, sourceLabel, shortenTerminalPath(cwd)]),
    kind: "agent",
  };
}

function buildTerminalTarget(
  tables: LookupTables,
  environmentId: string,
  threadId: string,
  terminalId: string,
  surfaceCwd?: string,
): TerminalLaunchTarget {
  const agentKey = agentLinkKey(environmentId, threadId);
  if (tables.agentsByKey.has(agentKey) || tables.taskAgentsByKey.has(agentKey)) {
    return buildAgentTarget(tables, environmentId, threadId);
  }
  const key = terminalLinkKey(environmentId, threadId, terminalId);
  const summary = tables.terminalsByKey.get(key);
  const taskLink = tables.taskTerminalsByKey.get(key);
  const machineLabel = summary?.machineLabel ?? machineLabelFor(tables, environmentId);
  const sourceLabel = summary?.title ?? taskLink?.title ?? "Terminal";
  const cwd = summary?.cwd ?? surfaceCwd ?? taskLink?.cwd ?? tables.defaultCwdForEnv?.(environmentId, threadId);
  return {
    key: `thread:${environmentId}/${threadId}`,
    environmentId,
    threadId,
    ...(cwd ? { cwd } : {}),
    ...(summary?.worktreePath !== undefined ? { worktreePath: summary.worktreePath } : {}),
    machineLabel,
    shortLabel: joinParts([machineLabel, pathTail(cwd)]),
    sourceLabel,
    detail: joinParts([machineLabel, sourceLabel, shortenTerminalPath(cwd)]),
    kind: "terminal",
  };
}

function buildMachineTarget(tables: LookupTables, machine: AgentMachineSummary): TerminalLaunchTarget {
  const cwd = tables.defaultCwdForEnv?.(machine.id, tables.fallbackThreadId);
  return {
    key: `machine:${machine.id}`,
    environmentId: machine.id,
    threadId: tables.fallbackThreadId,
    ...(cwd ? { cwd } : {}),
    machineLabel: machine.label,
    shortLabel: machine.label,
    sourceLabel: machine.label,
    detail: joinParts([machine.label, shortenTerminalPath(cwd)]),
    kind: "machine",
  };
}

function targetFromSurface(tables: LookupTables, surface: PaneSurface): TerminalLaunchTarget | null {
  if (surface.kind === "agent") return buildAgentTarget(tables, surface.environmentId, surface.threadId);
  if (surface.kind === "terminal") {
    return buildTerminalTarget(tables, surface.environmentId, surface.threadId, surface.terminalId, surface.cwd);
  }
  return null;
}

function targetFromMruKey(tables: LookupTables, mruKey: string): TerminalLaunchTarget | null {
  if (mruKey.startsWith("agent:")) {
    const rest = mruKey.slice("agent:".length);
    const sep = rest.indexOf("/");
    if (sep <= 0) return null;
    return buildAgentTarget(tables, rest.slice(0, sep), rest.slice(sep + 1));
  }
  if (mruKey.startsWith("terminal:")) {
    const rest = mruKey.slice("terminal:".length);
    const parts = rest.split("/");
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) return null;
    return buildTerminalTarget(tables, parts[0], parts[1], parts.slice(2).join("/"));
  }
  return null;
}

function pushUnique(out: TerminalLaunchTarget[], seen: Set<string>, target: TerminalLaunchTarget | null): void {
  if (!target) return;
  const dedupeKey = `${target.environmentId}\0${target.threadId}`;
  if (seen.has(dedupeKey)) return;
  seen.add(dedupeKey);
  out.push(target);
}

function pushFocusedCandidates(
  out: TerminalLaunchTarget[],
  seen: Set<string>,
  tables: LookupTables,
  layout: WorkspaceLayout | undefined,
  paneId: string | undefined,
): void {
  if (!layout) return;
  const activePaneId = paneId ?? layout.focusedPaneId;
  const focused = findPaneById(layout.root, activePaneId);
  if (focused) {
    pushUnique(out, seen, targetFromSurface(tables, focused.surface));
    if (focused.surface.kind === "picker") {
      for (const sibling of findSplitSiblingLeaves(layout.root, focused.id) ?? []) {
        pushUnique(out, seen, targetFromSurface(tables, sibling));
      }
    }
  }
}

/**
 * Pure resolver returning the default terminal launch target and all choosable targets in priority order:
 * 1. Focused agent/terminal pane (or split sibling when invoked from a `Cmd+\` picker pane)
 * 2. Most recently used agent/terminal in `task.itemMru`
 * 3. Other open agent/terminal panes in `layout`
 * 4. Remaining agent threads and terminals linked to `task`
 * 5. Connected machines (default environment first)
 */
export function resolveTerminalLaunchPlan(ctx: TerminalLaunchContext): TerminalLaunchPlan {
  const tables = buildLookupTables(ctx);
  const layout = ctx.layout ?? ctx.task?.layout;
  const targets: TerminalLaunchTarget[] = [];
  const seen = new Set<string>();

  pushFocusedCandidates(targets, seen, tables, layout, ctx.paneId);

  for (const mruKey of ctx.task?.itemMru ?? []) {
    pushUnique(targets, seen, targetFromMruKey(tables, mruKey));
  }

  if (layout) {
    for (const leaf of listLeaves(layout.root)) {
      pushUnique(targets, seen, targetFromSurface(tables, leaf.surface));
    }
  }

  for (const agent of ctx.task ? taskAgentLinks(ctx.task) : []) {
    pushUnique(targets, seen, buildAgentTarget(tables, agent.environmentId, agent.threadId));
  }

  for (const term of ctx.task ? taskTerminalLinks(ctx.task) : []) {
    pushUnique(
      targets,
      seen,
      buildTerminalTarget(tables, term.environmentId, term.threadId, term.terminalId, term.cwd),
    );
  }

  const orderedMachines = [
    ...ctx.machines.filter((m) => m.id === ctx.defaultEnvironmentId),
    ...ctx.machines.filter((m) => m.id !== ctx.defaultEnvironmentId),
  ];
  for (const machine of orderedMachines) {
    pushUnique(targets, seen, buildMachineTarget(tables, machine));
  }

  if (targets.length === 0 && ctx.defaultEnvironmentId) {
    pushUnique(targets, seen, {
      key: `machine:${ctx.defaultEnvironmentId}`,
      environmentId: ctx.defaultEnvironmentId,
      threadId: tables.fallbackThreadId,
      machineLabel: ctx.defaultEnvironmentId,
      shortLabel: ctx.defaultEnvironmentId,
      sourceLabel: ctx.defaultEnvironmentId,
      detail: ctx.defaultEnvironmentId,
      kind: "machine",
    });
  }

  return { defaultTarget: targets[0] ?? null, targets };
}
