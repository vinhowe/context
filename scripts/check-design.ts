// Outtrue-inspired design-system checker for Svelte 5 + Tailwind v4 + @context/ui-theme + copy/catalog.toml:
//
// Always-clean rules (never excused by HEAD baseline):
//   - design/no-important           no `!` important modifiers
//   - design/no-centered-dot        no centered dot `·` in UI markup, copy/catalog.toml, or UI TS/Swift strings
//   - design/no-em-dash-copy        no em dash `—` in UI copy
//   - design/no-sparkles-icon       no cliché `Sparkles` icon
//   - design/button-has-type        explicit `type` attribute on `<button>`
//   - design/svelte-ignore-reason   require a brief reason on `svelte-ignore` comments
//   - web/no-legacy-css-prefixes    no legacy `-ms-overflow-style` / unbacked `::-webkit-scrollbar`
//   - web/no-non-passive-scroll-touch explicit `{ passive }` on scroll/wheel/touch listeners
//   - web/no-clickable-div          prefer native `<button type="button">` over clickable `<div>`/`<span>`
//   - web/require-reduced-motion    pair `animate-*` with `motion-reduce:animate-none` and guard `@keyframes`
//   - web/no-mega-zindex            no 3+ digit `z-index` / `z-[...]` values
//
// Ratcheted rules (only new or increased occurrences vs HEAD fail):
//   - design/no-raw-values, design/no-hardcoded-copy, design/no-native-title-tooltip,
//     design/layout-only-class, design/known-tokens, design/no-unicode-ui-symbols,
//     design/no-unscoped-has, web/no-custom-dialog-div
//
// Usage:
//   node scripts/check-design.ts [files...]  ratchet changed working-tree files vs HEAD
//   node scripts/check-design.ts --staged    ratchet staged files vs HEAD (pre-commit hook)
//   node scripts/check-design.ts --all       report every violation across the repo
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, relative, resolve } from "node:path";
import { collectKnownTokens, type DesignProblem, lintDesignFile } from "./design-rules.ts";

const ROOT = resolve(import.meta.dirname, "..");
const EXTENSIONS = new Set([".svelte", ".css"]);

/** Zero-debt design & web rules enforced strictly on every touched file (never excused by HEAD). */
export const ALWAYS_CLEAN_DESIGN_RULES: ReadonlySet<DesignProblem["rule"]> = new Set([
  "design/no-centered-dot",
  "design/no-em-dash-copy",
  "design/no-sparkles-icon",
  "design/button-has-type",
  "design/svelte-ignore-reason",
  "design/no-important",
  "web/no-legacy-css-prefixes",
  "web/no-non-passive-scroll-touch",
  "web/no-clickable-div",
  "web/require-reduced-motion",
  "web/no-mega-zindex",
]);
const SKIP = [
  /(^|\/)node_modules\//,
  /(^|\/)(dist|out|build|release|target|vendor)\//,
  /(^|\/)\.svelte-kit\//,
  /(^|\/)\.svelte-check\//,
  /(^|\/)\.claude\//,
];

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] });

function isRustSource(path: string): boolean {
  return path.endsWith(".rs") && !path.includes("/tests/") && /^(?:crates|apps\/canvas-server\/src)\//.test(path);
}

function isUiCodeFile(path: string): boolean {
  if (/(?:\.test\.ts|\.d\.ts|_tests\.rs)$/.test(path)) return false;
  if (path.startsWith("apps/canvas-ipad/Sources/") && path.endsWith(".swift")) return true;
  if (isRustSource(path)) return true;
  return /^(?:apps|packages)\//.test(path) && path.endsWith(".ts");
}

function wanted(path: string): boolean {
  if (SKIP.some((re) => re.test(path))) return false;
  if (path === "copy/catalog.toml") return true;
  return EXTENSIONS.has(extname(path)) || isUiCodeFile(path);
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

/** Keep always-clean violations and any ratcheted violations exceeding HEAD's count for `(file, rule, subject)`. */
export function ratchetDesign(before: readonly DesignProblem[], after: readonly DesignProblem[]): DesignProblem[] {
  const key = (p: DesignProblem) => `${p.file}\0${p.rule}\0${p.subject}`;
  const budget = new Map<string, number>();
  for (const p of before) budget.set(key(p), (budget.get(key(p)) ?? 0) + 1);
  return after.filter((p) => {
    if (ALWAYS_CLEAN_DESIGN_RULES.has(p.rule)) return true;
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

function check(mode: Mode, args: string[]): DesignProblem[] {
  const paths = pathsFor(mode, args);
  if (!paths.length) return [];
  const knownTokens = collectKnownTokens(ROOT);
  const readNow = mode === "staged" ? readIndex : readDisk;
  const refs = mode === "all" ? [] : baselineRefs();
  const found: DesignProblem[] = [];
  for (const path of paths) {
    const afterText = readNow(path);
    if (afterText === null) continue;
    const after = lintDesignFile(path, afterText, knownTokens);
    if (mode === "all") {
      found.push(...after);
      continue;
    }
    let remaining = after;
    for (const ref of refs) {
      const beforeText = readRef(ref, path);
      if (beforeText !== null) remaining = ratchetDesign(lintDesignFile(path, beforeText, knownTokens), remaining);
    }
    found.push(...remaining);
  }
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function formatProblems(found: readonly DesignProblem[], mode: Mode): string {
  const lead =
    mode === "all"
      ? `${found.length} design-system lint findings:`
      : `${found.length} new design-system violation(s) vs HEAD:`;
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
