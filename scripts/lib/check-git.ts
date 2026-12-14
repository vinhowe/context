// Shared git-ref reading, changed-file discovery, baseline ratcheting, and CLI formatting for check scripts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export type CheckMode = "all" | "staged" | "files" | { readonly base: string };

export interface RatchetFinding {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
  readonly subject: string;
}

export const COMMON_SKIP_RE =
  /(^|\/)(?:node_modules|dist|out|build|release|target|vendor|\.svelte-kit|\.svelte-check|\.claude)\//;

export const git = (root: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "core.quotePath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 << 20,
    stdio: ["ignore", "pipe", "ignore"],
  });

export function tryGit(root: string, ...args: string[]): string | null {
  try {
    return git(root, ...args);
  } catch {
    return null;
  }
}

export const readGitRef = (root: string, spec: string): string | null => tryGit(root, "show", spec);

/** One Git process for the repo-wide copy scan. Honor GIT_INDEX_FILE and
 * read each blob by byte length so embedded delimiters cannot shift paths. */
export function readIndexFiles(root: string, paths: readonly string[]): Map<string, string> {
  const files = new Map<string, string>();
  if (!paths.length) return files;
  const data = execFileSync("git", ["cat-file", "--batch=%(objecttype) %(objectsize)", "-Z"], {
    cwd: root,
    input: paths.map((path) => `:${path}\0`).join(""),
    maxBuffer: 64 << 20,
  });
  let offset = 0;
  for (const path of paths) {
    const headerEnd = data.indexOf(0, offset);
    const match = /^blob (\d+)$/.exec(data.toString("ascii", offset, headerEnd));
    if (!match) throw new Error(`Cannot read staged blob for ${path}`);
    const start = headerEnd + 1;
    const end = start + Number(match[1]);
    if (data[end] !== 0) throw new Error(`Incomplete staged blob for ${path}`);
    files.set(path, data.toString("utf8", start, end));
    offset = end + 1;
  }
  return files;
}

export const readDisk = (root: string, path: string): string | null =>
  existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8") : null;

const hasMergeHead = (root: string): boolean => tryGit(root, "rev-parse", "--verify", "-q", "MERGE_HEAD") !== null;

const baselineRefs = (root: string): string[] => (hasMergeHead(root) ? ["HEAD", "MERGE_HEAD"] : ["HEAD"]);

export function changedFiles(root: string, base = "HEAD"): string[] {
  const tracked = git(root, "diff", "--name-only", "--no-renames", "-z", base, "--");
  const untracked = git(root, "ls-files", "--others", "--exclude-standard", "-z");
  return [...new Set((tracked + untracked).split("\0").filter(Boolean))].sort();
}

export function pathsFor(
  root: string,
  mode: CheckMode,
  args: readonly string[],
  wanted: (path: string) => boolean,
): string[] {
  const raw =
    mode === "all"
      ? git(root, "ls-files", "-z").split("\0")
      : mode === "staged"
        ? git(root, "diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z").split("\0")
        : args.length
          ? args.map((a) => relative(root, resolve(a)))
          : changedFiles(root, typeof mode === "object" ? mode.base : "HEAD");
  return raw.filter((p) => p && !p.startsWith("..") && wanted(p));
}

function parseCheckMode(argv: readonly string[]): CheckMode {
  const base = argv.find((arg) => arg.startsWith("--base="))?.slice("--base=".length);
  if (base) {
    if (!/^[0-9a-f]{40}$/.test(base)) throw new Error("Expected a resolved commit for --base");
    return { base };
  }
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
  const refs = typeof opts.mode === "object" ? [opts.mode.base] : opts.mode === "all" ? [] : baselineRefs(opts.root);
  const found: T[] = [];
  for (const path of opts.paths) {
    const afterText = readNow(path);
    if (afterText === null) continue;
    const after = opts.lint(path, afterText);
    if (after.length === 0) continue;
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

export function runFindingCli<T extends RatchetFinding & { readonly message: string }>(
  argv: readonly string[],
  run: (mode: CheckMode, files: string[]) => T[],
  lead: (count: number, mode: CheckMode) => string,
): number {
  const mode = parseCheckMode(argv);
  const found = run(
    mode,
    argv.filter((a) => !a.startsWith("--")),
  ).sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  if (!found.length) return 0;
  const lines = [lead(found.length, mode), ...found.map((p) => `  ${p.file}:${p.line}  ${p.rule}  ${p.message}`)];
  console.error(lines.join("\n"));
  return 1;
}
