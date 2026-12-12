/**
 * Reactive subscription usage-limit store and refresh trigger across every connected T3 machine.
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { machines } from "./machines";
import { serverConfig } from "./t3";
import { allProviders, refreshProviders } from "./t3Providers";
import { buildUsageLimitPlans, type AgentUsageLimitPlan } from "./usageLimitsModel";

export type {
  AgentUsageLimitPace,
  AgentUsageLimitPlan,
  AgentUsageLimitTone,
  AgentUsageLimitWindow,
} from "./usageLimitsModel";

/** Reactive aggregated usage limits across every connected T3 machine. */
export function agentUsageLimits(now = Date.now()): readonly AgentUsageLimitPlan[] {
  const presentations = new Map<
    EnvironmentId,
    {
      readonly entry: { readonly target: { readonly label: string } };
      readonly serverConfig: {
        readonly providers: ReturnType<typeof allProviders>;
        readonly usageLimitSources?: NonNullable<ReturnType<typeof serverConfig>>["usageLimitSources"];
      } | null;
    }
  >();
  for (const machine of machines()) {
    const cfg = serverConfig(machine.id);
    const providers = allProviders(machine.id);
    if (!cfg && providers.length === 0) continue;
    presentations.set(machine.id, {
      entry: { target: { label: machine.label } },
      serverConfig: {
        providers: providers.length > 0 ? providers : (cfg?.providers ?? []),
        ...(cfg?.usageLimitSources ? { usageLimitSources: cfg.usageLimitSources } : {}),
      },
    });
  }
  return buildUsageLimitPlans(presentations, now);
}

/** Triggers a live provider & usage-limit refresh across every connected T3 machine. */
export async function refreshAgentUsageLimits(): Promise<void> {
  await Promise.allSettled(machines().map((m) => refreshProviders(m.id)));
}
