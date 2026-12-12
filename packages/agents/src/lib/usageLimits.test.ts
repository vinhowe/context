import { describe, expect, it } from "vitest";
import {
  ProviderDriverKind,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { LimitPresentations } from "@t3tools/shared/usageLimits";

import { buildUsageLimitPlans } from "./usageLimitsModel";

const ENV_NEUTRON = "env:neutron" as EnvironmentId;
const ENV_PHOTON = "env:photon" as EnvironmentId;
const CLAUDE = ProviderDriverKind.make("claudeAgent");
const CODEX = ProviderDriverKind.make("codex");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "driver" | "instanceId" | "displayName">,
): ServerProvider {
  return {
    provider: overrides.driver,
    enabled: true,
    installed: true,
    status: "ready",
    version: "1.0.0",
    checkedAt: "2026-12-11T23:12:59.000Z",
    auth: { status: "authenticated", email: "vin@example.com" },
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  } as ServerProvider;
}

describe("buildUsageLimitPlans", () => {
  const now = Date.parse("2026-12-12T00:00:00.000Z");

  it("pools and deduplicates accounts across machines, strips centered dots, and ignores providers without quota windows", () => {
    const claude = makeProvider({
      driver: CLAUDE,
      instanceId: "claudeAgent" as ProviderInstanceId,
      displayName: "Claude",
      usageLimits: {
        checkedAt: "2026-12-11T23:12:59.000Z",
        windows: [
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 12,
            resetsAt: "2026-12-15T10:00:00.000Z",
            windowDurationMins: 10080,
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Weekly · Fable",
            usedPercent: 0,
            resetsAt: "2026-12-15T10:00:00.000Z",
            windowDurationMins: 10080,
          },
        ],
        resetCredits: {
          availableCount: 1,
          nextExpiresAt: "2027-03-09T07:59:00.000Z",
          options: [
            {
              creditId: "launch-fable",
              label: "Fable reset",
              description: "Refills Fable.",
              availableCount: 1,
            },
          ],
        },
      },
    });
    const codex = makeProvider({
      driver: CODEX,
      instanceId: "codex" as ProviderInstanceId,
      displayName: "Codex",
      usageLimits: {
        checkedAt: "2026-12-11T23:12:58.000Z",
        windows: [
          {
            id: "primary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 1,
            resetsAt: "2026-12-18T00:00:00.000Z",
            windowDurationMins: 10080,
          },
        ],
        resetCredits: {
          availableCount: 2,
          nextExpiresAt: "2026-12-12T22:00:00.000Z",
        },
      },
    });
    const antigravity = makeProvider({
      driver: ANTIGRAVITY,
      instanceId: "antigravity" as ProviderInstanceId,
      displayName: "Antigravity",
    });

    const presentations: LimitPresentations = new Map([
      [
        ENV_NEUTRON,
        { entry: { target: { label: "neutron" } }, serverConfig: { providers: [claude, codex, antigravity] } },
      ],
      [ENV_PHOTON, { entry: { target: { label: "photon" } }, serverConfig: { providers: [claude] } }],
    ]);

    const plans = buildUsageLimitPlans(presentations, now);
    expect(plans.map((p) => p.driver)).toEqual(["claudeAgent", "codex"]);

    const claudePlan = plans[0]!;
    expect(claudePlan.accountCount).toBe(1);
    expect(claudePlan.primaryWindow.remainingPercent).toBe(88);
    expect(claudePlan.tone).toBe("neutral");
    expect(claudePlan.windows.map((w) => w.label)).toEqual(["Weekly", "Weekly, Fable"]);
    expect(claudePlan.resetCreditsCount).toBe(1);
    expect(claudePlan.resetCreditsLabel).toBe("Fable reset");
    expect(claudePlan.sourceLabel).toBe("neutron, photon");

    const codexPlan = plans[1]!;
    expect(codexPlan.primaryWindow.remainingPercent).toBe(99);
    expect(codexPlan.resetCreditsCount).toBe(2);
    expect(codexPlan.resetCreditsNextExpiresAt).toBe("2026-12-12T22:00:00.000Z");
  });

  it("prioritizes exhausted and ahead-of-pace windows as primary with critical/warn tones", () => {
    const busyClaude = makeProvider({
      driver: CLAUDE,
      instanceId: "claudeAgent" as ProviderInstanceId,
      displayName: "Claude",
      usageLimits: {
        checkedAt: "2026-12-12T00:00:00.000Z",
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 82,
            resetsAt: "2026-12-12T03:00:00.000Z",
            windowDurationMins: 300,
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 40,
            resetsAt: "2026-12-15T00:00:00.000Z",
            windowDurationMins: 10080,
          },
        ],
      },
    });
    const maxedCodex = makeProvider({
      driver: CODEX,
      instanceId: "codex" as ProviderInstanceId,
      displayName: "Codex",
      usageLimits: {
        checkedAt: "2026-12-12T00:00:00.000Z",
        windows: [
          {
            id: "primary",
            kind: "session",
            label: "Session",
            usedPercent: 100,
            resetsAt: "2026-12-12T04:00:00.000Z",
            windowDurationMins: 300,
          },
          {
            id: "secondary",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 55,
            resetsAt: "2026-12-15T00:00:00.000Z",
            windowDurationMins: 10080,
          },
        ],
      },
    });

    const presentations: LimitPresentations = new Map([
      [ENV_NEUTRON, { entry: { target: { label: "neutron" } }, serverConfig: { providers: [busyClaude, maxedCodex] } }],
    ]);

    const plans = buildUsageLimitPlans(presentations, now);
    expect(plans[0]?.primaryWindow.label).toBe("Session");
    expect(plans[0]?.primaryWindow.remainingPercent).toBe(18);
    expect(plans[0]?.tone).toBe("warn");

    expect(plans[1]?.primaryWindow.label).toBe("Session");
    expect(plans[1]?.primaryWindow.remainingPercent).toBe(0);
    expect(plans[1]?.tone).toBe("critical");
  });
});
