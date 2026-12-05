// Shared git-ref reading, changed-file discovery, and baseline ratcheting for check-{design,invariants,size}.ts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export type CheckMode = "all" | "staged" | "files";

export interface RatchetFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly subject: string;
}

export const git = (root: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });

export function readGitRef(root: string, spec: string): string | null {
  try {
    return git(root, "show", spec);
  } catch {
    return null;
  }
}

export const readDisk = (root: string, path: string): string | null =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null;

export function hasMergeHead(root: string): boolean {
  try {
    git(root, "rev-parse", "--verify", "-q", "MERGE_HEAD");
    return true;
  } catch {
    return false;
  }
}

const baselineRefs = (root: string): string[] => (hasMergeHead(root) ? ["HEAD", "MERGE_HEAD"] : ["HEAD"]);

export function changedFiles(root: string): string[] {
  const tracked = git(root, "diff", "--name-only", "HEAD").split("\n");
  const untracked = git(root, "ls-files", "--others", "--exclude-standard").split("\n");
  return [...tracked, ...untracked].filter(Boolean);
}

export function pathsFor(
  root: string,
  mode: CheckMode,
  args: readonly string[],
  wanted: (path: string) => boolean,
): string[] {
  const raw =
    mode === "all"
      ? git(root, "ls-files").split("\n")
      : mode === "staged"
        ? git(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")
        : args.length
          ? args.map((a) => relative(root, resolve(a)))
          : changedFiles(root);
  return raw.filter((p) => p && !p.startsWith("..") && wanted(p));
}

export function parseCheckMode(argv: readonly string[]): CheckMode {
  return argv.includes("--all") ? "all" : argv.includes("--staged") ? "staged" : "files";
}

export function ratchetFindings<T extends RatchetFinding>(
  before: readonly T[],
  after: readonly T[],
  alwaysClean: ReadonlySet<string>,
): T[] {
  const key = (p: T) => `${p.file}\0${p.rule}\0${p.subject}`;
  const budget = new Map<string, number>();
  for (const p of before) budget.set(key(p), (budget.get(key(p)) ?? 0) + 1);
  return after.filter((p) => {
    if (alwaysClean.has(p.rule)) return true;
    const left = budget.get(key(p)) ?? 0;
    if (left > 0) {
      budget.set(key(p), left - 1);
      return false;
    }
    return true;
  });
}

export function runRatchetedCheck<T extends RatchetFinding>(opts: {
  readonly root: string;
  readonly mode: CheckMode;
  readonly paths: readonly string[];
  readonly lint: (path: string, text: string) => T[];
  readonly alwaysClean: ReadonlySet<string>;
}): T[] {
  const readNow =
    opts.mode === "staged" ? (p: string) => readGitRef(opts.root, `:${p}`) : (p: string) => readDisk(opts.root, p);
  const refs = opts.mode === "all" ? [] : baselineRefs(opts.root);
  const found: T[] = [];
  for (const path of opts.paths) {
    const afterText = readNow(path);
    if (afterText === null) continue;
    const after = opts.lint(path, afterText);
    if (opts.mode === "all") {
      found.push(...after);
      continue;
    }
    let remaining = after;
    for (const ref of refs) {
      const beforeText = readGitRef(opts.root, `${ref}:${path}`);
      if (beforeText !== null) remaining = ratchetFindings(opts.lint(path, beforeText), remaining, opts.alwaysClean);
    }
    found.push(...remaining);
  }
  return found;
}
