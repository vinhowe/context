/**
 * Pure helpers for interactive `proposed_plan` items: status resolution, prompt generation,
 * action eligibility, and collapsible preview thresholds.
 */
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";
import type {
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  PlanId,
  ProviderInteractionMode,
  RunId,
} from "@t3tools/contracts";

export type ProposedPlanTurnItem = Extract<
  OrchestrationV2ProjectedTurnItem["item"],
  { readonly type: "proposed_plan" }
>;

export type ProposedPlanActionKind = "implement" | "proceed";
export type ProposedPlanStatus = OrchestrationV2PlanArtifact["status"];

export const PLAN_IMPLEMENTATION_PROMPT_PREFIX = "PLEASE IMPLEMENT THIS PLAN:\n";
export const PLAN_PROCEED_PROMPT = "Proceed with the plan.";

export interface ProposedPlanActionContext {
  readonly projection: Pick<OrchestrationV2ThreadProjection, "plans"> | undefined;
  readonly runId: RunId | null;
  readonly interactionMode: ProviderInteractionMode;
  readonly busyPlanId: PlanId | null;
  readonly errorPlanId: PlanId | null;
  readonly errorMessage: string | null;
  readonly onExecute: (item: ProposedPlanTurnItem, kind: ProposedPlanActionKind) => void;
}

/** Builds the user message dispatched when accepting a proposed plan. */
export function buildPlanActionPrompt(markdown: string, kind: ProposedPlanActionKind): string {
  if (kind === "proceed") return PLAN_PROCEED_PROMPT;
  return `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${markdown.trim()}`;
}

/** Resolves a proposed plan item's current status from the thread projection. */
export function proposedPlanStatus(
  item: Pick<ProposedPlanTurnItem, "planId" | "streaming">,
  projection: Pick<OrchestrationV2ThreadProjection, "plans"> | undefined,
): ProposedPlanStatus {
  const match = projection?.plans.find((plan) => plan.id === item.planId && plan.kind === "proposed_plan");
  if (match) return match.status;
  return item.streaming ? "draft" : "active";
}

/** Whether Implement plan / Proceed actions should be enabled for this proposed plan item. */
export function canActOnProposedPlan(input: {
  readonly item: Pick<ProposedPlanTurnItem, "markdown" | "streaming">;
  readonly visibility: OrchestrationV2ProjectedTurnItem["visibility"];
  readonly status: ProposedPlanStatus;
  readonly runId: RunId | null;
}): boolean {
  if (input.visibility !== "local") return false;
  if (input.item.streaming || input.item.markdown.trim().length === 0) return false;
  if (input.status !== "active") return false;
  return input.runId === null;
}

/** Extracts the plan's heading title, or null when no heading is present. */
export function resolvePlanTitle(markdown: string): string | null {
  return proposedPlanTitle(markdown);
}

/** Matches upstream T3 Code's collapse threshold for long proposed plans. */
export function shouldCollapsePlan(markdown: string): boolean {
  return markdown.length > 900 || markdown.split("\n").length > 20;
}
