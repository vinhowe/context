/**
 * Pure state-transition detector for agent desktop notifications.
 * Establishes a silent baseline on first sighting so launch and reconnect never spam,
 * then emits alerts when a thread transitions into needing attention or completes a turn.
 */
import type { AgentNotificationScope } from "./notificationPrefs.svelte";
import type { AgentThreadStatus } from "./threadStatus";
import type { AgentThreadSummary } from "./threadSummaries";

export type AgentNotificationKind = "input" | "approval" | "done" | "failed";

export interface AgentDesktopNotification {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
  readonly kind: AgentNotificationKind;
}

interface ThreadMemory {
  readonly status: AgentThreadStatus;
  readonly pendingRequestId: string | null;
  readonly handledCompletedAt: string | null;
}

export interface NotificationCheckContext {
  readonly scope: AgentNotificationScope;
  /** Keys (`${environmentId}/${threadId}`) belonging to the active task, or null when no task is active. */
  readonly currentTaskThreadKeys: ReadonlySet<string> | null;
  /** Currently focused agent thread key on stage, if any. */
  readonly focusedThreadKey: string | null;
  /** Whether the host window currently has OS focus. */
  readonly windowFocused: boolean;
  readonly bodies: {
    readonly done: string;
    readonly approval: string;
    readonly input: string;
    readonly failed: string;
  };
}

function isInNotificationScope(
  threadKey: string,
  scope: AgentNotificationScope,
  currentTaskThreadKeys: ReadonlySet<string> | null,
): boolean {
  if (scope === "off") return false;
  if (scope === "all") return true;
  if (currentTaskThreadKeys === null) return false;
  return currentTaskThreadKeys.has(threadKey);
}

function completedAtAfter(next: string | null | undefined, prev: string | null): boolean {
  if (!next) return false;
  if (!prev) return true;
  const nextMs = Date.parse(next);
  const prevMs = Date.parse(prev);
  if (Number.isNaN(nextMs) || Number.isNaN(prevMs)) return next !== prev;
  return nextMs > prevMs;
}

/**
 * Stateful transition gate: call `observe(threads, ctx)` whenever reactive thread summaries update.
 * Returns any fresh notifications to display immediately.
 */
export function createAgentNotificationTracker() {
  const memory = new Map<string, ThreadMemory>();

  return {
    observe(
      threads: readonly AgentThreadSummary[],
      ctx: NotificationCheckContext,
    ): readonly AgentDesktopNotification[] {
      const alerts: AgentDesktopNotification[] = [];
      const seenKeys = new Set<string>();

      for (const thread of threads) {
        if (thread.archived) continue;
        seenKeys.add(thread.key);
        const status: AgentThreadStatus = thread.status ?? "idle";
        const requestId = thread.pendingRequestId ?? null;
        const completedAt = thread.completedAt ?? null;
        const prior = memory.get(thread.key);

        const nextHandled =
          prior === undefined
            ? completedAt
            : completedAtAfter(completedAt, prior.handledCompletedAt) &&
                (status === "done" || status === "idle" || status === "failed" || status === "plan_ready")
              ? completedAt
              : prior.handledCompletedAt;

        memory.set(thread.key, {
          status,
          pendingRequestId: requestId,
          handledCompletedAt: nextHandled,
        });

        // First sighting establishes a silent baseline.
        if (prior === undefined) continue;

        // Suppress if the user is actively looking at this exact thread right now.
        if (ctx.windowFocused && ctx.focusedThreadKey === thread.key) continue;

        if (!isInNotificationScope(thread.key, ctx.scope, ctx.currentTaskThreadKeys)) continue;

        // 1. Fresh approval or input request
        if (
          (status === "approval" || status === "input") &&
          (prior.status !== status || (requestId !== null && requestId !== prior.pendingRequestId))
        ) {
          const body = status === "input" ? (thread.questionPreview?.text ?? ctx.bodies.input) : ctx.bodies.approval;
          alerts.push({
            key: `${thread.key}:${status}:${requestId ?? completedAt ?? "req"}`,
            environmentId: thread.environmentId,
            threadId: thread.threadId,
            title: thread.title,
            body,
            kind: status,
          });
          continue;
        }

        // 2. Fresh run failure
        if (
          status === "failed" &&
          prior.status !== "failed" &&
          completedAtAfter(completedAt, prior.handledCompletedAt)
        ) {
          alerts.push({
            key: `${thread.key}:failed:${completedAt ?? "err"}`,
            environmentId: thread.environmentId,
            threadId: thread.threadId,
            title: thread.title,
            body: ctx.bodies.failed,
            kind: "failed",
          });
          continue;
        }

        // 3. Fresh completion (excluding stopped turns and progress monitor wakes)
        const becameDone =
          (status === "done" || status === "plan_ready") &&
          !thread.stopRequested &&
          !thread.isBackgroundWake &&
          completedAtAfter(completedAt, prior.handledCompletedAt);
        if (becameDone) {
          alerts.push({
            key: `${thread.key}:done:${completedAt ?? "done"}`,
            environmentId: thread.environmentId,
            threadId: thread.threadId,
            title: thread.title,
            body: ctx.bodies.done,
            kind: "done",
          });
        }
      }

      for (const key of memory.keys()) {
        if (!seenKeys.has(key)) memory.delete(key);
      }

      return alerts;
    },
    reset(): void {
      memory.clear();
    },
  };
}
