// Pure grouping and visibility helpers for the grouped Verify queue.
import type { Issue } from "@context/issues/core";
import type { VerifyBuildStatus } from "./verify-status";

export type VerifyBucket = "live" | "staged" | "not_deployed";

export interface VerifyGroups {
  readonly live: readonly Issue[];
  readonly staged: readonly Issue[];
  readonly notDeployed: readonly Issue[];
}

export interface VerifyBucketExpanded {
  readonly staged: boolean;
  readonly notDeployed: boolean;
}

export function verifyBucketFor(status: VerifyBuildStatus | null | undefined): VerifyBucket {
  if (status?.state === "staged") return "staged";
  if (status?.state === "not_deployed") return "not_deployed";
  return "live";
}

export function groupVerifyIssues(
  issues: readonly Issue[],
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
): VerifyGroups {
  const live: Issue[] = [];
  const staged: Issue[] = [];
  const notDeployed: Issue[] = [];
  for (const issue of issues) {
    const bucket = verifyBucketFor(statuses[issue.id]);
    if (bucket === "staged") staged.push(issue);
    else if (bucket === "not_deployed") notDeployed.push(issue);
    else live.push(issue);
  }
  return { live, staged, notDeployed };
}

export function hasNonLiveVerify(groups: VerifyGroups): boolean {
  return groups.staged.length > 0 || groups.notDeployed.length > 0;
}

export function hasRestartableStaged(
  staged: readonly Issue[],
  statuses: Readonly<Record<string, VerifyBuildStatus>>,
): boolean {
  return staged.some((issue) => statuses[issue.id]?.targetApp === "sidebar");
}

export function visibleVerifyIssues(groups: VerifyGroups, expanded: VerifyBucketExpanded): Issue[] {
  const out: Issue[] = [...groups.live];
  if (expanded.staged) out.push(...groups.staged);
  if (expanded.notDeployed) out.push(...groups.notDeployed);
  return out;
}

export function verifyTabTooltip(groups: VerifyGroups): string | undefined {
  if (!hasNonLiveVerify(groups)) return undefined;
  const parts: string[] = [];
  if (groups.live.length > 0) parts.push(`${String(groups.live.length)} live`);
  if (groups.staged.length > 0) parts.push(`${String(groups.staged.length)} restart to test`);
  if (groups.notDeployed.length > 0) parts.push(`${String(groups.notDeployed.length)} not deployed`);
  return parts.join(", ");
}
