// Pure grouping, status formatting, and git-ancestry client helpers for the Verify queue.
import {
  parseVerifyBuildStatus,
  type VerifyBuildState,
  type VerifyBuildStatus,
  type VerifyTargetStatus,
} from "@context/issues/client";
import type { Issue, IssueOp } from "@context/issues/core";
import type { IssueAppId } from "./issueApps";

export type { VerifyBuildState, VerifyBuildStatus, VerifyTargetStatus };

export interface BuildInfo {
  readonly runningSha: string | null;
  readonly stagedSha: string | null;
  readonly subject?: string | undefined;
  readonly builtAt?: string | undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function verifyTargetAppLabel(app: string): string {
  if (app === "sidebar") return "Desktop";
  if (app === "canvas-web") return "Canvas";
  if (app === "canvas-ipad") return "iPad";
  return app;
}

export function verifyTargetStateLabel(state: VerifyBuildState): string {
  if (state === "live") return "Live";
  if (state === "staged") return "Restart to test";
  if (state === "not_deployed") return "Not deployed";
  return "Unchecked";
}

export function verifyStatusLabel(state: VerifyBuildState): string {
  if (state === "live") return "Live in this build";
  if (state === "staged") return "Restart to test";
  if (state === "not_deployed") return "Not deployed yet";
  return "";
}

export function verifyTargetTitle(target: VerifyTargetStatus, fixSha?: string): string {
  const parts = [`${verifyTargetAppLabel(target.app)}: ${verifyStatusLabel(target.state) || "Unchecked"}`];
  if (fixSha) parts.push(`fix ${fixSha.slice(0, 7)}`);
  if (target.runningSha) parts.push(`running ${target.runningSha.slice(0, 7)}`);
  if (target.stagedSha) parts.push(`staged ${target.stagedSha.slice(0, 7)}`);
  if (target.device) parts.push(`on ${target.device}`);
  return parts.join(", ");
}

export function verifyStatusTitle(status: VerifyBuildStatus): string {
  if (status.targets && status.targets.length > 1) {
    const parts = status.targets.map((t) => `${verifyTargetAppLabel(t.app)}: ${verifyTargetStateLabel(t.state)}`);
    if (status.fixSha) parts.push(`fix ${status.fixSha.slice(0, 7)}`);
    return parts.join(", ");
  }
  const parts = [verifyStatusLabel(status.state), `target ${status.targetApp}`];
  if (status.fixSha) parts.push(`fix ${status.fixSha.slice(0, 7)}`);
  if (status.runningSha) parts.push(`running ${status.runningSha.slice(0, 7)}`);
  if (status.stagedSha) parts.push(`staged ${status.stagedSha.slice(0, 7)}`);
  if (status.device) parts.push(`on ${status.device}`);
  return parts.filter(Boolean).join(", ");
}

export function verifyDotTone(state: VerifyBuildState): string {
  if (state === "live") return "bg-emerald-500";
  if (state === "staged") return "bg-amber-500";
  if (state === "not_deployed") return "bg-amber-500/45 ring-1 ring-amber-500/70";
  return "";
}

export async function fetchVerifyStatuses(
  baseUrl: string,
  buildInfo: BuildInfo | null,
): Promise<Record<string, VerifyBuildStatus> | null> {
  try {
    const params = new URLSearchParams();
    if (buildInfo?.runningSha) params.set("runningSha", buildInfo.runningSha);
    if (buildInfo?.stagedSha) params.set("stagedSha", buildInfo.stagedSha);
    const qs = params.toString();
    const res = await fetch(`${baseUrl}/issues/verify-status${qs ? `?${qs}` : ""}`);
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (!isRecord(data) || !isRecord(data.statuses)) return null;
    const out: Record<string, VerifyBuildStatus> = {};
    for (const [id, item] of Object.entries(data.statuses)) {
      const parsed = parseVerifyBuildStatus(item);
      if (parsed) out[id] = parsed;
    }
    return out;
  } catch {
    return null;
  }
}

/** Drop cached verify statuses invalidated by an issue's app change or a new verified commit. */
export function pruneStaleVerifyStatuses(
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
  ops: readonly IssueOp[],
): Record<string, VerifyBuildStatus> | null {
  let stale: Set<string> | null = null;
  for (const op of ops) {
    if (op.type !== "update") continue;
    const cached = statuses[op.issueId];
    if (!cached) continue;
    const isStale =
      op.app !== undefined ||
      (op.status === "verify" &&
        Boolean(op.commit) &&
        Boolean(cached.fixSha) &&
        op.commit?.toLowerCase() !== cached.fixSha?.toLowerCase());
    if (!isStale) continue;
    stale ??= new Set();
    stale.add(op.issueId);
  }
  if (!stale) return null;
  const next: Record<string, VerifyBuildStatus> = {};
  for (const [id, status] of Object.entries(statuses)) {
    if (!stale.has(id)) next[id] = status;
  }
  return next;
}

export type VerifyBucket = "live" | "pending" | "unchecked" | "staged" | "not_deployed";
export type VerifyCollapsibleBucket = "staged" | "notDeployed";

export const VERIFY_STAGED_HEADER_ID = "verify:staged";
export const VERIFY_NOT_DEPLOYED_HEADER_ID = "verify:not-deployed";

export function verifyBucketForNavId(id: string | null): VerifyCollapsibleBucket | null {
  if (id === VERIFY_STAGED_HEADER_ID) return "staged";
  if (id === VERIFY_NOT_DEPLOYED_HEADER_ID) return "notDeployed";
  return null;
}

export interface VerifyGroups {
  readonly all: readonly Issue[];
  readonly live: readonly Issue[];
  readonly pending: readonly Issue[];
  readonly unchecked: readonly Issue[];
  readonly staged: readonly Issue[];
  readonly notDeployed: readonly Issue[];
}

export interface VerifyBucketExpanded {
  readonly staged: boolean;
  readonly notDeployed: boolean;
}

function deploymentAppForFilter(appFilter: IssueAppId | null | undefined): string | null {
  if (!appFilter) return null;
  if (appFilter === "canvas") return "canvas-web";
  if (appFilter === "canvas-ipad") return "canvas-ipad";
  if (appFilter === "agents" || appFilter === "sidebar") return "sidebar";
  return appFilter;
}

export function verifyStateForFilter(
  status: VerifyBuildStatus | null | undefined,
  appFilter?: IssueAppId | null,
): VerifyBuildState {
  if (!status) return "unknown";
  const filterApp = deploymentAppForFilter(appFilter);
  if (filterApp && status.targets) {
    const match = status.targets.find((t) => t.app === filterApp);
    if (match) return match.state;
  }
  return status.state;
}

export function verifyBucketFor(
  status: VerifyBuildStatus | null | undefined,
  appFilter?: IssueAppId | null,
): VerifyBucket {
  if (!status) return "pending";
  const state = verifyStateForFilter(status, appFilter);
  if (state === "live") return "live";
  if (state === "staged") return "staged";
  if (state === "not_deployed") return "not_deployed";
  return "unchecked";
}

export function groupVerifyIssues(
  issues: readonly Issue[],
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
  appFilter?: IssueAppId | null,
): VerifyGroups {
  const live: Issue[] = [];
  const pending: Issue[] = [];
  const unchecked: Issue[] = [];
  const staged: Issue[] = [];
  const notDeployed: Issue[] = [];
  for (const issue of issues) {
    const bucket = verifyBucketFor(statuses[issue.id], appFilter);
    if (bucket === "live") live.push(issue);
    else if (bucket === "pending") pending.push(issue);
    else if (bucket === "staged") staged.push(issue);
    else if (bucket === "not_deployed") notDeployed.push(issue);
    else unchecked.push(issue);
  }
  return { all: issues, live, pending, unchecked, staged, notDeployed };
}

export function hasNonLiveVerify(groups: VerifyGroups): boolean {
  return (
    groups.staged.length > 0 || groups.notDeployed.length > 0 || (groups.live.length > 0 && groups.unchecked.length > 0)
  );
}

function isSidebarStaged(status: VerifyBuildStatus | undefined): boolean {
  if (!status) return false;
  if (status.targets && status.targets.length > 0) {
    return status.targets.some((t) => t.app === "sidebar" && t.state === "staged");
  }
  return status.targetApp === "sidebar" && status.state === "staged";
}

export function hasRestartableStaged(
  staged: readonly Issue[],
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
  appFilter?: IssueAppId | null,
): boolean {
  const filterApp = deploymentAppForFilter(appFilter);
  if (filterApp && filterApp !== "sidebar") return false;
  return staged.some((issue) => isSidebarStaged(statuses[issue.id]));
}

export function visibleVerifyIssues(groups: VerifyGroups, expanded: VerifyBucketExpanded): Issue[] {
  if (!hasNonLiveVerify(groups)) return [...groups.all];
  const out: Issue[] = [...groups.live, ...groups.pending, ...groups.unchecked];
  if (expanded.staged) out.push(...groups.staged);
  if (expanded.notDeployed) out.push(...groups.notDeployed);
  return out;
}

/** Navigable row ids in screen order for the Verify tab, including collapsible section headers. */
export function visibleVerifyNavIds(groups: VerifyGroups, expanded: VerifyBucketExpanded): string[] {
  if (!hasNonLiveVerify(groups)) return groups.all.map((issue) => issue.id);
  const ids: string[] = [
    ...groups.live.map((issue) => issue.id),
    ...groups.pending.map((issue) => issue.id),
    ...groups.unchecked.map((issue) => issue.id),
  ];
  if (groups.staged.length > 0) {
    ids.push(VERIFY_STAGED_HEADER_ID);
    if (expanded.staged) ids.push(...groups.staged.map((issue) => issue.id));
  }
  if (groups.notDeployed.length > 0) {
    ids.push(VERIFY_NOT_DEPLOYED_HEADER_ID);
    if (expanded.notDeployed) ids.push(...groups.notDeployed.map((issue) => issue.id));
  }
  return ids;
}

export function verifyTabTooltip(groups: VerifyGroups): string | undefined {
  if (!hasNonLiveVerify(groups)) return undefined;
  const parts: string[] = [];
  if (groups.live.length > 0) parts.push(`${String(groups.live.length)} live`);
  if (groups.unchecked.length > 0) parts.push(`${String(groups.unchecked.length)} unchecked`);
  if (groups.staged.length > 0) parts.push(`${String(groups.staged.length)} restart to test`);
  if (groups.notDeployed.length > 0) parts.push(`${String(groups.notDeployed.length)} not deployed`);
  return parts.join(", ");
}
