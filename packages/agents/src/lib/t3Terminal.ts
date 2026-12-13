// T3 Code terminal protocol bridge: wraps @t3tools/client-runtime/state/terminal for
// local and SSH-connected environments with live metadata, session lifecycle, and RPC commands.
import {
  createTerminalEnvironmentAtoms,
  type TerminalSession,
  type TerminalSessionOptions,
} from "@t3tools/client-runtime/state/terminal";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  TerminalCloseInput,
  TerminalOpenInput,
  TerminalSummary,
  TerminalWriteInput,
} from "@t3tools/contracts";
import { getTerminalLabel, nextTerminalId } from "@t3tools/shared/terminalLabels";
import { AsyncResult } from "effect/reactivity";

import { read, registry } from "./atoms.svelte";
import { environmentId as localEnvironmentId, machines } from "./machines";
import { runtime } from "./runtime";
import { rawThreadById, server, settle, shellView, type ThreadId } from "./t3";

export interface AgentTerminalSummary {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly cwd: string;
  readonly worktreePath: string | null;
  readonly machineLabel: string;
  readonly status: TerminalSummary["status"];
  readonly hasRunningSubprocess: boolean;
}

export interface OpenTerminalRequest {
  readonly environmentId?: string | undefined;
  readonly threadId: string;
  readonly terminalId?: string | undefined;
  readonly cwd?: string | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly cols?: number | undefined;
  readonly rows?: number | undefined;
}

export interface OpenedTerminalHandle {
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId: string;
  readonly cwd: string;
  readonly title: string;
}

export const terminalAtoms = createTerminalEnvironmentAtoms(runtime);

export function terminalSummaryKey(environmentId: string, threadId: string, terminalId: string): string {
  return `${environmentId}/${threadId}/${terminalId}`;
}

function summaryListForMachine(environmentId: EnvironmentId): readonly TerminalSummary[] {
  const result = read(terminalAtoms.metadata({ environmentId, input: null }));
  return AsyncResult.getOrElse(result, () => []);
}

function titleForSummary(summary: TerminalSummary): string {
  const trimmed = summary.label.trim();
  return trimmed.length > 0 ? trimmed : getTerminalLabel(summary.terminalId);
}

/** Reactive list of all known T3 terminals across every connected machine. */
export function agentTerminalSummaries(): readonly AgentTerminalSummary[] {
  const out: AgentTerminalSummary[] = [];
  for (const machine of machines()) {
    for (const summary of summaryListForMachine(machine.id)) {
      out.push({
        key: terminalSummaryKey(machine.id, summary.threadId, summary.terminalId),
        environmentId: machine.id,
        threadId: summary.threadId,
        terminalId: summary.terminalId,
        title: titleForSummary(summary),
        cwd: summary.cwd,
        worktreePath: summary.worktreePath,
        machineLabel: machine.label,
        status: summary.status,
        hasRunningSubprocess: summary.hasRunningSubprocess,
      });
    }
  }
  return out;
}

function threadCwdFromShell(
  id: EnvironmentId,
  view: ReturnType<typeof shellView>,
  preferredThreadId: string,
): string | null {
  const thread = rawThreadById(id, preferredThreadId as ThreadId);
  if (!thread) return null;
  if (thread.worktreePath) return thread.worktreePath;
  return view.projects.find((p) => p.id === thread.projectId)?.workspaceRoot ?? null;
}

/** Resolve a sensible starting directory for a new terminal on `envId`. */
export function defaultTerminalCwd(envId: string, preferredThreadId?: string): string {
  const id = envId as EnvironmentId;
  const view = shellView(id);
  const threadCwd = preferredThreadId ? threadCwdFromShell(id, view, preferredThreadId) : null;
  if (threadCwd) return threadCwd;
  const serverCfg = read(server.configValueAtom(id));
  return serverCfg?.cwd ?? view.projects[0]?.workspaceRoot ?? ".";
}

function allocateNextId(envId: EnvironmentId, threadId: string): string {
  const existing = summaryListForMachine(envId)
    .filter((s) => s.threadId === threadId)
    .map((s) => s.terminalId);
  return nextTerminalId(existing);
}

function buildOpenInput(req: OpenTerminalRequest, terminalId: string, cwd: string): TerminalOpenInput {
  return {
    threadId: req.threadId,
    terminalId,
    cwd,
    ...(req.worktreePath !== undefined ? { worktreePath: req.worktreePath } : {}),
    ...(req.cols !== undefined ? { cols: req.cols } : {}),
    ...(req.rows !== undefined ? { rows: req.rows } : {}),
  };
}

/** Open (or create) a T3 PTY terminal session on the local or specified remote machine. */
export async function openTerminalSession(req: OpenTerminalRequest): Promise<OpenedTerminalHandle | null> {
  const targetEnvId = (req.environmentId ?? localEnvironmentId()) as EnvironmentId | null;
  if (!targetEnvId) return null;
  const terminalId = req.terminalId ?? allocateNextId(targetEnvId, req.threadId);
  const trimmedCwd = req.cwd?.trim();
  const cwd = trimmedCwd && trimmedCwd.length > 0 ? trimmedCwd : defaultTerminalCwd(targetEnvId, req.threadId);
  const input = buildOpenInput(req, terminalId, cwd);
  const snap = await settle(runAtomCommand(registry, terminalAtoms.open, { environmentId: targetEnvId, input }));
  return {
    environmentId: targetEnvId,
    threadId: req.threadId,
    terminalId,
    cwd: snap.cwd || cwd,
    title: snap.label.trim() || getTerminalLabel(terminalId),
  };
}

export function writeTerminalInput(environmentId: string, input: TerminalWriteInput): Promise<boolean> {
  return runAtomCommand(registry, terminalAtoms.write, {
    environmentId: environmentId as EnvironmentId,
    input,
  }).then((res) => res._tag === "Success");
}

export function clearTerminalSession(environmentId: string, threadId: string, terminalId: string): Promise<void> {
  return settle(
    runAtomCommand(registry, terminalAtoms.clear, {
      environmentId: environmentId as EnvironmentId,
      input: { threadId, terminalId },
    }),
  ).then(() => undefined);
}

export function closeTerminalSession(environmentId: string, input: TerminalCloseInput): Promise<void> {
  return settle(
    runAtomCommand(registry, terminalAtoms.close, {
      environmentId: environmentId as EnvironmentId,
      input,
    }),
  ).then(() => undefined);
}

export function createTerminalSessionController(options: TerminalSessionOptions): TerminalSession {
  return terminalAtoms.createSession(options);
}
