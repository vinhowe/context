// Outtrue-inspired design-system checker for Svelte 5 + Tailwind v4 + @context/ui-theme + copy/catalog.toml.
//
// Usage:
//   node scripts/check-design.ts [files...]  ratchet changed working-tree files vs HEAD
//   node scripts/check-design.ts --staged    ratchet staged files vs HEAD (pre-commit hook)
//   node scripts/check-design.ts --all       report every violation across the repo
import { extname, resolve } from "node:path";
import { collectKnownTokens, type DesignProblem, lintDesignFile } from "./design-rules.ts";
import {
  type CheckMode,
  COMMON_SKIP_RE,
  pathsFor,
  ratchetFindings,
  runFindingCli,
  runRatchetedCheck,
} from "./lib/check-git.ts";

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
  "design/no-raw-values",
  "design/known-tokens",
  "design/no-native-title-tooltip",
  "design/no-unicode-ui-symbols",
  "design/no-unscoped-has",
  "design/layout-only-class",
  "design/no-hardcoded-copy",
  "web/no-legacy-css-prefixes",
  "web/no-non-passive-scroll-touch",
  "web/no-clickable-div",
  "web/no-custom-dialog-div",
  "web/require-reduced-motion",
  "web/no-mega-zindex",
]);

function isUiCodeFile(path: string): boolean {
  if (/(?:\.test\.ts|\.d\.ts|_tests\.rs)$/.test(path)) return false;
  if (path.startsWith("apps/canvas-ipad/Sources/") && path.endsWith(".swift")) return true;
  if (path.endsWith(".rs") && !path.includes("/tests/") && /^(?:crates|apps\/canvas-server\/src)\//.test(path)) {
    return true;
  }
  return /^(?:apps|packages)\//.test(path) && path.endsWith(".ts");
}

function wanted(path: string): boolean {
  if (COMMON_SKIP_RE.test(path)) return false;
  return path === "copy/catalog.toml" || EXTENSIONS.has(extname(path)) || isUiCodeFile(path);
}

/** Keep always-clean violations and any ratcheted violations exceeding HEAD's count for `(file, rule, subject)`. */
export function ratchetDesign(before: readonly DesignProblem[], after: readonly DesignProblem[]): DesignProblem[] {
  return ratchetFindings(before, after, ALWAYS_CLEAN_DESIGN_RULES);
}

function check(mode: CheckMode, args: string[]): DesignProblem[] {
  const paths = pathsFor(ROOT, mode, args, wanted);
  if (!paths.length) return [];
  const knownTokens = collectKnownTokens(ROOT);
  return runRatchetedCheck({
    root: ROOT,
    mode,
    paths,
    lint: (path, text) => lintDesignFile(path, text, knownTokens),
    alwaysClean: ALWAYS_CLEAN_DESIGN_RULES,
  });
}

if (process.argv[1] === import.meta.filename) {
  process.exitCode = runFindingCli(process.argv.slice(2), check, (n, mode) =>
    mode === "all"
      ? `${n} design-system lint findings:`
      : `${n} new design-system violation(s) vs ${typeof mode === "object" ? mode.base : "HEAD"}:`,
  );
}
