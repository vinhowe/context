// Repo-wide and ratcheted invariant checker (zero external dependencies; runs in milliseconds).
//
// Usage:
//   node scripts/check-invariants.ts [files...]  repo checks + changed working-tree files vs HEAD
//   node scripts/check-invariants.ts --staged    repo checks + staged files vs HEAD (pre-commit hook)
//   node scripts/check-invariants.ts --all       report every finding across the repo
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import {
  type AgentContextFile,
  checkAgentContextBudget,
  checkAgentsUiPrimitives,
  checkCaseCollisions,
  checkCopyCatalogRefs,
  checkDocPaths,
  checkT3Sync,
  parseCatalogKeys,
} from "./invariants-repo-rules.ts";
import { type InvariantProblem, lintInvariantFile } from "./invariants-rules.ts";
import {
  changedFiles,
  type CheckMode,
  COMMON_SKIP_RE,
  git,
  pathsFor,
  ratchetFindings,
  readDisk,
  readGitRef,
  readIndexFiles,
  runFindingCli,
  runRatchetedCheck,
} from "./lib/check-git.ts";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSIONS = new Set([".ts", ".mts", ".cts", ".svelte", ".rs", ".swift"]);
const SELF_RULES_RE = /^scripts\/(?:check-invariants\.test|invariants-[^/]+)\.ts$/;
const ALWAYS_CLEAN_RULES = new Set([
  "invariant/no-case-collision",
  "invariant/agents-ui-primitives",
  "invariant/copy-catalog-keys",
  "invariant/no-dom-test-env",
  "invariant/no-canvas2d-in-gpu",
  "invariant/no-lucide-icons",
  "invariant/no-webgl",
  "invariant/no-raw-resize-observer",
  "invariant/no-raw-popover-api",
  "invariant/no-window-viewport-in-embedded-canvas",
  "invariant/no-raw-focusout-close",
  "invariant/no-raw-dom-focus-loss",
  "invariant/single-key-scope-classifier",
  "invariant/no-main-thread-metal-wait",
  "invariant/no-unbounded-image-decode",
  "invariant/no-per-frame-json-ffi",
  "invariant/broken-doc-paths",
  "invariant/t3-version-sync",
  "invariant/agent-context-budget",
  "invariant/no-wall-clock-in-tests",
  "invariant/no-real-time-wait-in-tests",
  "invariant/no-polling-loop-in-tests",
  "invariant/no-test-in-loop",
  "invariant/no-async-in-raw-effect",
]);

const wanted = (path: string): boolean =>
  EXTENSIONS.has(extname(path)) && !COMMON_SKIP_RE.test(path) && !SELF_RULES_RE.test(path);

const readFileForMode = (path: string, mode: CheckMode): string | null =>
  (mode === "staged" ? readGitRef(ROOT, `:${path}`) : null) ?? readDisk(ROOT, path);

/** Keep only ratcheted violations that exceed HEAD's count for `(file, rule, subject)`. */
export function ratchetInvariants(
  before: readonly InvariantProblem[],
  after: readonly InvariantProblem[],
): InvariantProblem[] {
  return ratchetFindings(before, after, ALWAYS_CLEAN_RULES);
}

const isActiveDocFile = (p: string): boolean =>
  p.endsWith(".md") &&
  !p.includes("/archive/") &&
  (p === "AGENTS.md" ||
    p === "CLAUDE.md" ||
    /^docs\/[^/]+\.md$/.test(p) ||
    /^(?:apps|packages)\/[^/]+\/(?:CLAUDE|DESIGN|README)\.md$/.test(p));

const isAgentContextFile = (p: string): boolean =>
  p === "AGENTS.md" || p === "CLAUDE.md" || /^(?:apps|packages|crates|hub)\/[^/]+\/(?:AGENTS|CLAUDE)\.md$/.test(p);

function runDocPathChecks(tracked: readonly string[], mode: CheckMode): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  const pathExists = (relPath: string): boolean => existsSync(join(ROOT, relPath));
  for (const path of tracked.filter(isActiveDocFile)) {
    const text = readFileForMode(path, mode);
    if (text !== null) out.push(...checkDocPaths(path, text, pathExists));
  }
  return out;
}

function runAgentContextBudget(tracked: readonly string[], mode: CheckMode): InvariantProblem[] {
  const candidates = new Set(tracked.filter(isAgentContextFile));
  if (mode !== "staged") {
    for (const p of changedFiles(ROOT).filter(isAgentContextFile)) candidates.add(p);
  }
  const files: AgentContextFile[] = [];
  for (const path of candidates) {
    const text = readFileForMode(path, mode);
    if (text !== null) files.push({ path, bytes: Buffer.byteLength(text, "utf8") });
  }
  return checkAgentContextBudget(files);
}

const GIT_HOOK_ENV_KEYS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_PREFIX"] as const;

function runVendorGit(vendorRoot: string, args: readonly string[]): string | null {
  if (!existsSync(join(vendorRoot, ".git"))) return null;
  const env = { ...process.env };
  for (const key of GIT_HOOK_ENV_KEYS) delete env[key];
  try {
    return execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd: vendorRoot,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return null;
  }
}

function readVendorCommitSha(mode: CheckMode, vendorRoot: string): string | null {
  if (mode === "staged") {
    const line = git(ROOT, "ls-files", "--stage", "vendor/t3code").trim();
    const match = /^160000 ([0-9a-f]{40})\s/.exec(line);
    if (match?.[1]) return match[1];
  }
  const head = runVendorGit(vendorRoot, ["rev-parse", "HEAD"])?.trim();
  if (head) return head;
  const line = git(ROOT, "ls-tree", "HEAD", "vendor/t3code").trim();
  const match = /^160000 commit ([0-9a-f]{40})\t/.exec(line);
  return match?.[1] ?? null;
}

function runT3SyncChecks(mode: CheckMode): InvariantProblem[] {
  const sidebarPackageJson = readFileForMode("apps/sidebar/package.json", mode);
  const rootWorkspaceYaml = readFileForMode("pnpm-workspace.yaml", mode);
  const releasePinJson = readFileForMode("packages/agents/t3-release.json", mode);
  if (sidebarPackageJson === null || rootWorkspaceYaml === null || releasePinJson === null) return [];
  const vendorRoot = join(ROOT, "vendor/t3code");
  const vendorHydrated = existsSync(join(vendorRoot, "package.json"));
  return checkT3Sync({
    sidebarPackageJson,
    rootWorkspaceYaml,
    releasePinJson,
    vendorCommitSha: readVendorCommitSha(mode, vendorRoot),
    vendorWorkspaceYaml: vendorHydrated ? readDisk(ROOT, "vendor/t3code/pnpm-workspace.yaml") : null,
    vendorDirtyStatus: vendorHydrated ? runVendorGit(vendorRoot, ["status", "--porcelain"]) : null,
  });
}

function runRepoWideChecks(mode: CheckMode): InvariantProblem[] {
  const tracked = git(ROOT, "ls-files", "-z").split("\0").filter(Boolean);
  const out: InvariantProblem[] = [
    ...checkCaseCollisions(tracked),
    ...runDocPathChecks(tracked, mode),
    ...runAgentContextBudget(tracked, mode),
    ...runT3SyncChecks(mode),
  ];

  for (const relUiDir of [
    "packages/ui/src",
    "packages/agents/src/components/ui",
    "packages/agents/src/lib/components/ui",
  ]) {
    const uiDir = join(ROOT, relUiDir);
    if (!existsSync(uiDir)) continue;
    const entries = readdirSync(uiDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() || e.name.endsWith(".svelte"))
      .map((e) => e.name);
    out.push(...checkAgentsUiPrimitives(entries, relUiDir));
  }

  const catalogKeys = parseCatalogKeys(readFileForMode("copy/catalog.toml", mode) ?? "");
  const copyCandidates = tracked.filter(
    (p) =>
      ((p.startsWith("apps/") || p.startsWith("packages/")) && (p.endsWith(".svelte") || p.endsWith(".ts"))) ||
      (p.startsWith("apps/canvas-ipad/Sources/") && p.endsWith(".swift")),
  );
  const staged = mode === "staged" ? readIndexFiles(ROOT, copyCandidates) : null;
  for (const path of copyCandidates) {
    const text = staged ? staged.get(path) : readDisk(ROOT, path);
    if (text != null) out.push(...checkCopyCatalogRefs(path, text, catalogKeys));
  }
  return out;
}

function check(mode: CheckMode, args: string[]): InvariantProblem[] {
  return [
    ...runRepoWideChecks(mode),
    ...runRatchetedCheck({
      root: ROOT,
      mode,
      paths: pathsFor(ROOT, mode, args, wanted),
      lint: lintInvariantFile,
      alwaysClean: ALWAYS_CLEAN_RULES,
    }),
  ];
}

if (process.argv[1] === import.meta.filename) {
  process.exitCode = runFindingCli(process.argv.slice(2), check, (n, mode) =>
    mode === "all" ? `${n} invariant lint findings:` : `${n} invariant violation(s):`,
  );
}
