// Repo-wide and ratcheted invariant checker (zero external dependencies; runs in milliseconds).
//
// Always-clean repo invariants:
//   - invariant/no-case-collision          zero macOS case-insensitive path collisions
//   - invariant/agents-ui-primitives       packages/ui & packages/agents UI keep only non-focus-trapping primitives
//   - invariant/copy-catalog-keys          every static Copy/Text/copy()/variant() key exists in copy/catalog.toml
//   - invariant/no-dom-test-env            no jsdom/happy-dom in unit tests
//   - invariant/no-canvas2d-in-gpu         no Canvas 2D fallback inside apps/canvas-web/src/lib/gpu/
//   - invariant/no-webgl                   no WebGL/WebGL2 contexts or APIs (WebGPU/Metal only)
//   - invariant/no-raw-popover-api         no raw showPopover()/popover="manual"/fixed-in-FloatingBar outside TopLayerPopover
//   - invariant/no-window-viewport-in-embedded-canvas  use getCanvasContainerBounds() instead of window.innerWidth/Height
//   - invariant/no-raw-focusout-close      use isFocusWithinEditorScope() in Canvas onfocusout handlers inspecting relatedTarget
//   - invariant/single-key-scope-classifier  use data-key-scope + packages/agents/src/keys/keyScope.ts instead of ad-hoc selectors
//   - invariant/no-main-thread-metal-wait  no waitUntilCompleted() outside MetalTextureUploader; bounded frameSemaphore before drawable
//   - invariant/no-unbounded-image-decode  route image decoding through BlobImageDecode.swift
//   - invariant/no-per-frame-json-ffi      no *_json FFI calls inside MetalCanvasRenderer.draw(in:)
//   - invariant/broken-doc-paths           no broken backticked repo paths in active docs
//   - invariant/agent-context-budget       root AGENTS.md+CLAUDE.md <= 8KB, scoped CLAUDE.md/AGENTS.md <= 3KB
//   - invariant/no-wall-clock-in-tests     no Date.now()/new Date() in unit tests
//   - invariant/no-real-time-wait-in-tests no setTimeout/sleep waits in tests
//   - invariant/no-polling-loop-in-tests   no ad-hoc while/await polling loops in tests
//   - invariant/no-test-in-loop            no it()/test() calls inside loops
//   - invariant/no-async-in-raw-effect     no async/promise work inside raw $effect (use watch, {#await}, or event handler)
//
// Ratcheted per-file invariants (only new or worse vs HEAD fail):
//   - invariant/no-unreasoned-effect, no-effect-self-mutation, no-frame-waits-in-browser-tests,
//     no-unreasoned-skip-or-timeout, require-suppression-reason, no-low-value-comments
//
// Usage:
//   node scripts/check-invariants.ts [files...]  repo checks + changed working-tree files vs HEAD
//   node scripts/check-invariants.ts --staged    repo checks + staged files vs HEAD (pre-commit hook)
//   node scripts/check-invariants.ts --all       report every finding across the repo
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import {
  type AgentContextFile,
  checkAgentContextBudget,
  checkAgentsUiPrimitives,
  checkCaseCollisions,
  checkCopyCatalogRefs,
  checkDocPaths,
  parseCatalogKeys,
} from "./invariants-repo-rules.ts";
import { type InvariantProblem, lintInvariantFile } from "./invariants-rules.ts";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSIONS = new Set([".ts", ".mts", ".cts", ".svelte", ".rs", ".swift"]);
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
  "invariant/single-key-scope-classifier",
  "invariant/no-main-thread-metal-wait",
  "invariant/no-unbounded-image-decode",
  "invariant/no-per-frame-json-ffi",
  "invariant/broken-doc-paths",
  "invariant/agent-context-budget",
  "invariant/no-wall-clock-in-tests",
  "invariant/no-real-time-wait-in-tests",
  "invariant/no-polling-loop-in-tests",
  "invariant/no-test-in-loop",
  "invariant/no-async-in-raw-effect",
]);
const SKIP = [
  /(^|\/)node_modules\//,
  /(^|\/)(dist|out|build|release|target|vendor)\//,
  /(^|\/)\.svelte-kit\//,
  /(^|\/)\.svelte-check\//,
  /(^|\/)\.claude\//,
  /^scripts\/check-invariants\.test\.ts$/,
  /^scripts\/invariants-platform-rules\.ts$/,
  /^scripts\/invariants-repo-rules\.ts$/,
  /^scripts\/invariants-rules\.ts$/,
  /^scripts\/invariants-svelte-rules\.ts$/,
];

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });

function wanted(path: string): boolean {
  return EXTENSIONS.has(extname(path)) && !SKIP.some((re) => re.test(path));
}

function readIndex(path: string): string | null {
  try {
    return git("show", `:${path}`);
  } catch {
    return null;
  }
}

function readRef(ref: string, path: string): string | null {
  try {
    return git("show", `${ref}:${path}`);
  } catch {
    return null;
  }
}

function baselineRefs(): string[] {
  try {
    git("rev-parse", "--verify", "-q", "MERGE_HEAD");
    return ["HEAD", "MERGE_HEAD"];
  } catch {
    return ["HEAD"];
  }
}

const readDisk = (path: string): string | null =>
  existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : null;

/** Keep only ratcheted violations that exceed HEAD's count for `(file, rule, subject)`. */
export function ratchetInvariants(
  before: readonly InvariantProblem[],
  after: readonly InvariantProblem[],
): InvariantProblem[] {
  const key = (p: InvariantProblem) => `${p.file}\0${p.rule}\0${p.subject}`;
  const budget = new Map<string, number>();
  for (const p of before) budget.set(key(p), (budget.get(key(p)) ?? 0) + 1);
  return after.filter((p) => {
    if (ALWAYS_CLEAN_RULES.has(p.rule)) return true;
    const left = budget.get(key(p)) ?? 0;
    if (left > 0) {
      budget.set(key(p), left - 1);
      return false;
    }
    return true;
  });
}

type Mode = "all" | "staged" | "files";

function changedFiles(): string[] {
  const tracked = git("diff", "--name-only", "HEAD").split("\n");
  const untracked = git("ls-files", "--others", "--exclude-standard").split("\n");
  return [...tracked, ...untracked].filter(Boolean);
}

function pathsFor(mode: Mode, args: string[]): string[] {
  const raw =
    mode === "all"
      ? git("ls-files").split("\n")
      : mode === "staged"
        ? git("diff", "--cached", "--name-only", "--diff-filter=ACMR").split("\n")
        : args.length
          ? args.map((a) => relative(ROOT, resolve(a)))
          : changedFiles();
  return raw.filter((p) => p && !p.startsWith("..") && wanted(p));
}

function isActiveDocFile(path: string): boolean {
  if (!path.endsWith(".md") || path.includes("/archive/")) return false;
  if (path === "AGENTS.md" || path === "CLAUDE.md") return true;
  if (/^docs\/[^/]+\.md$/.test(path)) return true;
  return /^(?:apps|packages)\/[^/]+\/(?:CLAUDE|DESIGN|README)\.md$/.test(path);
}

function runDocPathChecks(tracked: readonly string[], mode: Mode): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  const pathExists = (relPath: string): boolean => existsSync(join(ROOT, relPath));
  for (const path of tracked.filter(isActiveDocFile)) {
    const text = (mode === "staged" ? readIndex(path) : null) ?? readDisk(path);
    if (text !== null) out.push(...checkDocPaths(path, text, pathExists));
  }
  return out;
}

function isAgentContextFile(path: string): boolean {
  if (path === "AGENTS.md" || path === "CLAUDE.md") return true;
  return /^(?:apps|packages|crates|hub)\/[^/]+\/(?:AGENTS|CLAUDE)\.md$/.test(path);
}

function runAgentContextBudget(tracked: readonly string[], mode: Mode): InvariantProblem[] {
  const candidates = new Set(tracked.filter(isAgentContextFile));
  if (mode !== "staged") {
    for (const p of changedFiles().filter(isAgentContextFile)) candidates.add(p);
  }
  const files: AgentContextFile[] = [];
  for (const path of candidates) {
    const text = (mode === "staged" ? readIndex(path) : null) ?? readDisk(path);
    if (text !== null) files.push({ path, bytes: Buffer.byteLength(text, "utf8") });
  }
  return checkAgentContextBudget(files);
}

function runRepoWideChecks(mode: Mode): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  const tracked = git("ls-files").split("\n").filter(Boolean);
  out.push(...checkCaseCollisions(tracked));
  out.push(...runDocPathChecks(tracked, mode));
  out.push(...runAgentContextBudget(tracked, mode));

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

  const readNow = mode === "staged" ? readIndex : readDisk;
  const catalogText = readNow("copy/catalog.toml") ?? readDisk("copy/catalog.toml") ?? "";
  const catalogKeys = parseCatalogKeys(catalogText);
  const copyCandidates = tracked.filter(
    (p) =>
      ((p.startsWith("apps/") || p.startsWith("packages/")) && (p.endsWith(".svelte") || p.endsWith(".ts"))) ||
      (p.startsWith("apps/canvas-ipad/Sources/") && p.endsWith(".swift")),
  );
  for (const path of copyCandidates) {
    const text = (mode === "staged" ? readIndex(path) : null) ?? readDisk(path);
    if (text !== null) out.push(...checkCopyCatalogRefs(path, text, catalogKeys));
  }
  return out;
}

function check(mode: Mode, args: string[]): InvariantProblem[] {
  const out = runRepoWideChecks(mode);
  const paths = pathsFor(mode, args);
  const readNow = mode === "staged" ? readIndex : readDisk;
  const refs = mode === "all" ? [] : baselineRefs();
  for (const path of paths) {
    const afterText = readNow(path);
    if (afterText === null) continue;
    const after = lintInvariantFile(path, afterText);
    if (mode === "all") {
      out.push(...after);
      continue;
    }
    let remaining = after;
    for (const ref of refs) {
      const beforeText = readRef(ref, path);
      if (beforeText !== null) remaining = ratchetInvariants(lintInvariantFile(path, beforeText), remaining);
    }
    out.push(...remaining);
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function formatProblems(found: readonly InvariantProblem[], mode: Mode): string {
  const lead = mode === "all" ? `${found.length} invariant lint findings:` : `${found.length} invariant violation(s):`;
  return [lead, ...found.map((p) => `  ${p.file}:${p.line}  ${p.rule}  ${p.message}`)].join("\n");
}

function main(argv: string[]): number {
  const mode: Mode = argv.includes("--all") ? "all" : argv.includes("--staged") ? "staged" : "files";
  const found = check(
    mode,
    argv.filter((a) => !a.startsWith("--")),
  );
  if (!found.length) return 0;
  console.error(formatProblems(found, mode));
  return 1;
}

if (process.argv[1] === import.meta.filename) process.exitCode = main(process.argv.slice(2));
