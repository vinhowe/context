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
import { extname, resolve } from "node:path";
import { collectKnownTokens, type DesignProblem, lintDesignFile } from "./design-rules.ts";
import { type CheckMode, parseCheckMode, pathsFor, ratchetFindings, runRatchetedCheck } from "./lib/check-git.ts";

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

/** Keep always-clean violations and any ratcheted violations exceeding HEAD's count for `(file, rule, subject)`. */
export function ratchetDesign(before: readonly DesignProblem[], after: readonly DesignProblem[]): DesignProblem[] {
  return ratchetFindings(before, after, ALWAYS_CLEAN_DESIGN_RULES);
}

function check(mode: CheckMode, args: string[]): DesignProblem[] {
  const paths = pathsFor(ROOT, mode, args, wanted);
  if (!paths.length) return [];
  const knownTokens = collectKnownTokens(ROOT);
  const found = runRatchetedCheck({
    root: ROOT,
    mode,
    paths,
    lint: (path, text) => lintDesignFile(path, text, knownTokens),
    alwaysClean: ALWAYS_CLEAN_DESIGN_RULES,
  });
  return found.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function formatProblems(found: readonly DesignProblem[], mode: CheckMode): string {
  const lead =
    mode === "all"
      ? `${found.length} design-system lint findings:`
      : `${found.length} new design-system violation(s) vs HEAD:`;
  return [lead, ...found.map((p) => `  ${p.file}:${p.line}  ${p.rule}  ${p.message}`)].join("\n");
}

function main(argv: string[]): number {
  const mode = parseCheckMode(argv);
  const found = check(
    mode,
    argv.filter((a) => !a.startsWith("--")),
  );
  if (!found.length) return 0;
  console.error(formatProblems(found, mode));
  return 1;
}

if (process.argv[1] === import.meta.filename) process.exitCode = main(process.argv.slice(2));
