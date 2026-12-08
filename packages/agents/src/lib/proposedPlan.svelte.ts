/**
 * Reactive controller for executing interactive `proposed_plan` actions (`Implement plan` / `Proceed`).
 */
import type {
  EnvironmentId,
  OrchestrationV2ThreadProjection,
  PlanId,
  ProviderInteractionMode,
  RunId,
  ThreadId,
} from "@t3tools/contracts";

import { nav } from "../keys/nav.svelte";
import { copy } from "./copy";
import type { ProposedPlanActionContext, ProposedPlanActionKind, ProposedPlanTurnItem } from "./proposedPlan";
import { executeProposedPlan } from "./t3ThreadActions";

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
        markdown: item.markdown,
        kind,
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
