// Pure, deterministic projection of append-only issue & copy ops.
import type {
  CopyDecision,
  CopyReviewOp,
  CreateIssueOp,
  Issue,
  IssueAttachment,
  IssueOp,
  IssueStatus,
  IssueThreadRef,
  IssueVerification,
  LinkIssueOp,
  UnlinkIssueOp,
  UpdateIssueOp,
} from "./types.ts";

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

function recordVerification(issue: Issue, op: UpdateIssueOp): void {
  issue.verifiedAt = op.at;
  if (op.commit) issue.verifiedCommit = op.commit;
  else delete issue.verifiedCommit;
  const entry: IssueVerification = {
    at: op.at,
    actor: op.actor,
    ...(op.commit ? { commit: op.commit } : {}),
    ...(op.note ? { note: op.note } : {}),
    ...provenanceOf(op),
  };
  issue.verifications = [...(issue.verifications ?? []), entry];
}

function applyStatusTransition(issue: Issue, next: IssueStatus, op: UpdateIssueOp): void {
  const prev = issue.status;
  issue.status = next;
  if (next === "verify") {
    recordVerification(issue, op);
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

function appendThread(
  existing: readonly IssueThreadRef[] | undefined,
  ref: IssueThreadRef,
  at: string,
): IssueThreadRef[] {
  const list = [...(existing ?? [])];
  const next: IssueThreadRef = { environmentId: ref.environmentId, threadId: ref.threadId, at: ref.at ?? at };
  const idx = list.findIndex((t) => t.environmentId === next.environmentId && t.threadId === next.threadId);
  if (idx >= 0) list.splice(idx, 1);
  list.push(next);
  return list;
}

function provenanceOf(op: { session?: string; transcript?: string }): { session?: string; transcript?: string } {
  return {
    ...(op.session ? { session: op.session } : {}),
    ...(op.transcript ? { transcript: op.transcript } : {}),
  };
}

function applyClaimAndThread(issue: Issue, op: UpdateIssueOp): void {
  if (op.claim === null) delete issue.claimedBy;
  else if (op.claim)
    issue.claimedBy = { actor: op.actor, device: op.device, at: op.at, ...provenanceOf(op), ...op.claim };
  if (op.thread) issue.threads = appendThread(issue.threads, op.thread, op.at);
}

function applyUpdate(issue: Issue, op: UpdateIssueOp): void {
  if (op.title !== undefined) issue.title = op.title;
  if (op.body !== undefined) issue.body = op.body;
  if (op.app === null) delete issue.app;
  else if (op.app !== undefined) issue.app = op.app;
  applyTagPatch(issue, op);
  if (op.context) issue.context = { ...issue.context, ...op.context };
  if (op.status !== undefined) applyStatusTransition(issue, op.status, op);
  applyClaimAndThread(issue, op);
  if (op.note) {
    issue.notes.push({
      at: op.at,
      actor: op.actor,
      text: op.note,
      ...(op.commit ? { commit: op.commit } : {}),
      ...provenanceOf(op),
    });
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

function applyExistingOp(issue: Issue, op: Exclude<IssueOp, CreateIssueOp | CopyReviewOp>): void {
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
      issue.notes.push({
        at: op.at,
        actor: op.actor,
        text: op.text,
        ...(op.commit ? { commit: op.commit } : {}),
        ...provenanceOf(op),
      });
      issue.updatedAt = op.at;
  }
}

function orderOps(ops: readonly IssueOp[]): IssueOp[] {
  const unique = new Map<string, IssueOp>();
  for (const op of ops) if (!unique.has(op.opId)) unique.set(op.opId, op);
  return [...unique.values()].sort((a, b) => a.at.localeCompare(b.at) || a.opId.localeCompare(b.opId));
}

/** Dedupe by opId, order deterministically by (at, opId), and project current issues. */
export function projectIssues(ops: readonly IssueOp[]): Map<string, Issue> {
  const issues = new Map<string, Issue>();
  for (const op of orderOps(ops)) {
    if (op.type === "copy") continue;
    if (op.type === "create") applyCreate(issues, op);
    else {
      const issue = issues.get(op.issueId);
      if (issue) applyExistingOp(issue, op);
    }
  }
  return issues;
}

function mergeCopyOp(prev: CopyDecision | undefined, op: CopyReviewOp): CopyDecision {
  const next: CopyDecision = {
    copyId: op.copyId,
    status: op.status,
    at: op.at,
    actor: op.actor,
    device: op.device,
  };
  const template = op.template ?? prev?.template;
  const variants = op.variants ? { ...prev?.variants, ...op.variants } : prev?.variants;
  if (template !== undefined) next.template = template;
  if (variants) next.variants = variants;
  if (op.app) next.app = op.app;
  if (op.branch) next.branch = op.branch;
  return next;
}

/** Latest human copy review decision per copyId, ordered by (at, opId). */
export function projectCopy(ops: readonly IssueOp[]): Map<string, CopyDecision> {
  const copy = new Map<string, CopyDecision>();
  for (const op of orderOps(ops)) {
    if (op.type === "copy") copy.set(op.copyId, mergeCopyOp(copy.get(op.copyId), op));
  }
  return copy;
}
