// Command handlers for the issues CLI.
import { basename, resolve } from "node:path";
import { detectActor } from "./actor.ts";
import { applyCopyDecisionsToCatalog } from "./apply-copy.ts";
import { flagAll, flagOne, hasFlag, type ParsedArgs } from "./cli-args.ts";
import {
  VERIFY_NOTE_ERROR,
  VERIFY_PROOF_ERROR,
  hasRoundVisualProof,
  resolveAttachmentInputs,
  resolveNoteArg,
  resolveTextFlag,
  type TextSourceEnv,
} from "./cli-text.ts";
import { formatIssueDetail, formatIssueLine, formatRejectImpact } from "./format.ts";
import { syncIssuesWithGit } from "./git-sync.ts";
import {
  affectedDependents,
  listIssues,
  readyIssues,
  resolveIssueId,
  verifyQueue,
  wouldCreateCycle,
  type IssueFilter,
} from "./graph.ts";
import { pendingVerificationAttachments } from "./project.ts";
import {
  currentGitBranch,
  currentGitCommit,
  defaultDevice,
  isGitCommitOnMain,
  newIssueId,
  newOpId,
  resolveGitCommit,
  resolveGitCommonDir,
  type IssueStore,
} from "./store.ts";
import { ISSUE_STATUSES, type CreateIssueOp, type Issue, type IssueContext, type IssueStatus } from "./types.ts";

export interface CliEnv extends TextSourceEnv {
  store: IssueStore;
  out: (text: string) => void;
}

function baseOp(issueId: string, args: ParsedArgs) {
  const detected = detectActor();
  const actor = flagOne(args, "actor") ?? detected.actor;
  const session = flagOne(args, "session") ?? detected.session;
  const transcript = flagOne(args, "transcript") ?? detected.transcript;
  return {
    opId: newOpId(),
    at: new Date().toISOString(),
    actor,
    device: defaultDevice(),
    issueId,
    ...(session ? { session } : {}),
    ...(transcript ? { transcript } : {}),
  };
}

function requireIssue(env: CliEnv, issues: ReadonlyMap<string, Issue>, query: string | undefined): Issue | null {
  if (!query) {
    env.err("missing issue id");
    return null;
  }
  const found = resolveIssueId(issues, query);
  if (!found) {
    env.err(`no issue matching "${query}"`);
    return null;
  }
  if ("ambiguous" in found) {
    env.err(`ambiguous id "${query}": ${found.ambiguous.join(", ")}`);
    return null;
  }
  return found;
}

function parseFilter(env: CliEnv, args: ParsedArgs): IssueFilter | null {
  const rawStatus = flagOne(args, "status");
  if (rawStatus && !ISSUE_STATUSES.includes(rawStatus as IssueStatus)) {
    env.err(`invalid status "${rawStatus}" (expected: ${ISSUE_STATUSES.join(", ")})`);
    return null;
  }
  const app = flagOne(args, "app");
  const tag = flagOne(args, "tag");
  return {
    ...(app ? { app } : {}),
    ...(tag ? { tag } : {}),
    ...(rawStatus ? { status: rawStatus as IssueStatus } : {}),
  };
}

export function cmdList(env: CliEnv, args: ParsedArgs, mode: "ready" | "list" | "vq"): number {
  const filter = parseFilter(env, args);
  if (!filter) return 1;
  const issues = env.store.project();
  const rows =
    mode === "ready"
      ? readyIssues(issues, filter)
      : mode === "vq"
        ? verifyQueue(issues, filter)
        : listIssues(issues, filter, hasFlag(args, "all"));
  env.out(
    hasFlag(args, "json")
      ? JSON.stringify(rows, null, 2)
      : rows.length
        ? rows.map((i) => formatIssueLine(i, issues)).join("\n")
        : "(none)",
  );
  return 0;
}

export function cmdShow(env: CliEnv, args: ParsedArgs): number {
  const issues = env.store.project();
  const issue = requireIssue(env, issues, args.positional[0]);
  if (!issue) return 1;
  env.out(
    hasFlag(args, "json")
      ? JSON.stringify(issue, null, 2)
      : formatIssueDetail(issue, issues, (n) => env.store.assets.path(n)),
  );
  return 0;
}

function resolveOptionalIds(env: CliEnv, issues: ReadonlyMap<string, Issue>, queries: string[]): string[] | null {
  const ids: string[] = [];
  for (const q of queries) {
    const resolved = requireIssue(env, issues, q);
    if (!resolved) return null;
    ids.push(resolved.id);
  }
  return ids;
}

function resolveOptionalOne(
  env: CliEnv,
  issues: ReadonlyMap<string, Issue>,
  query: string | undefined,
): string | null | undefined {
  if (!query) return undefined;
  const resolved = requireIssue(env, issues, query);
  return resolved ? resolved.id : null;
}

function buildCreateContext(args: ParsedArgs, cwd: string): IssueContext | undefined {
  const branch = currentGitBranch(cwd);
  const commit = commitFlag(args, cwd) ?? currentGitCommit(cwd);
  if (!branch && !commit) return undefined;
  return { ...(branch ? { branch } : {}), ...(commit ? { commit } : {}) };
}

function buildCreateOp(
  env: CliEnv,
  args: ParsedArgs,
  id: string,
  meta: { blockedBy: string[]; parent?: string; from?: string; body?: string },
): CreateIssueOp {
  const op: CreateIssueOp = {
    ...baseOp(id, args),
    type: "create",
    title: args.positional.join(" ").trim(),
    status: hasFlag(args, "later") ? "later" : "open",
  };
  const app = flagOne(args, "app");
  const tags = flagAll(args, "tag");
  const context = buildCreateContext(args, env.cwd);
  const attachments = flagAll(args, "attach").map((p) => env.store.assets.storeFile(p));
  if (meta.body) op.body = meta.body;
  if (app) op.app = app;
  if (tags.length) op.tags = tags;
  if (meta.blockedBy.length) op.blockedBy = meta.blockedBy;
  if (meta.parent) op.parent = meta.parent;
  if (meta.from) op.from = meta.from;
  if (context) op.context = context;
  if (attachments.length) op.attachments = attachments;
  return op;
}

export function cmdAdd(env: CliEnv, args: ParsedArgs): number {
  const title = args.positional.join(" ").trim();
  if (!title) {
    env.err('usage: issue add "<title>" [--app X] [--later] [--blocked-by ID]');
    return 1;
  }
  const bodyRes = resolveTextFlag(env, args, "body");
  if (!bodyRes.ok) return 1;
  const issues = env.store.project();
  const blockedBy = resolveOptionalIds(env, issues, flagAll(args, "blocked-by"));
  const parent = resolveOptionalOne(env, issues, flagOne(args, "parent"));
  const from = resolveOptionalOne(env, issues, flagOne(args, "from"));
  if (!blockedBy || parent === null || from === null) return 1;

  const id = newIssueId();
  const meta = {
    blockedBy,
    ...(parent ? { parent } : {}),
    ...(from ? { from } : {}),
    ...(bodyRes.value ? { body: bodyRes.value } : {}),
  };
  env.store.append([buildCreateOp(env, args, id, meta)]);
  env.out(hasFlag(args, "json") ? JSON.stringify(env.store.project().get(id), null, 2) : `${id}  ${title}`);
  return 0;
}

function commitFlag(args: ParsedArgs, cwd: string): string | undefined {
  const raw = flagOne(args, "commit");
  return raw ? resolveGitCommit(raw, cwd) : undefined;
}

function buildClaim(args: ParsedArgs, cwd: string, status: IssueStatus) {
  if (status !== "in_progress") return undefined;
  const branch = flagOne(args, "branch") ?? currentGitBranch(cwd);
  return { ...(branch ? { branch } : {}), worktree: basename(cwd) };
}

function transitionSummary(env: CliEnv, id: string, status: IssueStatus, kind: string): string {
  return kind === "reject" ? formatRejectImpact(id, affectedDependents(id, env.store.project())) : `${id} -> ${status}`;
}

interface VerifyRequirementsInput {
  issueId: string;
  note: string | undefined;
  proof: string | undefined;
  commit: string | undefined;
  allowUnmerged: boolean;
  attachInputs: readonly { file: string; caption: string | undefined }[];
}

function validateVerifyRequirements(env: CliEnv, input: VerifyRequirementsInput): boolean {
  if (!input.note) {
    env.err(VERIFY_NOTE_ERROR);
    return false;
  }
  if (input.commit && !input.allowUnmerged && isGitCommitOnMain(input.commit, env.cwd) === false) {
    env.err(
      `verify commit ${input.commit.slice(0, 8)} is not an ancestor of main (merge/rebase onto main before verifying, or pass --allow-unmerged)`,
    );
    return false;
  }
  if (input.proof) return true;
  const pending = pendingVerificationAttachments(env.store.readOps(), input.issueId);
  if (hasRoundVisualProof([...pending, ...input.attachInputs])) return true;
  env.err(VERIFY_PROOF_ERROR);
  return false;
}

function buildTransitionUpdateOp(
  issueId: string,
  args: ParsedArgs,
  status: IssueStatus,
  fields: {
    note: string | undefined;
    proof: string | undefined;
    commit: string | undefined;
    claim: { branch?: string; worktree?: string } | undefined;
  },
) {
  return {
    ...baseOp(issueId, args),
    type: "update" as const,
    status,
    ...(fields.claim ? { claim: fields.claim } : {}),
    ...(fields.note ? { note: fields.note } : {}),
    ...(fields.proof ? { proof: fields.proof } : {}),
    ...(fields.commit ? { commit: fields.commit } : {}),
  };
}

export function cmdTransition(env: CliEnv, args: ParsedArgs, status: IssueStatus, kind: string): number {
  const issue = requireIssue(env, env.store.project(), args.positional[0]);
  if (!issue) return 1;
  const noteRes = resolveTextFlag(env, args, "note");
  const proofRes = resolveTextFlag(env, args, "proof");
  if (!noteRes.ok || !proofRes.ok) return 1;
  const attachInputs = resolveAttachmentInputs(args);
  const commit = commitFlag(args, env.cwd);
  if (
    status === "verify" &&
    !validateVerifyRequirements(env, {
      issueId: issue.id,
      note: noteRes.value,
      proof: proofRes.value,
      commit,
      allowUnmerged: hasFlag(args, "allow-unmerged"),
      attachInputs,
    })
  ) {
    return 1;
  }
  const attachOps = attachInputs.map(({ file, caption }) => ({
    ...baseOp(issue.id, args),
    type: "attach" as const,
    attachment: env.store.assets.storeFile(file, caption),
  }));
  const updateOp = buildTransitionUpdateOp(issue.id, args, status, {
    note: noteRes.value,
    proof: proofRes.value,
    commit,
    claim: buildClaim(args, env.cwd, status),
  });
  env.store.append([...attachOps, updateOp]);
  const suffix = kind !== "reject" && attachOps.length ? ` (+${String(attachOps.length)} attached)` : "";
  env.out(`${transitionSummary(env, issue.id, status, kind)}${suffix}`);
  return 0;
}

export function cmdBlock(env: CliEnv, args: ParsedArgs, unlink: boolean): number {
  const issues = env.store.project();
  const issue = requireIssue(env, issues, args.positional[0]);
  const blocker = requireIssue(env, issues, args.positional[1]);
  if (!issue || !blocker) return 1;
  if (!unlink && wouldCreateCycle(issues, issue.id, blocker.id)) {
    env.err(`cannot link ${issue.id} blocked-by ${blocker.id}: would create a cycle`);
    return 1;
  }
  env.store.append([
    { ...baseOp(issue.id, args), type: unlink ? "unlink" : "link", kind: "blockedBy", targetId: blocker.id },
  ]);
  env.out(`${issue.id} ${unlink ? "unblocked from" : "blocked by"} ${blocker.id}`);
  return 0;
}

export function cmdAttach(env: CliEnv, args: ParsedArgs): number {
  const issue = requireIssue(env, env.store.project(), args.positional[0]);
  const file = args.positional[1];
  if (!issue) return 1;
  if (!file) {
    env.err("usage: issue attach <id> <file> [--caption '...']");
    return 1;
  }
  const attachment = env.store.assets.storeFile(file, flagOne(args, "caption"));
  env.store.append([{ ...baseOp(issue.id, args), type: "attach", attachment }]);
  env.out(`${issue.id} attached ${attachment.sha.slice(0, 12)}.${attachment.ext}`);
  return 0;
}

export function cmdNote(env: CliEnv, args: ParsedArgs): number {
  const issue = requireIssue(env, env.store.project(), args.positional[0]);
  if (!issue) return 1;
  const textRes = resolveNoteArg(env, args);
  if (!textRes.ok) return 1;
  if (!textRes.value) {
    env.err('usage: issue note <id> "<text>" | - | --note-file <path> [--commit SHA]');
    return 1;
  }
  const commit = commitFlag(args, env.cwd);
  env.store.append([{ ...baseOp(issue.id, args), type: "note", text: textRes.value, ...(commit ? { commit } : {}) }]);
  env.out(`${issue.id} noted`);
  return 0;
}

export function cmdSync(env: CliEnv, args: ParsedArgs): number {
  const common = resolveGitCommonDir(env.cwd);
  if (!common) {
    env.err("not inside a git repository");
    return 1;
  }
  const res = syncIssuesWithGit({
    gitCommonDir: common,
    store: env.store,
    pull: hasFlag(args, "pull"),
    push: hasFlag(args, "push"),
  });
  const sha = res.commitSha ? ` (${res.commitSha.slice(0, 7)})` : "";
  env.out(`synced ${res.ref}: pulled ${res.pulled}, committed ${res.committed}${sha}`);
  return 0;
}

export function cmdApplyCopy(env: CliEnv, args: ParsedArgs): number {
  const catalogPath = resolve(env.cwd, args.positional[0] ?? "copy/catalog.toml");
  const decisions = env.store.projectCopy();
  const { updated, skipped } = applyCopyDecisionsToCatalog(catalogPath, decisions);
  const skipNote = skipped.length ? ` (${skipped.length} not in this catalog)` : "";
  env.out(
    updated.length
      ? `updated ${updated.length} entries in ${catalogPath}: ${updated.join(", ")}${skipNote}`
      : `no catalog changes needed${skipNote}`,
  );
  return 0;
}
