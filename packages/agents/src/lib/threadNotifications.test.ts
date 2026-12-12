import { describe, expect, it } from "vitest";

import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { createAgentNotificationTracker, type NotificationCheckContext } from "./threadNotifications";
import type { AgentThreadSummary } from "./threadSummaries";

const BODIES = {
  done: "Finished and ready for review",
  approval: "Waiting for your approval",
  input: "Waiting for your answer",
  failed: "Run failed",
};

function makeSummary(id: string, overrides: Partial<AgentThreadSummary> = {}): AgentThreadSummary {
  return {
    key: `env-1/${id}`,
    environmentId: "env-1" as EnvironmentId,
    threadId: id as ThreadId,
    title: `Thread ${id}`,
    projectName: "note-agent",
    machineLabel: "local",
    archived: false,
    status: "working",
    needsAttention: false,
    questionPreview: null,
    workingStartedAt: "2026-12-11T10:00:00.000Z",
    completedAt: null,
    updatedAt: "2026-12-11T10:00:00.000Z",
    lastVisitedAt: "2026-12-11T10:00:00.000Z",
    pendingRequestId: null,
    isBackgroundWake: false,
    stopRequested: false,
    ...overrides,
  };
}

function makeCtx(overrides: Partial<NotificationCheckContext> = {}): NotificationCheckContext {
  return {
    scope: "current_task",
    currentTaskThreadKeys: new Set(["env-1/t1"]),
    focusedThreadKey: null,
    windowFocused: false,
    bodies: BODIES,
    ...overrides,
  };
}

describe("createAgentNotificationTracker", () => {
  it("stays silent on first sighting and fires when a thread in the current task finishes or asks a question", () => {
    const tracker = createAgentNotificationTracker();
    const initial = [makeSummary("t1", { status: "working" }), makeSummary("t2", { status: "working" })];
    expect(tracker.observe(initial, makeCtx())).toEqual([]);

    // Both finish; only t1 is in current task, so only t1 notifies.
    const finished = [
      makeSummary("t1", { status: "done", completedAt: "2026-12-11T10:02:00.000Z" }),
      makeSummary("t2", { status: "done", completedAt: "2026-12-11T10:02:00.000Z" }),
    ];
    const alerts = tracker.observe(finished, makeCtx());
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.threadId).toBe("t1");
    expect(alerts[0]?.kind).toBe("done");
  });

  it("includes the actual question preview text for input notifications", () => {
    const tracker = createAgentNotificationTracker();
    tracker.observe([makeSummary("t1", { status: "working" })], makeCtx());

    const alerts = tracker.observe(
      [
        makeSummary("t1", {
          status: "input",
          pendingRequestId: "req-1",
          questionPreview: { text: "Should we drop the robot icon?", extraCount: 0 },
        }),
      ],
      makeCtx(),
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.kind).toBe("input");
    expect(alerts[0]?.body).toBe("Should we drop the robot icon?");
  });

  it("respects scope=all, scope=off, and suppresses notifications for the already-focused thread", () => {
    const tracker = createAgentNotificationTracker();
    tracker.observe([makeSummary("t2", { status: "working" })], makeCtx({ scope: "all" }));

    // Focused + window focused -> suppressed
    expect(
      tracker.observe(
        [makeSummary("t2", { status: "done", completedAt: "2026-12-11T10:03:00.000Z" })],
        makeCtx({ scope: "all", focusedThreadKey: "env-1/t2", windowFocused: true }),
      ),
    ).toEqual([]);

    // Next completion while unfocused + scope=all -> notifies
    const alerts = tracker.observe(
      [makeSummary("t2", { status: "done", completedAt: "2026-12-11T10:05:00.000Z" })],
      makeCtx({ scope: "all", focusedThreadKey: "env-1/t2", windowFocused: false }),
    );
    expect(alerts).toHaveLength(1);

    // scope=off -> silent
    expect(
      tracker.observe(
        [makeSummary("t2", { status: "approval", pendingRequestId: "req-9" })],
        makeCtx({ scope: "off" }),
      ),
    ).toEqual([]);
  });
});
