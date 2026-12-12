/**
 * Pure aggregation of T3 subscription usage limits across connected machines (direct providers,
 * CLIProxy hubs, and custom HTTP quota sources), reusing T3's pooling, deduplication, and pace math.
 */
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  type LimitAccount,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";

export type AgentUsageLimitPace = "ahead" | "on" | "under";
export type AgentUsageLimitTone = "neutral" | "warn" | "critical";

export interface AgentUsageLimitWindow {
  readonly id: string;
  readonly kind: "session" | "weekly" | "monthly" | "other";
  readonly label: string;
  readonly remainingPercent: number;
  readonly paceRemainingPercent: number | null;
  readonly pace: AgentUsageLimitPace | null;
  readonly resetsAt?: string;
}

export interface AgentUsageLimitPlan {
  readonly id: string;
  readonly driver: string;
  readonly label: string;
  readonly primaryWindow: AgentUsageLimitWindow;
  readonly windows: readonly AgentUsageLimitWindow[];
  readonly tone: AgentUsageLimitTone;
  readonly resetCreditsCount: number;
  readonly resetCreditsLabel?: string;
  readonly resetCreditsNextExpiresAt?: string;
  readonly sourceLabel?: string;
  readonly environmentId?: string;
  readonly accountCount: number;
  readonly checkedAt?: string;
}

const KIND_RANK: Record<AgentUsageLimitWindow["kind"], number> = {
  session: 0,
  weekly: 1,
  monthly: 2,
  other: 3,
};

const DRIVER_ORDER: Record<string, number> = {
  claudeAgent: 0,
  codex: 1,
  cursor: 2,
  opencode: 3,
  muse: 4,
  grok: 5,
};

function sanitizeLabel(label: string): string {
  return label.replace(/\s*[·—]\s*/g, ", ").trim();
}

function windowTone(w: AgentUsageLimitWindow): AgentUsageLimitTone {
  if (w.remainingPercent <= 5) return "critical";
  if (w.remainingPercent <= 20 || w.pace === "ahead") return "warn";
  return "neutral";
}

function pickPrimaryWindow(windows: readonly AgentUsageLimitWindow[]): AgentUsageLimitWindow | null {
  const sorted = [...windows].sort((a, b) => {
    const aExhausted = a.remainingPercent === 0 ? 0 : 1;
    const bExhausted = b.remainingPercent === 0 ? 0 : 1;
    if (aExhausted !== bExhausted) return aExhausted - bExhausted;
    const aAhead = a.pace === "ahead" ? 0 : 1;
    const bAhead = b.pace === "ahead" ? 0 : 1;
    if (aAhead !== bAhead) return aAhead - bAhead;
    if (a.remainingPercent !== b.remainingPercent) return a.remainingPercent - b.remainingPercent;
    return KIND_RANK[a.kind] - KIND_RANK[b.kind];
  });
  return sorted[0] ?? null;
}

function toWindow(w: LimitPoolWindow): AgentUsageLimitWindow {
  const earliestReset = w.resets[0]?.at;
  return {
    id: w.id,
    kind: w.kind,
    label: sanitizeLabel(w.label),
    remainingPercent: Math.max(0, Math.min(100, Math.round(w.remainingPercent))),
    paceRemainingPercent: w.paceRemainingPercent,
    pace: w.pace,
    ...(earliestReset !== undefined ? { resetsAt: new Date(earliestReset).toISOString() } : {}),
  };
}

function summarizeCredits(accounts: readonly LimitAccount[]): {
  count: number;
  label?: string;
  nextExpiresAt?: string;
} {
  let count = 0;
  let earliestMs = Number.POSITIVE_INFINITY;
  const optionLabels = new Set<string>();
  for (const account of accounts) {
    const credits = account.limits.resetCredits;
    if (!credits || credits.availableCount <= 0) continue;
    count += credits.availableCount;
    if (credits.nextExpiresAt) {
      const ms = Date.parse(credits.nextExpiresAt);
      if (Number.isFinite(ms) && ms < earliestMs) earliestMs = ms;
    }
    for (const opt of credits.options ?? []) {
      if (opt.availableCount > 0 && opt.label.trim()) optionLabels.add(opt.label.trim());
    }
  }
  if (count === 0) return { count: 0 };
  const singleLabel = optionLabels.size === 1 ? [...optionLabels][0] : undefined;
  return {
    count,
    ...(singleLabel ? { label: singleLabel } : {}),
    ...(Number.isFinite(earliestMs) ? { nextExpiresAt: new Date(earliestMs).toISOString() } : {}),
  };
}

function poolSource(pool: LimitPool): { sourceLabel?: string; environmentId?: string; checkedAt?: string } {
  const envLabels = new Set<string>();
  let firstEnvId: string | undefined;
  let freshestMs = -1;
  let checkedAt: string | undefined;
  for (const account of pool.accounts) {
    for (const env of account.environments) {
      envLabels.add(env.label);
      firstEnvId ??= env.environmentId;
    }
    if (account.sourceLabel) envLabels.add(account.sourceLabel);
    const ms = Date.parse(account.limits.checkedAt);
    if (Number.isFinite(ms) && ms > freshestMs) {
      freshestMs = ms;
      checkedAt = account.limits.checkedAt;
    }
  }
  const labels = [...envLabels];
  return {
    ...(labels.length > 0 ? { sourceLabel: labels.join(", ") } : {}),
    ...(firstEnvId ? { environmentId: firstEnvId } : {}),
    ...(checkedAt ? { checkedAt } : {}),
  };
}

/** Pure builder converting T3 environment presentations into compact, pooled usage-limit plans. */
export function buildUsageLimitPlans(
  presentations: LimitPresentations,
  now = Date.now(),
): readonly AgentUsageLimitPlan[] {
  const accounts = collectLimitAccounts(presentations);
  const pools = collectLimitPools(accounts, now);
  const plans: AgentUsageLimitPlan[] = [];

  for (const pool of pools) {
    const rawWindows = displayLimitWindows(pool);
    if (rawWindows.length === 0) continue;
    const windows = rawWindows.map(toWindow);
    const primaryWindow = pickPrimaryWindow(windows);
    if (!primaryWindow) continue;
    const credits = summarizeCredits(pool.accounts);
    const meta = poolSource(pool);
    const singleName = pool.accounts.length === 1 ? (pool.accounts[0]?.displayName ?? null) : null;
    const label = sanitizeLabel(singleName ?? PROVIDER_DISPLAY_NAMES[pool.driver] ?? pool.driver);
    plans.push({
      id: `pool:${pool.driver}`,
      driver: pool.driver,
      label,
      primaryWindow,
      windows,
      tone: windowTone(primaryWindow),
      resetCreditsCount: credits.count,
      ...(credits.label ? { resetCreditsLabel: credits.label } : {}),
      ...(credits.nextExpiresAt ? { resetCreditsNextExpiresAt: credits.nextExpiresAt } : {}),
      ...(meta.sourceLabel ? { sourceLabel: meta.sourceLabel } : {}),
      ...(meta.environmentId ? { environmentId: meta.environmentId } : {}),
      accountCount: pool.accounts.length,
      ...(meta.checkedAt ? { checkedAt: meta.checkedAt } : {}),
    });
  }

  for (const source of collectHttpQuotaSources(presentations)) {
    for (const account of source.quotaAccounts ?? []) {
      const windows: AgentUsageLimitWindow[] = account.windows.map((w) => ({
        id: w.id,
        kind: w.kind,
        label: sanitizeLabel(w.label),
        remainingPercent: Math.max(0, Math.min(100, Math.round(100 - w.usedPercent))),
        paceRemainingPercent: null,
        pace: null,
        ...(w.resetsAt ? { resetsAt: w.resetsAt } : {}),
      }));
      const primaryWindow = pickPrimaryWindow(windows);
      if (!primaryWindow) continue;
      plans.push({
        id: `http:${source.key}:${account.id}`,
        driver: "http",
        label: sanitizeLabel(account.label),
        primaryWindow,
        windows,
        tone: windowTone(primaryWindow),
        resetCreditsCount: 0,
        sourceLabel: sanitizeLabel(source.label),
        accountCount: 1,
        checkedAt: source.checkedAt,
      });
    }
  }

  return plans.sort(
    (a, b) => (DRIVER_ORDER[a.driver] ?? 99) - (DRIVER_ORDER[b.driver] ?? 99) || a.label.localeCompare(b.label),
  );
}
