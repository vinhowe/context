// Universal local issue store (<git-common-dir>/issues/ops.jsonl) + isolated content-addressed
// attachment folder (<git-common-dir>/issues/assets/<sha256>.<ext>).
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { extname, join, resolve } from "node:path";
import { detectActor } from "./actor.ts";
import { projectCopy, projectIssues } from "./project.ts";
import {
  ISSUE_ASSET_EXT,
  ISSUE_ASSET_NAME,
  ISSUE_ID_PREFIX,
  type CopyDecision,
  type Issue,
  type IssueAttachment,
  type IssueOp,
} from "./types.ts";
import { parseIssueOp } from "./validate.ts";

export const newIssueId = (): string => `${ISSUE_ID_PREFIX}${randomBytes(3).toString("hex")}`;
export const newOpId = (): string => `op-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
export const defaultDevice = (): string => hostname().replace(/\.local$/, "");
export const defaultActor = (env: NodeJS.ProcessEnv = process.env): string => detectActor(env).actor;

const GIT_HOOK_ENV_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
] as const;

/** Return a copy of `base` stripped of git hook/repo override vars so `cwd` or `--git-dir` is authoritative. */
export function cleanGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of GIT_HOOK_ENV_VARS) delete env[key];
  return env;
}

/** Resolve the shared git common directory for `cwd` (same across all linked worktrees), or null. */
export function resolveGitCommonDir(cwd = process.cwd()): string | null {
  try {
    const out = execFileSync("git", ["rev-parse", "--git-common-dir"], {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out ? resolve(cwd, out) : null;
  } catch {
    return null;
  }
}

/** Resolve the universal issues directory: `CONTEXT_ISSUES_DIR`, else `<git-common-dir>/issues`. */
export function resolveIssuesDir(cwd = process.cwd(), env = process.env): string {
  if (env.CONTEXT_ISSUES_DIR) return resolve(cwd, env.CONTEXT_ISSUES_DIR);
  const common = resolveGitCommonDir(cwd);
  if (common) return join(common, "issues");
  return resolve(cwd, ".local/issues");
}

/** Current git branch name for `cwd`, or undefined if detached / outside git. */
export function currentGitBranch(cwd = process.cwd()): string | undefined {
  try {
    const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return branch && branch !== "HEAD" ? branch : undefined;
  } catch {
    return undefined;
  }
}

const HEX_COMMIT = /^[0-9a-f]{7,40}$/i;

/** Current HEAD full commit SHA for `cwd`, or undefined outside git. */
export function currentGitCommit(cwd = process.cwd()): string | undefined {
  try {
    const sha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return HEX_COMMIT.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve symbolic git refs (e.g. `HEAD`, `HEAD~1`) to a full SHA; preserve explicit hex SHAs verbatim. */
export function resolveGitCommit(ref: string, cwd = process.cwd()): string {
  const clean = ref.trim();
  if (!clean || HEX_COMMIT.test(clean)) return clean;
  try {
    const sha = execFileSync("git", ["rev-parse", "--verify", `${clean}^{commit}`], {
      cwd,
      env: cleanGitEnv(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return HEX_COMMIT.test(sha) ? sha : clean;
  } catch {
    return clean;
  }
}

/**
 * Check whether `commit` is an ancestor of local `refs/heads/main`.
 * Returns `null` outside git or when `refs/heads/main` does not exist so non-git fixtures stay unaffected.
 */
export function isGitCommitOnMain(commit: string, cwd = process.cwd()): boolean | null {
  const env = cleanGitEnv();
  try {
    execFileSync("git", ["rev-parse", "--verify", "refs/heads/main^{commit}"], {
      cwd,
      env,
      stdio: ["ignore", "ignore", "ignore"],
    });
  } catch {
    return null;
  }
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", commit, "refs/heads/main"], {
      cwd,
      env,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return true;
  } catch {
    return false;
  }
}

/** Append-only JSONL issue operation log, shared across worktrees and served by context-hub. */
export class IssueStore {
  readonly dir: string;
  readonly opsPath: string;
  readonly assets: IssueAssetStore;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    this.opsPath = join(dir, "ops.jsonl");
    this.assets = new IssueAssetStore(join(dir, "assets"));
  }

  /** Every valid op in arrival order (deduped by opId). */
  readOps(): IssueOp[] {
    if (!existsSync(this.opsPath)) return [];
    const seen = new Set<string>();
    const ops: IssueOp[] = [];
    for (const line of readFileSync(this.opsPath, "utf8").split("\n")) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      const op = parseIssueOp(parsed);
      if (!op || seen.has(op.opId)) continue;
      seen.add(op.opId);
      ops.push(op);
    }
    return ops;
  }

  /** Ops strictly after 1-based arrival cursor `after` (0 = all). */
  opsAfter(after: number): { ops: IssueOp[]; cursor: number } {
    const all = this.readOps();
    const start = Math.max(0, Math.min(all.length, Math.floor(after)));
    return { ops: all.slice(start), cursor: all.length };
  }

  /** Append valid, unseen ops idempotently. Returns newly stored ops, all accepted IDs, and cursor. */
  append(incoming: readonly unknown[]): { fresh: IssueOp[]; accepted: string[]; cursor: number } {
    const existing = this.readOps();
    const seen = new Set(existing.map((o) => o.opId));
    const fresh: IssueOp[] = [];
    const accepted: string[] = [];

    for (const raw of incoming) {
      const op = parseIssueOp(raw);
      if (!op) continue;
      accepted.push(op.opId);
      if (seen.has(op.opId)) continue;
      seen.add(op.opId);
      fresh.push(op);
    }

    if (fresh.length > 0) {
      const chunk = `${fresh.map((o) => JSON.stringify(o)).join("\n")}\n`;
      appendFileSync(this.opsPath, chunk, "utf8");
    }
    return { fresh, accepted, cursor: existing.length + fresh.length };
  }

  /** Current derived projection of all issues. */
  project(): Map<string, Issue> {
    return projectIssues(this.readOps());
  }

  /** Latest copy review decisions recorded in the op log. */
  projectCopy(): Map<string, CopyDecision> {
    return projectCopy(this.readOps());
  }
}

/** Content-addressed attachment store isolated to `<issues-dir>/assets/<sha256>.<ext>`. */
export class IssueAssetStore {
  readonly dir: string;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }

  path(name: string): string {
    return join(this.dir, name);
  }

  has(name: string): boolean {
    return ISSUE_ASSET_NAME.test(name) && existsSync(this.path(name));
  }

  /** Store bytes under `<sha>.<ext>` if they hash to `<sha>`. Returns false on hash or name mismatch. */
  put(name: string, bytes: Buffer): boolean {
    if (!ISSUE_ASSET_NAME.test(name)) return false;
    const expected = name.slice(0, 64);
    if (createHash("sha256").update(bytes).digest("hex") !== expected) return false;
    if (!this.has(name)) {
      const target = this.path(name);
      const tmp = `${target}.${String(process.pid)}.tmp`;
      writeFileSync(tmp, bytes);
      renameSync(tmp, target);
    }
    return true;
  }

  /** Hash and store a local file, returning its `{ sha, ext, caption? }` descriptor. */
  storeFile(filePath: string, caption?: string): IssueAttachment {
    const bytes = readFileSync(filePath);
    const rawExt = extname(filePath).slice(1).toLowerCase();
    const ext = ISSUE_ASSET_EXT.test(rawExt) ? rawExt : "bin";
    const sha = createHash("sha256").update(bytes).digest("hex");
    this.put(`${sha}.${ext}`, bytes);
    return caption ? { sha, ext, caption } : { sha, ext };
  }
}
