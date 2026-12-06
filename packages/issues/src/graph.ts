// Dependency graph queries over projected issues: ready frontier, topological verify queue,
// cycle detection, and downstream impact when verification is rejected.
import {
  ISSUE_ID_PREFIX,
  type AffectedDependents,
  type Issue,
  type IssueStatus,
  type UpstreamProblem,
} from "./types.ts";

/** Statuses that optimistically unblock downstream work. */
export const isUnblocking = (status: IssueStatus): boolean =>
  status === "verify" || status === "closed" || status === "dismissed";

export interface IssueFilter {
  app?: string;
  tag?: string;
  status?: IssueStatus;
}

function matchesFilter(issue: Issue, filter?: IssueFilter): boolean {
  if (!filter) return true;
  if (filter.app && issue.app !== filter.app) return false;
  if (filter.tag && !issue.tags.includes(filter.tag)) return false;
  if (filter.status && issue.status !== filter.status) return false;
  return true;
}

/** True if adding `issueId blockedBy blockerId` would introduce a dependency cycle. */
export function wouldCreateCycle(issues: ReadonlyMap<string, Issue>, issueId: string, blockerId: string): boolean {
  if (issueId === blockerId) return true;
  const seen = new Set<string>();
  const stack = [blockerId];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || seen.has(cur)) continue;
    if (cur === issueId) return true;
    seen.add(cur);
    const node = issues.get(cur);
    if (node) for (const next of node.blockedBy) stack.push(next);
  }
  return false;
}

/** True when `issue` has at least one hard blocker that is not yet unblocking. */
export function isIssueBlocked(
  issue: Pick<Issue, "blockedBy">,
  issues: ReadonlyMap<string, Pick<Issue, "status">>,
): boolean {
  return issue.blockedBy.some((id) => {
    const blocker = issues.get(id);
    return blocker !== undefined && !isUnblocking(blocker.status);
  });
}

/** Open issues whose hard blockers are all unblocking (`verify`, `closed`, or `dismissed`). */
export function readyIssues(issues: ReadonlyMap<string, Issue>, filter?: Omit<IssueFilter, "status">): Issue[] {
  const out: Issue[] = [];
  for (const issue of issues.values()) {
    if (issue.status !== "open" || !matchesFilter(issue, filter)) continue;
    if (!isIssueBlocked(issue, issues)) out.push(issue);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/**
 * Transitive blockers that are not unblocking while an issue is `in_progress` or `verify`.
 * Surfaces broken assumptions when an upstream `verify` blocker is rejected back to `open`.
 */
export function upstreamProblems(issue: Issue, issues: ReadonlyMap<string, Issue>): UpstreamProblem[] {
  if (issue.status !== "in_progress" && issue.status !== "verify") return [];
  const seen = new Set<string>();
  const problems: UpstreamProblem[] = [];
  const stack = [...issue.blockedBy];
  while (stack.length > 0) {
    const id = stack.pop();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const blocker = issues.get(id);
    if (!blocker) continue;
    if (!isUnblocking(blocker.status)) {
      problems.push({
        blockerId: blocker.id,
        title: blocker.title,
        status: blocker.status,
        ...(blocker.reopenNote ? { reopenNote: blocker.reopenNote } : {}),
      });
    }
    for (const next of blocker.blockedBy) stack.push(next);
  }
  return problems;
}

function buildVerifyGraph(candidates: readonly Issue[]) {
  const byId = new Map(candidates.map((i) => [i.id, i]));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const issue of candidates) {
    let deg = 0;
    for (const b of issue.blockedBy) {
      if (!byId.has(b)) continue;
      deg++;
      dependents.set(b, [...(dependents.get(b) ?? []), issue.id]);
    }
    inDegree.set(issue.id, deg);
  }
  return { byId, inDegree, dependents };
}

const cmpVerify = (a: Issue, b: Issue) =>
  (a.verifiedAt ?? a.updatedAt).localeCompare(b.verifiedAt ?? b.updatedAt) || a.id.localeCompare(b.id);

/** Issues awaiting human verification, topologically sorted (prerequisites before dependents). */
export function verifyQueue(issues: ReadonlyMap<string, Issue>, filter?: Omit<IssueFilter, "status">): Issue[] {
  const candidates = [...issues.values()].filter((i) => i.status === "verify" && matchesFilter(i, filter));
  const { byId, inDegree, dependents } = buildVerifyGraph(candidates);
  const queue = candidates.filter((i) => (inDegree.get(i.id) ?? 0) === 0).sort(cmpVerify);
  const result: Issue[] = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) break;
    result.push(cur);
    for (const depId of dependents.get(cur.id) ?? []) {
      const nextDeg = (inDegree.get(depId) ?? 1) - 1;
      inDegree.set(depId, nextDeg);
      const dep = byId.get(depId);
      if (nextDeg === 0 && dep) queue.push(dep);
    }
    queue.sort(cmpVerify);
  }
  for (const issue of candidates.sort(cmpVerify)) if (!result.includes(issue)) result.push(issue);
  return result;
}

function reverseEdges(issues: ReadonlyMap<string, Issue>): Map<string, Issue[]> {
  const reverse = new Map<string, Issue[]>();
  for (const issue of issues.values()) {
    for (const b of issue.blockedBy) reverse.set(b, [...(reverse.get(b) ?? []), issue]);
  }
  return reverse;
}

function bucketDependent(dep: Issue, out: AffectedDependents): void {
  if (dep.status === "open") out.reblocked.push(dep);
  else if (dep.status === "in_progress" || dep.status === "verify") out.stale.push(dep);
  else if (dep.status === "closed") out.closed.push(dep);
}

/** Transitive dependents of `issueId`, grouped by impact when `issueId` is rejected/reopened. */
export function affectedDependents(issueId: string, issues: ReadonlyMap<string, Issue>): AffectedDependents {
  const reverse = reverseEdges(issues);
  const seen = new Set<string>([issueId]);
  const stack = [...(reverse.get(issueId) ?? [])];
  const out: AffectedDependents = { reblocked: [], stale: [], closed: [] };

  while (stack.length > 0) {
    const dep = stack.pop();
    if (!dep || seen.has(dep.id)) continue;
    seen.add(dep.id);
    bucketDependent(dep, out);
    for (const next of reverse.get(dep.id) ?? []) stack.push(next);
  }

  const byId = (a: Issue, b: Issue) => a.id.localeCompare(b.id);
  return { reblocked: out.reblocked.sort(byId), stale: out.stale.sort(byId), closed: out.closed.sort(byId) };
}

/** Resolve an exact ID or unambiguous prefix (with or without leading `ctx-` or legacy `i-`). */
export function resolveIssueId(
  issues: ReadonlyMap<string, Issue>,
  query: string,
): Issue | { ambiguous: string[] } | null {
  const exact = issues.get(query);
  if (exact) return exact;
  const bare = query.startsWith(ISSUE_ID_PREFIX)
    ? query
    : query.startsWith("i-")
      ? `${ISSUE_ID_PREFIX}${query.slice(2)}`
      : `${ISSUE_ID_PREFIX}${query}`;
  const exactPrefixed = issues.get(bare);
  if (exactPrefixed) return exactPrefixed;

  const matches = [...issues.values()].filter((i) => i.id.startsWith(query) || i.id.startsWith(bare));
  if (matches.length === 1) return matches[0] ?? null;
  if (matches.length > 1) return { ambiguous: matches.map((m) => m.id).sort() };
  return null;
}

export function listIssues(issues: ReadonlyMap<string, Issue>, filter?: IssueFilter, includeDone = false): Issue[] {
  return [...issues.values()]
    .filter((i) => {
      if (!includeDone && !filter?.status && (i.status === "closed" || i.status === "dismissed")) return false;
      return matchesFilter(i, filter);
    })
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
}
