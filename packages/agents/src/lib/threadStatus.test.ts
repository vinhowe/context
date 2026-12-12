import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vitest";

import type {
  EnvironmentId,
  OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import {
  agentStatusVisual,
  deriveSubagentPendingRequests,
  formatQuestionPreview,
  presentAgentThread,
  resolveAgentThreadStatus,
  rollupAgentStatuses,
} from "./threadStatus";

const ENV = "env-1" as EnvironmentId;
const PROJ = "proj-1" as ProjectId;
const PROV = "prov-1" as ProviderInstanceId;
const ts = (iso: string) => DateTime.makeUnsafe(Date.parse(iso));

function makeShell(overrides: Partial<OrchestrationV2ThreadShell> = {}): OrchestrationV2ThreadShell {
  const base: OrchestrationV2ThreadShell = {
    id: "t-1" as ThreadId,
    projectId: PROJ,
    title: "Test thread",
    providerInstanceId: PROV,
    modelSelection: {
      instanceId: PROV,
      provider: "claudeAgent",
      model: "claude-sonnet",
    } as OrchestrationV2ThreadShell["modelSelection"],
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { relationshipToParent: "root", parentThreadId: null } as unknown as OrchestrationV2ThreadShell["lineage"],
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: "run-1" as RunId,
    latestRunRequestedAt: ts("2026-12-11T10:00:00.000Z"),
    latestRunStartedAt: ts("2026-12-11T10:00:01.000Z"),
    latestRunCompletedAt: ts("2026-12-11T10:01:00.000Z"),
    activeRunId: null,
    status: "completed",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: ts("2026-12-11T10:00:00.000Z"),
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 2,
    visibleItemCount: 2,
    createdAt: ts("2026-12-11T09:59:00.000Z"),
    updatedAt: ts("2026-12-11T10:01:00.000Z"),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
    createdBy: "user",
    creationSource: "web",
  };
  return { ...base, ...overrides };
}

describe("threadStatus", () => {
  it("distinguishes unseen Done completion from seen idle using server or local lastVisitedAt", () => {
    const shell = makeShell({ status: "completed", lastVisitedAt: ts("2026-12-11T10:00:30.000Z") });
    const presented = presentAgentThread(ENV, shell, null, "connected");
    expect(resolveAgentThreadStatus(presented)).toBe("done");

    const visitedShell = makeShell({ status: "completed", lastVisitedAt: ts("2026-12-11T10:02:00.000Z") });
    expect(resolveAgentThreadStatus(presentAgentThread(ENV, visitedShell, null, "connected"))).toBe("idle");

    // Older server without lastVisitedAt falls back to local watermark.
    const legacyShell = makeShell({ status: "completed" });
    delete (legacyShell as { lastVisitedAt?: unknown }).lastVisitedAt;
    const legacyPresented = presentAgentThread(ENV, legacyShell, null, "connected");
    expect(resolveAgentThreadStatus(legacyPresented, "2026-12-11T10:00:30.000Z")).toBe("done");
    expect(resolveAgentThreadStatus(legacyPresented, "2026-12-11T10:02:00.000Z")).toBe("idle");
  });

  it("prioritizes pending user_input and approval ahead of running status", () => {
    const inputShell = makeShell({
      status: "running",
      activeRunId: "run-1" as RunId,
      latestRunCompletedAt: null,
      pendingRuntimeRequest: {
        id: "req-1" as RuntimeRequestId,
        kind: "user_input",
        createdAt: ts("2026-12-11T10:00:40.000Z"),
      },
    });
    expect(resolveAgentThreadStatus(presentAgentThread(ENV, inputShell, null, "connected"))).toBe("input");

    const approvalShell = makeShell({
      status: "running",
      activeRunId: "run-1" as RunId,
      latestRunCompletedAt: null,
      pendingRuntimeRequest: {
        id: "req-2" as RuntimeRequestId,
        kind: "command",
        createdAt: ts("2026-12-11T10:00:45.000Z"),
      },
    });
    expect(resolveAgentThreadStatus(presentAgentThread(ENV, approvalShell, null, "connected"))).toBe("approval");
  });

  it("rolls up child subagent pending requests onto the parent thread", () => {
    const parent = makeShell({
      id: "parent" as ThreadId,
      status: "running",
      activeRunId: "run-1" as RunId,
      latestRunCompletedAt: null,
    });
    const child = makeShell({
      id: "child" as ThreadId,
      status: "running",
      activeRunId: "run-2" as RunId,
      latestRunCompletedAt: null,
      lineage: {
        relationshipToParent: "subagent",
        parentThreadId: "parent" as ThreadId,
      } as unknown as OrchestrationV2ThreadShell["lineage"],
      pendingRuntimeRequest: {
        id: "req-sub" as RuntimeRequestId,
        kind: "user_input",
        createdAt: ts("2026-12-11T10:00:50.000Z"),
      },
    });
    const map = deriveSubagentPendingRequests([parent, child]);
    expect(map.get("parent" as ThreadId)).toBe("user_input");
    expect(
      resolveAgentThreadStatus(presentAgentThread(ENV, parent, map.get("parent" as ThreadId) ?? null, "connected")),
    ).toBe("input");
  });

  it("suppresses Done on interrupted, cancelled, or stop-requested runs", () => {
    const stopped = makeShell({
      status: "completed",
      latestRunStopRequested: true,
      lastVisitedAt: ts("2026-12-11T10:00:00.000Z"),
    });
    expect(resolveAgentThreadStatus(presentAgentThread(ENV, stopped, null, "connected"))).toBe("idle");

    const interrupted = makeShell({
      status: "interrupted",
      lastVisitedAt: ts("2026-12-11T10:00:00.000Z"),
    });
    expect(resolveAgentThreadStatus(presentAgentThread(ENV, interrupted, null, "connected"))).toBe("idle");
  });

  it("normalizes long multi-line questions and counts remaining questions", () => {
    const preview = formatQuestionPreview([
      {
        questions: [
          { header: "Scope", question: "  Should we\n\n  notify   for background panes?  " },
          { header: "Sound", question: "Enable sound by default?" },
          { header: "Third", question: "Also show approvals?" },
        ],
      },
    ]);
    expect(preview).toEqual({
      text: "Should we notify for background panes?",
      extraCount: 2,
    });
    expect(formatQuestionPreview([])).toBeNull();
  });

  it("rolls up collapsed task statuses by urgency (attention > failed > done) and stays quiet when only working", () => {
    expect(rollupAgentStatuses(["idle", "working", "done"])).toEqual({ kind: "done", count: 1 });
    expect(rollupAgentStatuses(["done", "failed", "working"])).toEqual({ kind: "failed", count: 1 });
    expect(rollupAgentStatuses(["failed", "done", "input", "approval"])).toEqual({ kind: "attention", count: 2 });
    expect(rollupAgentStatuses(["working", "preparing", "waiting", "idle"])).toBeNull();
    expect(rollupAgentStatuses(["idle"])).toBeNull();
  });

  it("exposes clear visual emphasis per status", () => {
    expect(agentStatusVisual("input").emphasis).toBe("strong");
    expect(agentStatusVisual("done").emphasis).toBe("strong");
    expect(agentStatusVisual("working").emphasis).toBe("receded");
    expect(agentStatusVisual("idle").emphasis).toBe("receded");
  });
});
