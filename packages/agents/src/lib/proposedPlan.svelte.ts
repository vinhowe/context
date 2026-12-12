/**
 * Helpers and reactive controller for interactive `proposed_plan` items (`Implement plan` / `Proceed`).
 */
import type {
  EnvironmentId,
  OrchestrationV2PlanArtifact,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2ThreadProjection,
  PlanId,
  ProviderInteractionMode,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { proposedPlanTitle } from "@t3tools/shared/proposedPlanText";

import { nav } from "../keys/nav.svelte";
import { copy } from "./copy";
import { executeProposedPlan } from "./t3";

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

export function buildPlanActionPrompt(markdown: string, kind: ProposedPlanActionKind): string {
  if (kind === "proceed") return PLAN_PROCEED_PROMPT;
  return `${PLAN_IMPLEMENTATION_PROMPT_PREFIX}${markdown.trim()}`;
}

export function proposedPlanStatus(
  item: Pick<ProposedPlanTurnItem, "planId" | "streaming">,
  projection: Pick<OrchestrationV2ThreadProjection, "plans"> | undefined,
): ProposedPlanStatus {
  const match = projection?.plans.find((plan) => plan.id === item.planId && plan.kind === "proposed_plan");
  if (match) return match.status;
  return item.streaming ? "draft" : "active";
}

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

export function resolvePlanTitle(markdown: string): string | null {
  return proposedPlanTitle(markdown);
}

export function shouldCollapsePlan(markdown: string): boolean {
  return markdown.length > 900 || markdown.split("\n").length > 20;
}

export interface ProposedPlanEnv {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projection: Pick<OrchestrationV2ThreadProjection, "plans"> | undefined;
  readonly runId: RunId | null;
  readonly interactionMode: ProviderInteractionMode;
}

export class ProposedPlanController {
  busyPlanId = $state<PlanId | null>(null);
  errorPlanId = $state<PlanId | null>(null);
  errorMessage = $state<string | null>(null);

  reset(): void {
    this.errorPlanId = null;
    this.errorMessage = null;
  }

  async execute(item: ProposedPlanTurnItem, kind: ProposedPlanActionKind, env: ProposedPlanEnv): Promise<void> {
    if (this.busyPlanId !== null || env.runId !== null) return;
    this.busyPlanId = item.planId;
    this.errorPlanId = null;
    this.errorMessage = null;
    try {
      await executeProposedPlan(env.environmentId, {
        threadId: env.threadId,
        text: buildPlanActionPrompt(item.markdown, kind),
        interactionMode: env.interactionMode,
      });
      nav.message = copy(kind === "implement" ? "agents.plan.started_implement" : "agents.plan.started_proceed");
    } catch (cause: unknown) {
      const error = cause instanceof Error ? cause.message : String(cause);
      this.errorPlanId = item.planId;
      this.errorMessage = error;
      nav.message = copy("agents.plan.action_failed", { error });
    } finally {
      this.busyPlanId = null;
    }
  }

  context(env: ProposedPlanEnv): ProposedPlanActionContext {
    return {
      projection: env.projection,
      runId: env.runId,
      interactionMode: env.interactionMode,
      busyPlanId: this.busyPlanId,
      errorPlanId: this.errorPlanId,
      errorMessage: this.errorMessage,
      onExecute: (item, kind) => void this.execute(item, kind, env),
    };
  }
}
