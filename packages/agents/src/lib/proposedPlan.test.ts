import { PlanId, RunId, type OrchestrationV2PlanArtifact } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  buildPlanActionPrompt,
  canActOnProposedPlan,
  PLAN_IMPLEMENTATION_PROMPT_PREFIX,
  PLAN_PROCEED_PROMPT,
  proposedPlanStatus,
  resolvePlanTitle,
  shouldCollapsePlan,
} from "./proposedPlan.svelte";

const PLAN_1 = PlanId.make("plan-1");
const PLAN_2 = PlanId.make("plan-2");

function makePlanRecord(id: PlanId, status: OrchestrationV2PlanArtifact["status"]): OrchestrationV2PlanArtifact {
  return {
    id,
    kind: "proposed_plan",
    status,
  } as unknown as OrchestrationV2PlanArtifact;
}

describe("buildPlanActionPrompt", () => {
  it("prefixes trimmed plan markdown for implement", () => {
    expect(buildPlanActionPrompt("  # Plan\n- Step 1\n", "implement")).toBe(
      `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}# Plan\n- Step 1`,
    );
  });

  it("uses concise continuation text for proceed", () => {
    expect(buildPlanActionPrompt("# Plan", "proceed")).toBe(PLAN_PROCEED_PROMPT);
  });
});

describe("proposedPlanStatus", () => {
  it("reads status from matching projection plan artifact", () => {
    const projection = { plans: [makePlanRecord(PLAN_1, "completed"), makePlanRecord(PLAN_2, "superseded")] };
    expect(proposedPlanStatus({ planId: PLAN_1, streaming: false }, projection)).toBe("completed");
    expect(proposedPlanStatus({ planId: PLAN_2, streaming: false }, projection)).toBe("superseded");
  });

  it("defaults to draft while streaming and active once settled when projection lacks an entry", () => {
    expect(proposedPlanStatus({ planId: PLAN_1, streaming: true }, undefined)).toBe("draft");
    expect(proposedPlanStatus({ planId: PLAN_1, streaming: false }, { plans: [] })).toBe("active");
  });
});

describe("canActOnProposedPlan", () => {
  const base = {
    item: { markdown: "# Plan\n- Do work", streaming: false },
    visibility: "local" as const,
    status: "active" as const,
    runId: null,
  };

  it("allows action for settled active local plans when idle", () => {
    expect(canActOnProposedPlan(base)).toBe(true);
  });

  it("blocks when inherited, streaming, empty, non-active, or while a run is active", () => {
    expect(canActOnProposedPlan({ ...base, visibility: "inherited" })).toBe(false);
    expect(canActOnProposedPlan({ ...base, item: { markdown: "# Plan", streaming: true } })).toBe(false);
    expect(canActOnProposedPlan({ ...base, item: { markdown: "   ", streaming: false } })).toBe(false);
    expect(canActOnProposedPlan({ ...base, status: "completed" })).toBe(false);
    expect(canActOnProposedPlan({ ...base, status: "superseded" })).toBe(false);
    expect(canActOnProposedPlan({ ...base, runId: RunId.make("run-1") })).toBe(false);
  });
});

describe("resolvePlanTitle & shouldCollapsePlan", () => {
  it("extracts leading heading title when present", () => {
    expect(resolvePlanTitle("# Refactor Sync\n\nDetails")).toBe("Refactor Sync");
    expect(resolvePlanTitle("Plain body without heading")).toBeNull();
  });

  it("flags plans exceeding 900 chars or 20 lines as collapsible", () => {
    expect(shouldCollapsePlan("Short plan")).toBe(false);
    expect(shouldCollapsePlan("a".repeat(901))).toBe(true);
    expect(shouldCollapsePlan(Array.from({ length: 21 }, (_, i) => `line ${String(i)}`).join("\n"))).toBe(true);
  });
});
