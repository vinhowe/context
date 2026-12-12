/**
 * Canonical agent thread status classification, inline question preview formatting,
 * collapsed-group status rollups, and visit-watermark resolution built on upstream T3
 * `@t3tools/client-runtime` primitives.
 */
import {
  presentThreadShell,
  resolveThreadConnectionStatus,
  resolveThreadWorkingStartedAt,
  type EnvironmentThreadShell,
  type PendingSubagentRequest,
} from "@t3tools/client-runtime/state/models";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, OrchestrationV2ThreadShell, ThreadId } from "@t3tools/contracts";
import {
  backgroundWorkHoldsCompletion,
  monitorHoldsWakeCompletion,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";

export type AgentThreadStatus =
  | "approval"
  | "input"
  | "request"
  | "connecting"
  | "reconnecting"
  | "offline"
  | "preparing"
  | "working"
  | "waiting"
  | "limited"
  | "failed"
  | "plan_ready"
  | "done"
  | "idle";

export interface AgentQuestionPreview {
  /** Single-line-whitespace-normalized question prompt (UI applies 2-line clamp + full tooltip). */
  readonly text: string;
  /** Number of additional questions in the same user_input request beyond the first. */
  readonly extraCount: number;
}

export type AgentStatusRollupKind = "attention" | "failed" | "done" | "working";

export interface AgentStatusRollup {
  readonly kind: AgentStatusRollupKind;
  /** Count of threads in the winning urgency tier. */
  readonly count: number;
}

/**
 * Resolves the effective visited timestamp: server-tracked `lastVisitedAt` wins whenever the
 * server supports it (including `null` from `thread.mark-unread`), falling back to the client's
 * local watermark only on older servers where `serverLastVisitedAt === undefined`.
 */
export function resolveEffectiveLastVisitedAt(
  serverLastVisitedAt: string | null | undefined,
  localLastVisitedAt: string | undefined,
): string | null {
  if (serverLastVisitedAt !== undefined) return serverLastVisitedAt;
  return localLastVisitedAt ?? null;
}

/**
 * Maps parent thread IDs to the highest-priority pending request (`approval` > `user_input`)
 * among their live child subagent threads.
 */
export function deriveSubagentPendingRequests(
  threads: readonly OrchestrationV2ThreadShell[],
): ReadonlyMap<ThreadId, PendingSubagentRequest> {
  const byParent = new Map<ThreadId, PendingSubagentRequest>();
  for (const thread of threads) {
    if (thread.lineage.relationshipToParent !== "subagent") continue;
    const parentId = thread.lineage.parentThreadId;
    if (!parentId) continue;
    const req = thread.pendingRuntimeRequest;
    if (req === null) continue;
    const childLive =
      thread.activityRunStatus !== undefined
        ? thread.activityRunStatus !== null
        : thread.status === "preparing" ||
          thread.status === "starting" ||
          thread.status === "running" ||
          thread.status === "waiting";
    if (!childLive && req.kind === "user_input") continue;
    if (req.kind === "auth_refresh") continue;
    const next: PendingSubagentRequest = req.kind === "user_input" ? "user_input" : "approval";
    const existing = byParent.get(parentId);
    if (existing !== "approval") byParent.set(parentId, next);
  }
  return byParent;
}

const VALID_CONNECTION_PHASES = new Set<NonNullable<EnvironmentThreadShell["connectionPhase"]>>([
  "connected",
  "connecting",
  "reconnecting",
  "available",
  "offline",
  "error",
  "unsupported",
]);

function toConnectionPhase(value: string | undefined): EnvironmentThreadShell["connectionPhase"] {
  if (value === undefined) return undefined;
  return VALID_CONNECTION_PHASES.has(value as NonNullable<EnvironmentThreadShell["connectionPhase"]>)
    ? (value as NonNullable<EnvironmentThreadShell["connectionPhase"]>)
    : undefined;
}

/** Wraps upstream `presentThreadShell` with connection phase and rolled-up subagent request state. */
export function presentAgentThread(
  environmentId: EnvironmentId,
  thread: OrchestrationV2ThreadShell,
  pendingSubagentRequest: PendingSubagentRequest | null,
  connectionPhase: string | undefined,
): EnvironmentThreadShell {
  const presented = presentThreadShell(environmentId, thread, pendingSubagentRequest);
  const phase = toConnectionPhase(connectionPhase);
  return phase === undefined ? presented : { ...presented, connectionPhase: phase };
}

function isLatestRunSettled(thread: Pick<EnvironmentThreadShell, "latestRun" | "runtime">): boolean {
  const run = thread.latestRun;
  if (run === null) return false;
  if (
    run.status === "preparing" ||
    run.status === "queued" ||
    run.status === "starting" ||
    run.status === "running" ||
    run.status === "waiting"
  ) {
    return false;
  }
  return thread.runtime?.activeRunId !== run.runId;
}

/**
 * Whether the thread has a terminal successful completion newer than `lastVisitedAt`.
 * Interrupted, cancelled, stop-requested, and monitor-held wake runs stay quiet.
 */
function hasUnseenAgentCompletion(
  thread: Pick<EnvironmentThreadShell, "latestRun" | "pendingBackgroundTasks" | "source">,
  lastVisitedAt: string | null,
): boolean {
  const run = thread.latestRun;
  if (!run?.completedAt) return false;
  if (run.status === "interrupted" || run.status === "cancelled" || run.status === "failed") return false;
  if (thread.source.latestRunStopRequested === true) return false;
  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) return false;
  if (monitorHoldsWakeCompletion(thread.source)) return false;

  const completedAtMs = Date.parse(run.completedAt);
  if (Number.isNaN(completedAtMs)) return false;
  if (!lastVisitedAt) return false;

  const lastVisitedAtMs = Date.parse(lastVisitedAt);
  if (Number.isNaN(lastVisitedAtMs)) return true;
  return completedAtMs > lastVisitedAtMs;
}

/**
 * Classifies a presented T3 thread shell into one canonical sidebar status, matching upstream
 * T3's urgency ladder: approval/input/request > connection > preparing/working/waiting >
 * limited/unseen-failed > plan_ready > done (unread) > idle.
 */
export function resolveAgentThreadStatus(
  thread: EnvironmentThreadShell,
  localLastVisitedAt?: string,
): AgentThreadStatus {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") return "approval";
  if (thread.hasPendingUserInput || thread.pendingSubagentRequest === "user_input") return "input";
  if ((thread.pendingGuestMessageCount ?? 0) > 0) return "request";

  const connectionStatus = resolveThreadConnectionStatus(thread);
  if (connectionStatus !== null) return connectionStatus;

  if (thread.runtime?.status === "running" && thread.blockedOnThreadWait === true) return "waiting";
  if (thread.runtime?.status === "preparing") return "preparing";
  if (
    thread.runtime !== null &&
    (thread.runtime.status === "queued" ||
      thread.runtime.status === "starting" ||
      thread.runtime.status === "running" ||
      thread.runtime.status === "waiting")
  ) {
    return "working";
  }
  if (thread.runtime?.status === "idle") return "waiting";
  if (thread.remoteWorking) return "working";

  const lastVisitedAt = resolveEffectiveLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt);

  if (thread.runtime?.status === "failed") {
    if (thread.runtime.lastErrorClass === "usage_limit") return "limited";
    if (thread.latestRun?.status !== "failed") return "failed";
    return hasUnseenRunFailure({ latestRun: thread.latestRun, lastVisitedAt }) ? "failed" : "idle";
  }

  if (backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) return "waiting";

  if (thread.interactionMode === "plan" && isLatestRunSettled(thread) && thread.hasActionableProposedPlan) {
    return "plan_ready";
  }

  if (hasUnseenAgentCompletion(thread, lastVisitedAt)) return "done";

  return "idle";
}

export function agentStatusNeedsAttention(status: AgentThreadStatus): boolean {
  return (
    status === "approval" ||
    status === "input" ||
    status === "request" ||
    status === "failed" ||
    status === "limited" ||
    status === "plan_ready"
  );
}

/**
 * Summarizes the highest-urgency agent status inside a collapsed task or split group.
 * Priority: attention (input/approval/request/limited/plan_ready) > failed > done > working.
 */
export function rollupAgentStatuses(statuses: readonly AgentThreadStatus[]): AgentStatusRollup | null {
  let attention = 0;
  let failed = 0;
  let done = 0;
  let working = 0;
  for (const status of statuses) {
    if (
      status === "input" ||
      status === "approval" ||
      status === "request" ||
      status === "limited" ||
      status === "plan_ready"
    ) {
      attention += 1;
    } else if (status === "failed") {
      failed += 1;
    } else if (status === "done") {
      done += 1;
    } else if (status === "working" || status === "preparing") {
      working += 1;
    }
  }
  if (attention > 0) return { kind: "attention", count: attention };
  if (failed > 0) return { kind: "failed", count: failed };
  if (done > 0) return { kind: "done", count: done };
  if (working > 0) return { kind: "working", count: working };
  return null;
}

interface RawUserInputQuestion {
  readonly header?: string | undefined;
  readonly question: string;
}

export interface RawUserInputLike {
  readonly questions: readonly RawUserInputQuestion[];
}

/** Collapses line breaks and repeated spaces into clean single-spaced preview prose. */
function normalizeQuestionText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

/** Extracts the first pending question and count of remaining questions for compact sidebar preview. */
export function formatQuestionPreview(userInputs: readonly RawUserInputLike[]): AgentQuestionPreview | null {
  const allQuestions: string[] = [];
  for (const input of userInputs) {
    for (const q of input.questions) {
      const normalized = normalizeQuestionText(q.question);
      if (normalized.length > 0) allQuestions.push(normalized);
      else if (q.header) {
        const header = normalizeQuestionText(q.header);
        if (header.length > 0) allQuestions.push(header);
      }
    }
  }
  const first = allQuestions[0];
  if (!first) return null;
  return {
    text: first,
    extraCount: Math.max(0, allQuestions.length - 1),
  };
}

export interface AgentStatusVisual {
  /** Whether the title reads at full foreground (`text-foreground`) vs receded (`text-muted-foreground`). */
  readonly emphasis: "strong" | "receded";
}

/** Shared title-emphasis grammar for an agent thread row across both Timeline and All views. */
export function agentStatusVisual(status: AgentThreadStatus): AgentStatusVisual {
  switch (status) {
    case "approval":
    case "input":
    case "request":
    case "limited":
    case "failed":
    case "done":
    case "plan_ready":
      return { emphasis: "strong" };
    case "working":
    case "preparing":
    case "waiting":
    case "connecting":
    case "reconnecting":
    case "offline":
    case "idle":
      return { emphasis: "receded" };
  }
}

export { resolveThreadWorkingStartedAt };
