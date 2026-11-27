// Pure, deterministic projection of append-only issue ops + dependency graph queries.
import type {
  AffectedDependents,
  CreateIssueOp,
  Issue,
  IssueAttachment,
  IssueOp,
  IssueStatus,
  LinkIssueOp,
  UnlinkIssueOp,
  UpdateIssueOp,
  UpstreamProblem,
} from "./types.js";

/** Statuses that optimistically unblock downstream work. */
export const isUnblocking = (status: IssueStatus): boolean =>
  status === "verify" || status === "closed" || status === "dismissed";

const uniq = (items: readonly string[]): string[] => [...new Set(items)];

function dedupAttachments(list: readonly IssueAttachment[]): IssueAttachment[] {
  const seen = new Set<string>();
  const out: IssueAttachment[] = [];
  for (const a of list) {
    const key = `${a.sha}.${a.ext}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

function applyCreateMeta(issue: Issue, op: CreateIssueOp): void {
  if (op.body !== undefined) issue.body = op.body;
  if (op.app) issue.app = op.app;
  if (op.parent && op.parent !== op.issueId) issue.parent = op.parent;
  if (op.from && op.from !== op.issueId) issue.from = op.from;
  if (op.context) issue.context = { ...op.context };
  if (issue.status === "verify") issue.verifiedAt = op.at;
  if (issue.status === "closed") issue.closedAt = op.at;
}

function applyCreate(issues: Map<string, Issue>, op: CreateIssueOp): void {
  if (issues.has(op.issueId)) return;
  const issue: Issue = {
    id: op.issueId,
    title: op.title,
    status: op.status ?? "open",
    tags: uniq(op.tags ?? []),
    blockedBy: uniq((op.blockedBy ?? []).filter((id) => id !== op.issueId)),
    attachments: dedupAttachments(op.attachments ?? []),
    notes: [],
    createdAt: op.at,
    updatedAt: op.at,
    createdBy: op.actor,
    device: op.device,
  };
  applyCreateMeta(issue, op);
  issues.set(op.issueId, issue);
}

function applyStatusTransition(issue: Issue, next: IssueStatus, op: UpdateIssueOp): void {
  const prev = issue.status;
  issue.status = next;
  if (next === "verify") {
    issue.verifiedAt = op.at;
    delete issue.reopenedAt;
    delete issue.reopenNote;
  } else if (next === "closed") {
    issue.closedAt = op.at;
    delete issue.reopenedAt;
    delete issue.reopenNote;
  } else if (next === "open" && (prev === "verify" || prev === "closed")) {
    issue.reopenedAt = op.at;
    if (op.note) issue.reopenNote = op.note;
    else delete issue.reopenNote;
    delete issue.claimedBy;
  }
  if (next !== "in_progress") delete issue.claimedBy;
}

function applyTagPatch(issue: Issue, op: UpdateIssueOp): void {
  if (op.addTags) issue.tags = uniq([...issue.tags, ...op.addTags]);
  if (op.removeTags) {
    const drop = new Set(op.removeTags);
    issue.tags = issue.tags.filter((t) => !drop.has(t));
  }
}

function applyUpdate(issue: Issue, op: UpdateIssueOp): void {
  if (op.title !== undefined) issue.title = op.title;
  if (op.body !== undefined) issue.body = op.body;
  if (op.app !== undefined) issue.app = op.app;
  applyTagPatch(issue, op);
  if (op.context) issue.context = { ...issue.context, ...op.context };
  if (op.status !== undefined) applyStatusTransition(issue, op.status, op);
  if (op.claim === null) delete issue.claimedBy;
  else if (op.claim) issue.claimedBy = { actor: op.actor, device: op.device, at: op.at, ...op.claim };
  if (op.note) {
    issue.notes.push({ at: op.at, actor: op.actor, text: op.note, ...(op.commit ? { commit: op.commit } : {}) });
  }
  issue.updatedAt = op.at;
}

function applyLink(issue: Issue, op: LinkIssueOp): void {
  if (op.targetId === issue.id) return;
  if (op.kind === "blockedBy") issue.blockedBy = uniq([...issue.blockedBy, op.targetId]);
  else if (op.kind === "parent") issue.parent = op.targetId;
  else issue.from = op.targetId;
  issue.updatedAt = op.at;
}

function applyUnlink(issue: Issue, op: UnlinkIssueOp): void {
  if (op.kind === "blockedBy") issue.blockedBy = issue.blockedBy.filter((id) => id !== op.targetId);
  else if (op.kind === "parent" && issue.parent === op.targetId) delete issue.parent;
  else if (op.kind === "from" && issue.from === op.targetId) delete issue.from;
  issue.updatedAt = op.at;
}

function applyExistingOp(issue: Issue, op: Exclude<IssueOp, CreateIssueOp>): void {
  switch (op.type) {
    case "update":
      return applyUpdate(issue, op);
    case "link":
      return applyLink(issue, op);
    case "unlink":
      return applyUnlink(issue, op);
    case "attach":
      issue.attachments = dedupAttachments([...issue.attachments, op.attachment]);
      issue.updatedAt = op.at;
      return;
    case "note":
      issue.notes.push({ at: op.at, actor: op.actor, text: op.text, ...(op.commit ? { commit: op.commit } : {}) });
      issue.updatedAt = op.at;
  }
}

/** Dedupe by opId, order deterministically by (at, opId), and project current issues. */
export function projectIssues(ops: readonly IssueOp[]): Map<string, Issue> {
  const unique = new Map<string, IssueOp>();
  for (const op of ops) if (!unique.has(op.opId)) unique.set(op.opId, op);
  const ordered = [...unique.values()].sort((a, b) => a.at.localeCompare(b.at) || a.opId.localeCompare(b.opId));

  const issues = new Map<string, Issue>();
  for (const op of ordered) {
    if (op.type === "create") applyCreate(issues, op);
    else {
      const issue = issues.get(op.issueId);
      if (issue) applyExistingOp(issue, op);
    }
  }
  return issues;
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

/** Open issues whose hard blockers are all unblocking (`verify`, `closed`, or `dismissed`). */
export function readyIssues(issues: ReadonlyMap<string, Issue>, filter?: Omit<IssueFilter, "status">): Issue[] {
  const out: Issue[] = [];
  for (const issue of issues.values()) {
    if (issue.status !== "open" || !matchesFilter(issue, filter)) continue;
    const blocked = issue.blockedBy.some((id) => {
      const blocker = issues.get(id);
      return blocker !== undefined && !isUnblocking(blocker.status);
    });
    if (!blocked) out.push(issue);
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

/** Resolve an exact ID or unambiguous prefix (with or without leading `i-`). */
export function resolveIssueId(
  issues: ReadonlyMap<string, Issue>,
  query: string,
): Issue | { ambiguous: string[] } | null {
  const exact = issues.get(query);
  if (exact) return exact;
  const bare = query.startsWith("i-") ? query : `i-${query}`;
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
