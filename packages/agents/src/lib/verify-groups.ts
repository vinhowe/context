// Pure grouping and visibility helpers for the grouped Verify queue.
import type { Issue } from "@context/issues/core";
import type { IssueAppId } from "./issueApps";
import type { VerifyBuildState, VerifyBuildStatus } from "./verify-status";

export type VerifyBucket = "live" | "unchecked" | "staged" | "not_deployed";

export interface VerifyGroups {
  readonly live: readonly Issue[];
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
  const unchecked: Issue[] = [];
  const staged: Issue[] = [];
  const notDeployed: Issue[] = [];
  for (const issue of issues) {
    const bucket = verifyBucketFor(statuses[issue.id], appFilter);
    if (bucket === "live") live.push(issue);
    else if (bucket === "staged") staged.push(issue);
    else if (bucket === "not_deployed") notDeployed.push(issue);
    else unchecked.push(issue);
  }
  return { live, unchecked, staged, notDeployed };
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
  const out: Issue[] = [...groups.live, ...groups.unchecked];
  if (expanded.staged) out.push(...groups.staged);
  if (expanded.notDeployed) out.push(...groups.notDeployed);
  return out;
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
