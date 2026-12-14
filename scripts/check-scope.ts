// Workspace graph, changed-file scoping, and fingerprint caching for `pnpm check`.
// Zero external dependencies; pure planning logic is unit-tested in scripts/check-scope.test.ts.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { changedFiles, git, tryGit } from "./lib/check-git.ts";

export interface WorkspaceInfo {
  readonly dir: string;
  readonly name: string;
  readonly hasTypecheck: boolean;
  readonly hasTest: boolean;
  readonly workspaceDeps: readonly string[];
}

export interface ScopePlan {
  readonly fullScope: boolean;
  readonly reason: string;
  readonly changedFiles: readonly string[];
  readonly typecheckWorkspaces: readonly WorkspaceInfo[];
  readonly testWorkspaces: readonly WorkspaceInfo[];
  readonly runScriptsTypecheck: boolean;
  readonly runScriptsTests: boolean;
  readonly tsLintFiles: readonly string[];
  readonly svelteLintFiles: readonly string[];
  readonly formatFiles: readonly string[];
  readonly runKnip: boolean;
}

export interface CheckCacheEntry {
  readonly key: string;
  readonly full: boolean;
  readonly summary: readonly string[];
}

const ROOT_FULL_SCOPE_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "tsconfig.json",
  "eslint.config.ts",
  "knip.ts",
  ".oxlintrc.json",
  ".prettierrc",
  ".prettierrc.json",
  ".prettierignore",
]);

const LINT_EXTS = new Set([".ts", ".mts", ".cts", ".svelte", ".js", ".mjs", ".cjs"]);
const FORMAT_EXTS = new Set([...LINT_EXTS, ".json", ".css", ".md", ".html", ".yaml", ".yml"]);
const KNIP_EXTS = new Set([...LINT_EXTS, ".json", ".css"]);
const IGNORED_PATH_RE =
  /(^|\/)(node_modules|dist|out|build|release|target|vendor|\.data|\.local|\.svelte-kit|\.svelte-check|\.wrangler|\.claude)\//;
const KNIP_RESOLUTION_RE =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|knip\.ts|\.gitignore|pnpm-lock\.yaml|pnpm-workspace\.yaml)$/;

interface RawPkgJson {
  name?: unknown;
  scripts?: Record<string, unknown>;
  dependencies?: Record<string, unknown>;
  devDependencies?: Record<string, unknown>;
}

function readWorkspaceInfo(root: string, dir: string): WorkspaceInfo | null {
  const pkgPath = join(root, dir, "package.json");
  if (!existsSync(pkgPath)) return null;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as RawPkgJson;
  if (typeof pkg.name !== "string") return null;
  const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  const workspaceDeps = Object.entries(allDeps)
    .filter(([, ver]) => typeof ver === "string" && ver.startsWith("workspace:"))
    .map(([dep]) => dep)
    .sort();
  return {
    dir,
    name: pkg.name,
    hasTypecheck: typeof pkg.scripts?.typecheck === "string",
    hasTest: typeof pkg.scripts?.test === "string",
    workspaceDeps,
  };
}

/** Discover workspace packages (`hub`, `apps/*`, `packages/*`) and their `workspace:*` edges. */
export function loadWorkspaces(root: string): WorkspaceInfo[] {
  const candidates: string[] = ["hub"];
  for (const parent of ["apps", "packages"]) {
    const abs = join(root, parent);
    if (!existsSync(abs)) continue;
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      if (entry.isDirectory()) candidates.push(`${parent}/${entry.name}`);
    }
  }
  const out: WorkspaceInfo[] = [];
  for (const dir of candidates.sort()) {
    const info = readWorkspaceInfo(root, dir);
    if (info) out.push(info);
  }
  return out;
}

function buildReverseDeps(workspaces: readonly WorkspaceInfo[]): Map<string, WorkspaceInfo[]> {
  const reverseDeps = new Map<string, WorkspaceInfo[]>();
  for (const ws of workspaces) {
    for (const dep of ws.workspaceDeps) {
      const list = reverseDeps.get(dep) ?? [];
      list.push(ws);
      reverseDeps.set(dep, list);
    }
  }
  return reverseDeps;
}

function seedAffectedWorkspaces(
  workspaces: readonly WorkspaceInfo[],
  changedFiles: readonly string[],
): WorkspaceInfo[] {
  const seen = new Set<string>();
  const seeds: WorkspaceInfo[] = [];
  for (const file of changedFiles) {
    const owner = workspaces.find((w) => file === w.dir || file.startsWith(`${w.dir}/`));
    if (owner && !seen.has(owner.name)) {
      seen.add(owner.name);
      seeds.push(owner);
    }
  }
  return seeds;
}

/** Compute workspace dirs affected by `changedFiles`, including transitive `workspace:*` dependents. */
export function expandAffectedWorkspaces(
  workspaces: readonly WorkspaceInfo[],
  changedFiles: readonly string[],
): WorkspaceInfo[] {
  const reverseDeps = buildReverseDeps(workspaces);
  const queue = seedAffectedWorkspaces(workspaces, changedFiles);
  const affected = new Map(queue.map((w) => [w.name, w]));
  for (const current of queue) {
    for (const dep of reverseDeps.get(current.name) ?? []) {
      if (affected.has(dep.name)) continue;
      affected.set(dep.name, dep);
      queue.push(dep);
    }
  }
  return [...affected.values()].sort((a, b) => a.dir.localeCompare(b.dir));
}

function isSvelteLintable(path: string): boolean {
  return !IGNORED_PATH_RE.test(path) && (path.endsWith(".svelte") || path.endsWith(".svelte.ts"));
}

function isTsLintable(path: string): boolean {
  return !IGNORED_PATH_RE.test(path) && LINT_EXTS.has(extname(path)) && !isSvelteLintable(path);
}

function isFormattable(path: string): boolean {
  return !IGNORED_PATH_RE.test(path) && FORMAT_EXTS.has(extname(path));
}

function touchesScripts(path: string): boolean {
  return path.startsWith("scripts/") || path === "knip.ts" || path === "eslint.config.ts";
}

function affectsKnip(path: string): boolean {
  return !IGNORED_PATH_RE.test(path) && KNIP_EXTS.has(extname(path));
}

export interface PlanInput {
  readonly workspaces: readonly WorkspaceInfo[];
  readonly changedFiles: readonly string[];
  readonly fileExists: (relPath: string) => boolean;
  readonly forceAll: boolean;
  readonly reason: string;
}

/** Build the minimal sound check plan for a set of changed files (or full repo when needed). */
export function planCheckScope(input: PlanInput): ScopePlan {
  const { workspaces, changedFiles, fileExists, forceAll, reason } = input;
  const rootConfigChanged = changedFiles.some((f) => ROOT_FULL_SCOPE_FILES.has(f) || f.startsWith("prettier.config."));
  const fullScope = forceAll || rootConfigChanged;
  if (fullScope) {
    return {
      fullScope: true,
      reason: forceAll ? "full repo (--all)" : `root config changed (${reason})`,
      changedFiles,
      typecheckWorkspaces: workspaces.filter((w) => w.hasTypecheck),
      testWorkspaces: workspaces.filter((w) => w.hasTest),
      runScriptsTypecheck: true,
      runScriptsTests: true,
      tsLintFiles: [],
      svelteLintFiles: [],
      formatFiles: [],
      runKnip: true,
    };
  }
  const affected = expandAffectedWorkspaces(workspaces, changedFiles);
  const existing = changedFiles.filter(fileExists);
  const scriptsTouched = changedFiles.some(touchesScripts);
  return {
    fullScope: false,
    reason,
    changedFiles,
    typecheckWorkspaces: affected.filter((w) => w.hasTypecheck),
    testWorkspaces: affected.filter((w) => w.hasTest),
    runScriptsTypecheck: scriptsTouched,
    runScriptsTests: scriptsTouched,
    tsLintFiles: existing.filter(isTsLintable),
    svelteLintFiles: existing.filter(isSvelteLintable),
    formatFiles: existing.filter(isFormattable),
    runKnip: changedFiles.some(affectsKnip),
  };
}

const gitTrim = (root: string, ...args: string[]): string => tryGit(root, ...args)?.trim() ?? "";

function resolveBranchBase(root: string, explicitRef: string | null): { ref: string; label: string } | null {
  if (explicitRef) {
    const commit = gitTrim(root, "rev-parse", "--verify", "--end-of-options", `${explicitRef}^{commit}`);
    const base = commit && gitTrim(root, "merge-base", "HEAD", commit);
    if (!base)
      throw new Error(
        `Cannot resolve --since ${explicitRef} to a common ancestor of HEAD. Check the ref and fetch history if needed.`,
      );
    return { ref: base, label: `since ${explicitRef}` };
  }
  const upstream = gitTrim(root, "rev-parse", "--verify", "-q", "@{u}");
  if (upstream) return { ref: upstream, label: "since @{u}" };
  const mainBase = gitTrim(root, "merge-base", "HEAD", "main");
  const head = gitTrim(root, "rev-parse", "HEAD");
  if (mainBase && mainBase !== head) return { ref: mainBase, label: "branch vs main" };
  const parent = gitTrim(root, "rev-parse", "--verify", "-q", "HEAD~1");
  return parent ? { ref: parent, label: "HEAD~1..HEAD" } : null;
}

/** True when the working tree has any staged, unstaged, or untracked changes vs HEAD. */
export function hasDirtyWorkingTree(root: string): boolean {
  return gitTrim(root, "status", "--porcelain").length > 0;
}

/** Detect changed files: staged-only when `staged` is true, working tree if dirty, else since branch base. */
export function detectChangedFiles(
  root: string,
  explicitRef: string | null,
  staged = false,
): { files: string[]; reason: string; base: string | null } {
  if (staged) {
    const files = git(root, "diff", "--cached", "--name-only", "--no-renames", "-z").split("\0").filter(Boolean);
    return { files, reason: "staged vs HEAD", base: null };
  }
  if (!explicitRef) {
    const dirty = changedFiles(root);
    if (dirty.length > 0) return { files: dirty, reason: "working tree vs HEAD", base: null };
  }
  const base = resolveBranchBase(root, explicitRef);
  if (!base) return { files: [], reason: "clean tree", base: null };
  return { files: changedFiles(root, base.ref), reason: base.label, base: base.ref };
}

function readHashableFile(abs: string): Buffer | string {
  if (!existsSync(abs)) return "<deleted>";
  try {
    return readFileSync(abs);
  } catch {
    return "<unreadable>";
  }
}

/** Compute a deterministic fingerprint of HEAD, changed files, and root check config. */
export function computeCheckFingerprint(
  root: string,
  changedFiles: readonly string[],
  staged: boolean,
  base: string | null,
): string {
  const hash = createHash("sha256");
  hash.update(`HEAD:${gitTrim(root, "rev-parse", "HEAD") || "none"}\n`);
  hash.update(`base:${base ?? "HEAD"}\n`);
  const partial = staged ? new Set(git(root, "diff", "--name-only", "-z").split("\0")) : null;
  const inputs = new Set<string>([...changedFiles, ...ROOT_FULL_SCOPE_FILES]);
  for (const rel of [...inputs].sort()) {
    hash.update(`F:${rel}\0`);
    hash.update(readHashableFile(join(root, rel)));
    if (partial?.has(rel)) hash.update(`\0S:${tryGit(root, "show", `:${rel}`) ?? "<deleted>"}`);
    hash.update("\n");
  }
  return hash.digest("hex");
}

export function readCheckCache(cacheFile: string): CheckCacheEntry | null {
  if (!existsSync(cacheFile)) return null;
  try {
    const parsed = JSON.parse(readFileSync(cacheFile, "utf8")) as Partial<CheckCacheEntry>;
    if (typeof parsed.key !== "string" || typeof parsed.full !== "boolean" || !Array.isArray(parsed.summary)) {
      return null;
    }
    return { key: parsed.key, full: parsed.full, summary: parsed.summary.map(String) };
  } catch {
    return null;
  }
}

export function isCacheSatisfied(entry: CheckCacheEntry | null, key: string, wantFull: boolean): boolean {
  if (entry?.key !== key) return false;
  return wantFull ? entry.full : true;
}

export function writeCheckCache(cacheFile: string, entry: CheckCacheEntry): void {
  mkdirSync(dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, `${JSON.stringify(entry, null, 2)}\n`);
}

/** Keep Knip's `--cache` valid only while the repo file list and resolution manifests are unchanged. */
export function syncKnipCache(root: string, cacheDir: string): boolean {
  const listed = tryGit(root, "ls-files", "--cached", "--others", "--deleted", "--exclude-standard", "-z");
  if (listed === null) return false;
  const hash = createHash("sha256");
  hash.update(listed);
  for (const file of listed.split("\0").filter((f) => f && KNIP_RESOLUTION_RE.test(f))) {
    const abs = join(root, file);
    hash.update(`\0${file}\0`);
    hash.update(existsSync(abs) ? readFileSync(abs) : "<deleted>");
  }
  const key = hash.digest("hex");
  const stamp = join(cacheDir, "fingerprint");
  const prev = existsSync(stamp) ? readFileSync(stamp, "utf8").trim() : "";
  if (prev !== key) {
    rmSync(cacheDir, { recursive: true, force: true });
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(stamp, `${key}\n`);
  }
  return true;
}
