// Pure Git plumbing sync for the append-only ops.jsonl onto an orphan ref (default: refs/heads/issues).
// Never touches HEAD, the index, or any working tree across linked worktrees.
import { execFileSync } from "node:child_process";
import { cleanGitEnv, type IssueStore } from "./store.ts";
import type { IssueOp } from "./types.ts";
import { parseIssueOp } from "./validate.ts";

export const DEFAULT_ISSUES_REF = "refs/heads/issues";

export interface GitSyncOptions {
  gitCommonDir: string;
  store: IssueStore;
  ref?: string;
  remote?: string;
  pull?: boolean;
  push?: boolean;
}

export interface GitSyncResult {
  pulled: number;
  committed: number;
  commitSha: string | null;
  ref: string;
}

function git(gitDir: string, args: string[], input?: string): string {
  return execFileSync("git", ["--git-dir", gitDir, ...args], {
    env: cleanGitEnv(),
    encoding: "utf8",
    input,
    stdio: ["pipe", "pipe", "pipe"],
  });
}

function resolveRef(gitDir: string, ref: string): string | null {
  try {
    const sha = git(gitDir, ["rev-parse", "--verify", "--quiet", ref]).trim();
    return sha || null;
  } catch {
    return null;
  }
}

function readOpsFromRef(gitDir: string, ref: string): IssueOp[] {
  try {
    const raw = git(gitDir, ["show", `${ref}:ops.jsonl`]);
    const ops: IssueOp[] = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      const op = parseIssueOp(JSON.parse(line) as unknown);
      if (op) ops.push(op);
    }
    return ops;
  } catch {
    return [];
  }
}

function writeSnapshotCommit(gitDir: string, ref: string, parent: string | null, ops: readonly IssueOp[]): string {
  const ordered = [...ops].sort((a, b) => a.at.localeCompare(b.at) || a.opId.localeCompare(b.opId));
  const payload = `${ordered.map((o) => JSON.stringify(o)).join("\n")}\n`;
  const blobSha = git(gitDir, ["hash-object", "-w", "--stdin"], payload).trim();
  const treeSha = git(gitDir, ["mktree"], `100644 blob ${blobSha}\tops.jsonl\n`).trim();
  const commitArgs = ["commit-tree", treeSha, ...(parent ? ["-p", parent] : []), "-m", `issues: ${ops.length} ops`];
  const commitSha = git(gitDir, commitArgs).trim();
  const updateArgs = ["update-ref", ref, commitSha, ...(parent ? [parent] : [])];
  git(gitDir, updateArgs);
  return commitSha;
}

function pullRemoteRef(gitDir: string, remote: string, branch: string): IssueOp[] {
  const remoteTracking = `refs/remotes/${remote}/${branch}`;
  try {
    git(gitDir, ["fetch", remote, `${branch}:${remoteTracking}`]);
  } catch {
    return [];
  }
  return readOpsFromRef(gitDir, remoteTracking);
}

/** Merge local `ops.jsonl` with `ref` (and optional remote), committing back via git plumbing. */
export function syncIssuesWithGit(opts: GitSyncOptions): GitSyncResult {
  const ref = opts.ref ?? DEFAULT_ISSUES_REF;
  const branch = ref.replace(/^refs\/heads\//, "");
  const remote = opts.remote ?? "origin";
  const parent = resolveRef(opts.gitCommonDir, ref);

  const fromRef = parent ? readOpsFromRef(opts.gitCommonDir, ref) : [];
  const fromRemote = opts.pull ? pullRemoteRef(opts.gitCommonDir, remote, branch) : [];
  const merged = opts.store.append([...fromRef, ...fromRemote]);

  const refIds = new Set(fromRef.map((o) => o.opId));
  const allLocal = opts.store.readOps();
  const uncommitted = allLocal.filter((o) => !refIds.has(o.opId));

  let commitSha = parent;
  if (uncommitted.length > 0 || (!parent && allLocal.length > 0)) {
    commitSha = writeSnapshotCommit(opts.gitCommonDir, ref, parent, allLocal);
  }
  if (opts.push && commitSha) {
    git(opts.gitCommonDir, ["push", remote, `${ref}:refs/heads/${branch}`]);
  }

  return { pulled: merged.fresh.length, committed: uncommitted.length, commitSha, ref };
}
