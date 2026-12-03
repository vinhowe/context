// Pure repo-invariant and test-hygiene rules (adapted from T3 Code's oxlint-plugin-t3code
// plus project-specific Canvas/Agents/macOS guards). Zero external parser dependencies.
import { buildLineStarts, lineAt } from "./design-scan.ts";
import { lintPlatformInvariants } from "./invariants-platform-rules.ts";
import { lintSvelteEffectSafety } from "./invariants-svelte-rules.ts";

type InvariantRule =
  | "invariant/no-case-collision"
  | "invariant/no-dom-test-env"
  | "invariant/copy-catalog-keys"
  | "invariant/agents-ui-primitives"
  | "invariant/agent-context-budget"
  | "invariant/no-canvas2d-in-gpu"
  | "invariant/no-lucide-icons"
  | "invariant/no-webgl"
  | "invariant/no-raw-resize-observer"
  | "invariant/no-raw-popover-api"
  | "invariant/no-window-viewport-in-embedded-canvas"
  | "invariant/no-raw-focusout-close"
  | "invariant/single-key-scope-classifier"
  | "invariant/no-main-thread-metal-wait"
  | "invariant/no-unbounded-image-decode"
  | "invariant/no-per-frame-json-ffi"
  | "invariant/broken-doc-paths"
  | "invariant/no-wall-clock-in-tests"
  | "invariant/no-real-time-wait-in-tests"
  | "invariant/no-frame-waits-in-browser-tests"
  | "invariant/no-polling-loop-in-tests"
  | "invariant/no-unreasoned-skip-or-timeout"
  | "invariant/no-test-in-loop"
  | "invariant/no-unreasoned-effect"
  | "invariant/no-async-in-raw-effect"
  | "invariant/no-effect-self-mutation"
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

const DOM_TEST_ENV_RE = /@vitest-environment\s+(?:jsdom|happy-dom)\b|from\s+["'](?:jsdom|happy-dom)["']/g;
const CANVAS_2D_RE = /\.getContext\(\s*["']2d["']\s*\)/g;
const LUCIDE_IMPORT_RE = /\bfrom\s+["'](@?lucide(?:-[a-z]+)?(?:\/[^"']*)?)["']/g;
const WEBGL_RE = /\.getContext\(\s*["'`](?:experimental-)?webgl2?["'`]\s*(?:,|\))|\bWebGL2?RenderingContext\b/g;
const RAW_RESIZE_OBSERVER_RE = /\bnew\s+ResizeObserver\s*\(/g;
const WALL_CLOCK_RE = /\bDate\.now\(\s*\)|\bnew\s+Date\(\s*\)/g;
const REAL_TIME_WAIT_RE = /\b(?:setTimeout|sleep)\s*\(/g;
const RAF_WAIT_RE = /\brequestAnimationFrame\s*\(/g;
const LOOP_HEADER_RE = /\b(?:for|while)\s*\(/g;
const WHILE_HEADER_RE = /\bwhile\s*\(/g;
const TEST_CALL_RE = /(?<!\.)\b(?:it|test)\s*\(/;
const SKIP_OR_ONLY_RE = /\b(?:describe|it|test)\.(skip|only)\s*\(/g;
const HIGH_TIMEOUT_RE = /\btimeout\s*:\s*([0-9_]{5,})\b/g;
const JS_SUPPRESSION_RE =
  /\/\/\s*(eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|@ts-(?:expect-error|ignore|nocheck))\b([^\n]*)/g;
const RUST_ALLOW_RE = /#\[allow\(([^)]+)\)\]/g;
const LOW_VALUE_COMMENT_RE =
  /^[ \t]*\/\/[ \t]*(?:return|increment|decrement|set|update|initialize|check if|loop through|iterate over)\s+(?:the\s+)?[a-z0-9_]+\s*\.?\s*$/gim;
const SVELTE_EFFECT_RE = /(?<![.\w$])\$effect(?:\.(?:pre|root))?\s*\(/g;
const UNREASONED_EFFECT_MSG =
  "Stop and reconsider before keeping this `$effect`. Computable from props/state? Use `$derived` (or writable `$derived` for overridable defaults). Responding to a user action? Do it in the event handler. Resetting state on prop change? Use `{#key ...}`. Need explicit dependencies for async/stateful work? Use `watch(source, fn)` from `@context/ui`. Keep raw `$effect` only to sync with something outside Svelte (DOM/`<dialog>`, listener, timer, subscription, external store, connection, cleanup) and state why above: `// invariant-ignore: no-unreasoned-effect -- <what it syncs with and why>`.";

export function hasIgnoreComment(lines: readonly string[], line: number, rule: InvariantRule): boolean {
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

export function maskComments(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
}

export function maskCommentsAndStrings(source: string): string {
  const blank = (m: string) => {
    if ((m.startsWith('"') || m.startsWith("'")) && m.length >= 2) {
      return `${m[0]}${" ".repeat(m.length - 2)}${m[0]}`;
    }
    return m.replace(/[^\n]/g, " ");
  };
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, blank);
}

function findBalancedEnd(src: string, openIdx: number, open: string, close: string): number {
  let depth = 1;
  for (let i = openIdx + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i;
  }
  return -1;
}

function findLoopBodies(masked: string, headerRe: RegExp): { headerIndex: number; body: string }[] {
  const out: { headerIndex: number; body: string }[] = [];
  for (const m of masked.matchAll(headerRe)) {
    const parenOpen = m.index + m[0].length - 1;
    const parenClose = findBalancedEnd(masked, parenOpen, "(", ")");
    if (parenClose < 0) continue;
    let cursor = parenClose + 1;
    while (cursor < masked.length && /\s/.test(masked[cursor] ?? "")) cursor++;
    if (masked[cursor] === "{") {
      const braceClose = findBalancedEnd(masked, cursor, "{", "}");
      if (braceClose > cursor) out.push({ headerIndex: m.index, body: masked.slice(cursor + 1, braceClose) });
    } else {
      const stmtEnd = masked.indexOf("\n", cursor);
      out.push({ headerIndex: m.index, body: masked.slice(cursor, stmtEnd < 0 ? masked.length : stmtEnd) });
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
  // Raw node:http transport helper (not a browser test), analogous to scripts/e2e/*.ts.
  if (file === "scripts/e2e-slice5/blob-http.ts") return false;
  return /^scripts\/(?:e2e|verify)-.*\.ts$/.test(file);
}

function lintUnitTestOnly(ctx: LintCtx, masked: string): void {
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
  for (const loop of findLoopBodies(masked, LOOP_HEADER_RE)) {
    if (!TEST_CALL_RE.test(loop.body)) continue;
    push(ctx, {
      line: lineAt(ctx.starts, loop.headerIndex),
      rule: "invariant/no-test-in-loop",
      subject: "test-in-loop",
      message: "Avoid defining `it()`/`test()` inside a loop; use `it.each` or explicit test cases.",
    });
  }
}

function lintTestHygiene(ctx: LintCtx): void {
  const masked = maskCommentsAndStrings(ctx.source);
  const testOnly = isTestFile(ctx.file);
  if (!testOnly && !isBrowserScript(ctx.file)) return;
  if (testOnly) lintUnitTestOnly(ctx, masked);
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
  for (const loop of findLoopBodies(masked, WHILE_HEADER_RE)) {
    if (!/\bawait\b/.test(loop.body)) continue;
    push(ctx, {
      line: lineAt(ctx.starts, loop.headerIndex),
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
  // Require `-- <reason>` after optional rule names on eslint-disable / oxlint-disable directives.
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

function lintSvelteEffects(ctx: LintCtx): void {
  if (isTestFile(ctx.file) || (!ctx.file.endsWith(".svelte") && !ctx.file.endsWith(".svelte.ts"))) return;
  const masked = maskCommentsAndStrings(ctx.source);
  for (const m of masked.matchAll(SVELTE_EFFECT_RE)) {
    const subject = m[0].replace(/\s*\($/, "");
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-unreasoned-effect",
      subject,
      message: UNREASONED_EFFECT_MSG,
    });
  }
}

function lintRawResizeObserver(ctx: LintCtx): void {
  if (
    !ctx.file.startsWith("apps/sidebar/src/renderer/") ||
    ctx.file === "apps/sidebar/src/renderer/src/lib/resize.ts" ||
    (!ctx.file.endsWith(".ts") && !ctx.file.endsWith(".svelte"))
  ) {
    return;
  }
  for (const m of maskComments(ctx.source).matchAll(RAW_RESIZE_OBSERVER_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-raw-resize-observer",
      subject: "new ResizeObserver",
      message: "Use the shared observeResize() singleton from $lib/resize instead of new ResizeObserver().",
    });
  }
}

function lintNoLucideIcons(ctx: LintCtx): void {
  if (ctx.file === "scripts/check-design.test.ts" || (!ctx.file.endsWith(".ts") && !ctx.file.endsWith(".svelte"))) {
    return;
  }
  for (const m of maskComments(ctx.source).matchAll(LUCIDE_IMPORT_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-lucide-icons",
      subject: m[1] ?? "lucide",
      message:
        'Do not import Lucide icons. Use `<Icon name="..." />` from `@context/ui`; add missing icons via `node scripts/add-icon.ts <name> <phosphor-slug>` (see `packages/ui/CLAUDE.md`).',
    });
  }
}

function lintNoWebgl(ctx: LintCtx): void {
  if (!/\.(?:[cm]?ts|svelte)$/.test(ctx.file)) return;
  for (const m of maskComments(ctx.source).matchAll(WEBGL_RE)) {
    push(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-webgl",
      subject: m[0].trim(),
      message: "Do not use WebGL or WebGL2; WebGPU (Web) and Metal (iPad) are the only GPU renderers.",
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
  }
  out.push(...lintPlatformInvariants(file, source));
  if (file.endsWith(".swift")) return out;
  lintNoLucideIcons(ctx);
  lintNoWebgl(ctx);
  lintRawResizeObserver(ctx);
  lintSvelteEffects(ctx);
  out.push(...lintSvelteEffectSafety(file, source));
  lintTestHygiene(ctx);
  lintSuppressionsAndComments(ctx);
  return out;
}
