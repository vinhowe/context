// Pure repo-invariant and test-hygiene rules (adapted from T3 Code's oxlint-plugin-t3code
// plus project-specific Canvas/Agents/macOS guards). Zero external parser dependencies.
import { buildLineStarts, lineAt } from "./design-scan.ts";

export type InvariantRule =
  | "invariant/no-case-collision"
  | "invariant/no-dom-test-env"
  | "invariant/copy-catalog-keys"
  | "invariant/agents-ui-primitives"
  | "invariant/no-canvas2d-in-gpu"
  | "invariant/no-per-frame-json-ffi"
  | "invariant/broken-doc-paths"
  | "invariant/no-wall-clock-in-tests"
  | "invariant/no-real-time-wait-in-tests"
  | "invariant/no-frame-waits-in-browser-tests"
  | "invariant/no-polling-loop-in-tests"
  | "invariant/no-unreasoned-skip-or-timeout"
  | "invariant/no-test-in-loop"
  | "invariant/require-suppression-reason"
  | "invariant/no-low-value-comments";

export interface InvariantProblem {
  readonly file: string;
  readonly line: number;
  readonly rule: InvariantRule;
  readonly subject: string;
  readonly message: string;
}

interface LintCtx {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly out: InvariantProblem[];
}

const CATALOG_ENTRY_RE = /^\[entries\."([^"]+)"\]/gm;
const COPY_REF_RE = /(?:<Copy\b[^>]*\bid|<Text\b[^>]*\bid|\bcopyId)\s*=\s*["']([a-z][a-z0-9_.-]+)["']/g;
const COPY_FN_REF_RE = /\b(?:copy|variant)\(\s*["']([a-z][a-z0-9_.-]+)["']/g;
const DOM_TEST_ENV_RE = /@vitest-environment\s+(?:jsdom|happy-dom)\b|from\s+["'](?:jsdom|happy-dom)["']/g;
const CANVAS_2D_RE = /\.getContext\(\s*["']2d["']\s*\)/g;
const WALL_CLOCK_RE = /\bDate\.now\(\s*\)|\bnew\s+Date\(\s*\)/g;
const REAL_TIME_WAIT_RE = /\b(?:setTimeout|sleep)\s*\(/g;
const RAF_WAIT_RE = /\brequestAnimationFrame\s*\(/g;
const POLLING_LOOP_RE = /\bwhile\s*\([^)]*\)\s*\{[\s\S]{0,600}?\bawait\b/g;
const SKIP_OR_ONLY_RE = /\b(?:describe|it|test)\.(skip|only)\s*\(/g;
const HIGH_TIMEOUT_RE = /\btimeout\s*:\s*([0-9_]{5,})\b/g;
const TEST_IN_LOOP_RE = /\b(?:for|while)\s*\([^)]*\)\s*\{[\s\S]{0,400}?(?<!\.)\b(?:it|test)\s*\(/g;
const JS_SUPPRESSION_RE =
  /\/\/\s*(eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|@ts-(?:expect-error|ignore|nocheck))\b([^\n]*)/g;
const RUST_ALLOW_RE = /#\[allow\(([^)]+)\)\]/g;
const LOW_VALUE_COMMENT_RE =
  /^[ \t]*\/\/[ \t]*(?:return|increment|decrement|set|update|initialize|check if|loop through|iterate over)\s+(?:the\s+)?[a-z0-9_]+\s*\.?\s*$/gim;

const ALLOWED_AGENTS_UI_PRIMITIVES = new Set(["badge", "button", "kbd"]);

function hasIgnoreComment(lines: readonly string[], line: number, rule: InvariantRule): boolean {
  const short = rule.slice("invariant/".length);
  for (const idx of [line - 1, line - 2]) {
    const raw = lines[idx];
    if (!raw) continue;
    const m = /invariant-ignore:\s*([a-z0-9,/\s-]+?)\s+--\s+([a-zA-Z0-9])/i.exec(raw);
    if (!m?.[1]) continue;
    const items = m[1].split(/[,\s]+/).map((s) => s.trim());
    if (items.includes(rule) || items.includes(short)) return true;
  }
  return false;
}

interface Finding {
  readonly line: number;
  readonly rule: InvariantRule;
  readonly subject: string;
  readonly message: string;
}

function push(ctx: LintCtx, hit: Finding): void {
  if (hasIgnoreComment(ctx.lines, hit.line, hit.rule)) return;
  ctx.out.push({ file: ctx.file, ...hit });
}

function maskComments(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
}

/** Parse all `[entries."<id>"]` keys declared in `copy/catalog.toml`. */
export function parseCatalogKeys(tomlSource: string): Set<string> {
  const keys = new Set<string>();
  for (const m of tomlSource.matchAll(CATALOG_ENTRY_RE)) {
    if (m[1]) keys.add(m[1]);
  }
  return keys;
}

const DOC_BACKTICK_PATH_RE =
  /`((?:apps|packages|crates|scripts|docs|copy|hub|ops|src|tests|native)\/[A-Za-z0-9_./-]+)`/g;
const DOC_FENCE_RE = /```[\s\S]*?```/g;

function normalizeDocCandidate(raw: string): string | null {
  const clean = raw.replace(/:\d+(?:-\d+)?$/, "").replace(/\/$/, "");
  if (!clean || /[*{}<>…$?]|(?:\.\.\.)/.test(clean)) return null;
  if (!clean.includes("/") || clean.endsWith("/")) return null;
  return clean;
}

/** Verify backticked repo file paths in active `.md` docs actually exist on disk. */
export function checkDocPaths(
  file: string,
  source: string,
  pathExists: (relPath: string) => boolean,
): InvariantProblem[] {
  const starts = buildLineStarts(source);
  const lines = source.split("\n");
  const out: InvariantProblem[] = [];
  const ctx: LintCtx = { file, source, lines, starts, out };
  const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
  const masked = source.replace(DOC_FENCE_RE, (m) => m.replace(/[^\n]/g, " "));
  for (const m of masked.matchAll(DOC_BACKTICK_PATH_RE)) {
    const candidate = normalizeDocCandidate(m[1] ?? "");
    if (!candidate) continue;
    const relFromDoc = dir ? `${dir}/${candidate}` : candidate;
    if (pathExists(candidate) || pathExists(relFromDoc)) continue;
    push(ctx, {
      line: lineAt(starts, m.index),
      rule: "invariant/broken-doc-paths",
      subject: candidate,
      message: `Broken doc path \`${candidate}\` (not found at repo root or relative to ${file}).`,
    });
  }
  return out;
}

/** Detect macOS case-insensitive filename collisions across tracked repository paths. */
export function checkCaseCollisions(paths: readonly string[]): InvariantProblem[] {
  const seen = new Map<string, string>();
  const out: InvariantProblem[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const first = seen.get(lower);
    if (first && first !== p) {
      out.push({
        file: p,
        line: 1,
        rule: "invariant/no-case-collision",
        subject: lower,
        message: `Case-insensitive path collision with \`${first}\` (breaks macOS checkout on photon).`,
      });
    } else {
      seen.set(lower, p);
    }
  }
  return out;
}

/** Ensure `packages/agents/src/lib/components/ui/` keeps only non-focus-trapping primitives. */
export function checkAgentsUiPrimitives(dirNames: readonly string[]): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  for (const name of dirNames) {
    if (ALLOWED_AGENTS_UI_PRIMITIVES.has(name)) continue;
    out.push({
      file: `packages/agents/src/lib/components/ui/${name}`,
      line: 1,
      rule: "invariant/agents-ui-primitives",
      subject: name,
      message: `Disallowed primitive \`${name}\` in packages/agents UI (focus-trapping controls break vim key ownership; allowed: badge, button, kbd).`,
    });
  }
  return out;
}

/** Verify every static `copy("...")`, `variant("...")`, `<Copy id="...">`, `<Text id="...">` exists in `copy/catalog.toml`. */
export function checkCopyCatalogRefs(
  file: string,
  source: string,
  catalogKeys: ReadonlySet<string>,
): InvariantProblem[] {
  if (file.endsWith(".test.ts")) return [];
  const starts = buildLineStarts(source);
  const lines = source.split("\n");
  const masked = maskComments(source).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  const out: InvariantProblem[] = [];
  const ctx: LintCtx = { file, source, lines, starts, out };
  for (const re of [COPY_REF_RE, COPY_FN_REF_RE]) {
    for (const m of masked.matchAll(re)) {
      const key = m[1];
      if (!key || !key.includes(".") || catalogKeys.has(key)) continue;
      const line = lineAt(starts, m.index);
      push(ctx, {
        line,
        rule: "invariant/copy-catalog-keys",
        subject: key,
        message: `Unknown copy catalog key \`${key}\` (not found under \`[entries."${key}"]\` in copy/catalog.toml).`,
      });
    }
  }
  return out;
}

/** Ban un-gated `*_json` FFI calls inside `MetalCanvasRenderer.swift`'s `draw(in:)` render hot path. */
export function checkMetalPerFrameJson(file: string, source: string): InvariantProblem[] {
  const fnMatch = /\bfunc\s+draw\s*\(\s*in\s+[^)]*\)\s*\{/.exec(source);
  if (!fnMatch) return [];
  let depth = 1;
  let end = fnMatch.index + fnMatch[0].length;
  for (; end < source.length && depth > 0; end++) {
    if (source[end] === "{") depth++;
    else if (source[end] === "}") depth--;
  }
  const bodyStart = fnMatch.index + fnMatch[0].length;
  const body = maskComments(source.slice(bodyStart, end));
  const starts = buildLineStarts(source);
  const lines = source.split("\n");
  const out: InvariantProblem[] = [];
  const ctx: LintCtx = { file, source, lines, starts, out };
  for (const m of body.matchAll(/\b[a-zA-Z0-9_]+_json\s*\(/g)) {
    const fnName = m[0].slice(0, -1);
    push(ctx, {
      line: lineAt(starts, bodyStart + m.index),
      rule: "invariant/no-per-frame-json-ffi",
      subject: fnName,
      message: `Avoid per-frame JSON FFI call \`${fnName}\` inside MetalCanvasRenderer.draw(in:); gate behind overlay flags/epochs.`,
    });
  }
  return out;
}

function isTestFile(file: string): boolean {
  return file.endsWith(".test.ts");
}

function isBrowserScript(file: string): boolean {
  return /^scripts\/(?:e2e|verify)-.*\.ts$/.test(file);
}

function lintTestHygiene(ctx: LintCtx): void {
  const masked = maskComments(ctx.source);
  const testOnly = isTestFile(ctx.file);
  if (!testOnly && !isBrowserScript(ctx.file)) return;

  if (testOnly) {
    for (const m of ctx.source.matchAll(DOM_TEST_ENV_RE)) {
      push(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "invariant/no-dom-test-env",
        subject: m[0],
        message: "Avoid jsdom/happy-dom in unit tests; keep unit tests pure or use real Chromium.",
      });
    }
    for (const m of masked.matchAll(WALL_CLOCK_RE)) {
      push(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "invariant/no-wall-clock-in-tests",
        subject: m[0],
        message: "Avoid wall-clock `Date.now()`/`new Date()` in unit tests; inject a fixed timestamp.",
      });
    }
    for (const m of masked.matchAll(TEST_IN_LOOP_RE)) {
      push(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "invariant/no-test-in-loop",
        subject: "test-in-loop",
        message: "Avoid defining `it()`/`test()` inside a loop; use `it.each` or explicit test cases.",
      });
    }
  }
  for (const m of masked.matchAll(REAL_TIME_WAIT_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-real-time-wait-in-tests",
      subject: "timer-wait",
      message: "Avoid real-time `setTimeout`/`sleep` waits in tests; await a condition or event.",
    });
  }
  for (const m of masked.matchAll(RAF_WAIT_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-frame-waits-in-browser-tests",
      subject: "raf-wait",
      message: "Avoid `requestAnimationFrame` waits in browser tests; assert observable state instead.",
    });
  }
  for (const m of masked.matchAll(POLLING_LOOP_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-polling-loop-in-tests",
      subject: "polling-loop",
      message: "Avoid ad-hoc `while` polling loops in tests; use an event/helper with bounded failure diagnostics.",
    });
  }
  lintSkips(ctx, masked);
  lintHighTimeouts(ctx, masked);
}

function hasReasonNear(lines: readonly string[], line: number): boolean {
  return /--\s*[a-zA-Z0-9]/.test(lines[line - 1] ?? "") || /--\s*[a-zA-Z0-9]/.test(lines[line - 2] ?? "");
}

function lintSkips(ctx: LintCtx, masked: string): void {
  for (const m of masked.matchAll(SKIP_OR_ONLY_RE)) {
    const line = lineAt(ctx.starts, m.index);
    if (hasReasonNear(ctx.lines, line)) continue;
    const verb = m[1] ?? "skip";
    push(ctx, {
      line,
      rule: "invariant/no-unreasoned-skip-or-timeout",
      subject: verb,
      message: `Remove \`.${verb}()\` or add a \`// -- reason\` explanation.`,
    });
  }
}

function lintHighTimeouts(ctx: LintCtx, masked: string): void {
  for (const m of masked.matchAll(HIGH_TIMEOUT_RE)) {
    const ms = Number((m[1] ?? "0").replaceAll("_", ""));
    if (ms <= 10_000) continue;
    const line = lineAt(ctx.starts, m.index);
    if (hasReasonNear(ctx.lines, line)) continue;
    push(ctx, {
      line,
      rule: "invariant/no-unreasoned-skip-or-timeout",
      subject: `timeout:${String(ms)}`,
      message: `Avoid inflated test timeout (${String(ms)}ms) without a \`// -- reason\` justification.`,
    });
  }
}

function hasJsSuppressionReason(directive: string, trailing: string): boolean {
  if (directive.startsWith("@ts-")) return /[a-zA-Z0-9]{3,}/.test(trailing.replace(/^[\s:—-]+/, ""));
  // eslint-disable / oxlint-disable: require `-- <reason>` after optional rule names.
  return /--\s*[a-zA-Z0-9]/.test(trailing);
}

function lintRustAllows(ctx: LintCtx): void {
  for (const m of ctx.source.matchAll(RUST_ALLOW_RE)) {
    const inner = (m[1] ?? "").trim();
    if (/\breason\s*=/.test(inner)) continue;
    const line = lineAt(ctx.starts, m.index);
    if (/\/\/\s*reason:/i.test(ctx.lines[line - 1] ?? "")) continue;
    push(ctx, {
      line,
      rule: "invariant/require-suppression-reason",
      subject: inner,
      message: `Prefer \`#[expect(${inner}, reason = "...")]\` over unreasoned \`#[allow(...)]\`.`,
    });
  }
}

function lintSuppressionsAndComments(ctx: LintCtx): void {
  if (ctx.file.endsWith(".rs")) {
    lintRustAllows(ctx);
    return;
  }
  for (const m of ctx.source.matchAll(JS_SUPPRESSION_RE)) {
    const directive = m[1] ?? "";
    if (hasJsSuppressionReason(directive, m[2] ?? "")) continue;
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/require-suppression-reason",
      subject: directive,
      message: `Add a brief reason to \`${directive}\` (e.g. \`// ${directive} rule -- reason\`).`,
    });
  }
  for (const m of ctx.source.matchAll(LOW_VALUE_COMMENT_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-low-value-comments",
      subject: "narration-comment",
      message: "Drop narration comments that restate the next line; comment only non-obvious why/invariants.",
    });
  }
}

/** Lint a single source file against ratchetable per-file invariant rules. */
export function lintInvariantFile(file: string, source: string): InvariantProblem[] {
  const out: InvariantProblem[] = [];
  const ctx: LintCtx = { file, source, lines: source.split("\n"), starts: buildLineStarts(source), out };
  if (file.startsWith("apps/canvas-web/src/lib/gpu/") && file.endsWith(".ts") && !file.endsWith(".test.ts")) {
    const masked = maskComments(source);
    for (const m of masked.matchAll(CANVAS_2D_RE)) {
      push(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "invariant/no-canvas2d-in-gpu",
        subject: "getContext(2d)",
        message: "Do not add a Canvas 2D fallback inside apps/canvas-web/src/lib/gpu/; WebGPU is the sole renderer.",
      });
    }
  }
  if (file === "apps/canvas-ipad/Sources/MetalCanvasRenderer.swift") {
    out.push(...checkMetalPerFrameJson(file, source));
    return out;
  }
  lintTestHygiene(ctx);
  lintSuppressionsAndComments(ctx);
  return out;
}
