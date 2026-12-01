// Terse, plain-text formatters for CLI and agent consumption (low token footprint, no centered dots).
import { upstreamProblems } from "./graph.ts";
import { attachmentName, type AffectedDependents, type Issue } from "./types.ts";

function formatTags(issue: Issue): string {
  const parts: string[] = [];
  if (issue.app) parts.push(`@${issue.app}`);
  for (const tag of issue.tags) parts.push(`#${tag}`);
  return parts.length ? ` [${parts.join(", ")}]` : "";
}

function formatBlockers(issue: Issue, issues: ReadonlyMap<string, Issue>): string {
  const open = issue.blockedBy.filter((id) => {
    const b = issues.get(id);
    return b !== undefined && b.status !== "closed" && b.status !== "dismissed" && b.status !== "verify";
  });
  return open.length ? ` (blocked by ${open.join(", ")})` : "";
}

/** Single compact line for `ready`, `list`, and `verify-queue`. */
export function formatIssueLine(issue: Issue, issues: ReadonlyMap<string, Issue>): string {
  const problems = upstreamProblems(issue, issues);
  const warn = problems.length ? ` [WARN: upstream reopened ${problems.map((p) => p.blockerId).join(", ")}]` : "";
  const claim = issue.claimedBy?.branch ? ` (${issue.claimedBy.branch})` : "";
  const blocked = issue.status === "open" ? formatBlockers(issue, issues) : "";
  return `${issue.id}  ${issue.status.padEnd(11)}  ${issue.title}${formatTags(issue)}${claim}${blocked}${warn}`;
}

function pushContextLines(lines: string[], issue: Issue): void {
  const c = issue.context;
  if (!c) return;
  const pairs: [string, string | undefined][] = [
    ["loc", c.svelteLoc],
    ["copy", c.copyId],
    ["selector", c.selector],
    ["branch", c.branch],
    ["commit", c.commit],
    ["url", c.url],
    ["viewport", c.viewport ? `${c.viewport.w}x${c.viewport.h}` : undefined],
    ["text", c.text ? JSON.stringify(c.text) : undefined],
  ];
  const fields = pairs.flatMap(([k, v]) => (v ? [`${k}=${v}`] : []));
  if (fields.length) lines.push(`context: ${fields.join(", ")}`);
}

function pushGraphLines(lines: string[], issue: Issue, issues: ReadonlyMap<string, Issue>): void {
  if (issue.blockedBy.length) {
    const desc = issue.blockedBy.map((id) => `${id} (${issues.get(id)?.status ?? "missing"})`);
    lines.push(`blocked-by: ${desc.join(", ")}`);
  }
  const blocks = [...issues.values()].filter((i) => i.blockedBy.includes(issue.id)).map((i) => `${i.id} (${i.status})`);
  if (blocks.length) lines.push(`blocks: ${blocks.join(", ")}`);
  if (issue.parent) lines.push(`parent: ${issue.parent}`);
  if (issue.from) lines.push(`discovered-from: ${issue.from}`);
}

function pushVerifiedLine(lines: string[], issue: Issue): void {
  if (!issue.verifiedAt) return;
  const commit = issue.verifiedCommit ? ` (${issue.verifiedCommit})` : "";
  const latest = issue.verifications?.at(-1);
  const rounds = issue.verifications?.length ?? 0;
  const count = rounds > 1 ? ` [round ${rounds}]` : "";
  lines.push(`verified: ${issue.verifiedAt}${commit}${count}`);
  if (latest?.proof) lines.push(`  proof: ${latest.proof}`);
}

function pushStatusMeta(lines: string[], issue: Issue, issues: ReadonlyMap<string, Issue>): void {
  if (issue.claimedBy) {
    const loc = [issue.claimedBy.branch, issue.claimedBy.worktree].filter(Boolean).join(" ");
    lines.push(`claimed: ${issue.claimedBy.actor} on ${issue.claimedBy.device}${loc ? ` (${loc})` : ""}`);
    if (issue.claimedBy.session) lines.push(`  session: ${issue.claimedBy.session}`);
    if (issue.claimedBy.transcript) lines.push(`  transcript: ${issue.claimedBy.transcript}`);
  }
  pushVerifiedLine(lines, issue);
  if (issue.reopenedAt) {
    lines.push(`reopened: ${issue.reopenedAt}${issue.reopenNote ? ` — ${issue.reopenNote}` : ""}`);
  }
  for (const p of upstreamProblems(issue, issues)) {
    const why = p.reopenNote ? ` ("${p.reopenNote}")` : "";
    lines.push(`WARN: upstream blocker ${p.blockerId} is ${p.status}${why} — ${p.title}`);
  }
}

function pushNotes(lines: string[], notes: Issue["notes"]): void {
  if (!notes.length) return;
  lines.push("notes:");
  for (const n of notes) {
    const [first = "", ...rest] = n.text.split("\n");
    lines.push(`  - ${n.at.slice(0, 16)} ${n.actor}${n.commit ? ` (${n.commit})` : ""}: ${first}`);
    for (const line of rest) lines.push(`    ${line}`);
    if (n.session) lines.push(`    session: ${n.session}`);
    if (n.transcript) lines.push(`    transcript: ${n.transcript}`);
  }
}

function pushAttachmentsAndNotes(lines: string[], issue: Issue, assetPath: (name: string) => string): void {
  if (issue.attachments.length) {
    lines.push("attachments:");
    for (const a of issue.attachments) {
      lines.push(`  - ${assetPath(attachmentName(a))}${a.caption ? ` — ${a.caption}` : ""}`);
    }
  }
  pushNotes(lines, issue.notes);
}

/** Detailed multi-line card for `show <id>`, including local asset paths for screenshots. */
export function formatIssueDetail(
  issue: Issue,
  issues: ReadonlyMap<string, Issue>,
  assetPath: (name: string) => string,
): string {
  const lines: string[] = [
    `${issue.id}  [${issue.status}]  ${issue.title}${formatTags(issue)}`,
    `created: ${issue.createdAt} by ${issue.createdBy} on ${issue.device}`,
  ];
  pushStatusMeta(lines, issue, issues);
  if (issue.body) lines.push("", issue.body, "");
  pushGraphLines(lines, issue, issues);
  pushContextLines(lines, issue);
  pushAttachmentsAndNotes(lines, issue, assetPath);
  return lines.join("\n");
}

/** Summary of downstream impact printed when an issue fails verification (`reject`). */
export function formatRejectImpact(id: string, impact: AffectedDependents): string {
  const lines = [`reopened ${id} (verify -> open)`];
  if (impact.reblocked.length) {
    lines.push(`re-blocked (dropped from ready): ${impact.reblocked.map((i) => `${i.id} ${i.title}`).join("; ")}`);
  }
  if (impact.stale.length) {
    lines.push(
      `flagged stale (in_progress/verify): ${impact.stale.map((i) => `${i.id} [${i.status}] ${i.title}`).join("; ")}`,
    );
  }
  if (impact.closed.length) {
    lines.push(
      `already closed downstream (reopen manually if needed): ${impact.closed.map((i) => `${i.id} ${i.title}`).join("; ")}`,
    );
  }
  return lines.join("\n");
}
