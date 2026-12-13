// Pure per-file repo-invariant, platform (Canvas Web / iPad Metal), Svelte $effect safety,
// and test-hygiene rules. Zero external parser dependencies.
import {
  createScanContext,
  findBalanced,
  lineAt,
  type LintFinding,
  maskComments,
  pushFinding,
  type RegexRule,
  runRegexRules,
  type ScanContext,
} from "./lib/scan.ts";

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
  | "invariant/no-raw-window-sidebar"
  | "invariant/no-raw-popover-api"
  | "invariant/no-window-viewport-in-embedded-canvas"
  | "invariant/no-raw-focusout-close"
  | "invariant/no-raw-dom-focus-loss"
  | "invariant/single-key-scope-classifier"
  | "invariant/no-main-thread-metal-wait"
  | "invariant/no-unbounded-image-decode"
  | "invariant/no-per-frame-json-ffi"
  | "invariant/broken-doc-paths"
  | "invariant/t3-version-sync"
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

export type InvariantProblem = LintFinding<InvariantRule>;
type Ctx = ScanContext<InvariantRule>;

const SANCTIONED_POPOVER_ATTR_FILES = new Set([
  "apps/canvas-web/src/lib/components/TopLayerPopover.svelte",
  "packages/ui/src/Tooltip.svelte",
]);
const CANONICAL_KEY_SCOPE_FILE = "packages/ui/src/key-scope.ts";
const WATCH_PRIMITIVE_FILE = "packages/ui/src/watch.svelte.ts";
const KEY_SCOPE_SCAN_RE = /^(?:packages\/agents|apps\/sidebar|apps\/canvas-web)\/src\/.*\.(?:ts|svelte)$/;
const FLOATING_BAR_CHILD_RE =
  /^apps\/canvas-web\/src\/lib\/components\/(?:Selection[^/]*|ToolConfigBar|CanvasToolbar)\.svelte$/;
const CANVAS_MEDIA_SWIFT_RE = /^apps\/canvas-ipad\/Sources\/(?:BlobCache|MediaImport|PdfRasterizer|Metal[^/]*)\.swift$/;
const UNREASONED_EFFECT_MSG =
  "Stop and reconsider before keeping this `$effect`. Computable from props/state? Use `$derived` (or writable `$derived` for overridable defaults). Responding to a user action? Do it in the event handler. Resetting state on prop change? Use `{#key ...}`. Need explicit dependencies for async/stateful work? Use `watch(source, fn)` from `@context/ui`. Keep raw `$effect` only to sync with something outside Svelte (DOM/`<dialog>`, listener, timer, subscription, external store, connection, cleanup) and state why above: `// invariant-ignore: no-unreasoned-effect -- <what it syncs with and why>`.";

const isTestFile = (f: string): boolean => f.endsWith(".test.ts");
const isBrowserScript = (f: string): boolean => /^scripts\/(?:e2e|verify)-.*\.ts$/.test(f);
const isTestOrBrowser = (f: string): boolean => isTestFile(f) || isBrowserScript(f);
const isSwiftCanvas = (f: string): boolean => f.startsWith("apps/canvas-ipad/Sources/") && f.endsWith(".swift");
const isCanvasComponent = (f: string): boolean =>
  f.startsWith("apps/canvas-web/src/lib/components/") && f.endsWith(".svelte");
const isAppOrPkgSource = (f: string): boolean =>
  (f.startsWith("apps/") || f.startsWith("packages/")) &&
  !isTestFile(f) &&
  (f.endsWith(".ts") || f.endsWith(".svelte"));
const isSvelteCode = (f: string): boolean => !isTestFile(f) && (f.endsWith(".svelte") || f.endsWith(".svelte.ts"));
const hasReasonNear = (lines: readonly string[], line: number): boolean =>
  /--\s*[a-zA-Z0-9]/.test(lines[line - 1] ?? "") || /--\s*[a-zA-Z0-9]/.test(lines[line - 2] ?? "");
const hasJsSuppressionReason = (directive: string, trailing: string): boolean =>
  directive.startsWith("@ts-")
    ? /[a-zA-Z0-9]{3,}/.test(trailing.replace(/^[\s:—-]+/, ""))
    : /--\s*[a-zA-Z0-9]/.test(trailing);

const PER_FILE_RULES: readonly RegexRule<InvariantRule>[] = [
  {
    rule: "invariant/no-canvas2d-in-gpu",
    match: (f) => f.startsWith("apps/canvas-web/src/lib/gpu/") && f.endsWith(".ts") && !isTestFile(f),
    re: /\.getContext\(\s*["']2d["']\s*\)/g,
    subject: "getContext(2d)",
    message: "Do not add a Canvas 2D fallback inside apps/canvas-web/src/lib/gpu/; WebGPU is the sole renderer.",
  },
  {
    rule: "invariant/no-main-thread-metal-wait",
    match: (f) => isSwiftCanvas(f) && f !== "apps/canvas-ipad/Sources/MetalTextureUploader.swift",
    re: /\.waitUntilCompleted\s*\(/g,
    subject: "waitUntilCompleted",
    message:
      "Do not call `waitUntilCompleted()` outside off-main-thread `MetalTextureUploader.swift`; blocking `@MainActor` freezes iPad rendering.",
  },
  {
    rule: "invariant/no-unbounded-image-decode",
    match: (f) => isSwiftCanvas(f) && f !== "apps/canvas-ipad/Sources/BlobImageDecode.swift",
    re: /\bCGImageSourceCreateImageAtIndex\s*\(/g,
    subject: "CGImageSourceCreateImageAtIndex",
    message:
      "Route image decoding through `BlobCache.decodeOrientedCGImage(from:)` in `BlobImageDecode.swift` so large HDR photos downsample in one ImageIO pass.",
  },
  {
    rule: "invariant/no-unbounded-image-decode",
    match: (f) => CANVAS_MEDIA_SWIFT_RE.test(f) && f !== "apps/canvas-ipad/Sources/BlobImageDecode.swift",
    re: /\bUIImage\s*\(\s*data\s*:/g,
    subject: "UIImage(data:)",
    message:
      "Use `BlobCache.decodeOrientedCGImage(from:)` instead of unbounded `UIImage(data:)` in canvas media/Metal code.",
  },
  {
    rule: "invariant/no-raw-popover-api",
    target: "allComments",
    match: (f) => isAppOrPkgSource(f) && f !== "packages/ui/src/top-layer-popover.ts",
    re: /\.(showPopover|hidePopover)\s*\(/g,
    subject: (m) => `${m[1] ?? "showPopover"}()`,
    message:
      "Use the shared `topLayerPopover` action or `<TopLayerPopover>` instead of raw `.showPopover()`/`.hidePopover()`.",
  },
  {
    rule: "invariant/no-raw-popover-api",
    target: "allComments",
    match: (f) => isAppOrPkgSource(f) && f.endsWith(".svelte") && !SANCTIONED_POPOVER_ATTR_FILES.has(f),
    re: /\bpopover\s*=\s*["']manual["']/g,
    subject: 'popover="manual"',
    message: 'Use `<TopLayerPopover>` instead of duplicating raw `popover="manual"` + outside-click/Escape wiring.',
  },
  {
    rule: "invariant/no-window-viewport-in-embedded-canvas",
    target: "allComments",
    match: isCanvasComponent,
    re: /\bwindow\.inner(?:Width|Height)\b/g,
    subject: (m) => m[0],
    message:
      "Use `getCanvasContainerBounds(el)` from `#lib/canvas-viewport-bounds` instead of `window.innerWidth`/`innerHeight` so embedded Electron Context canvas clamping stays inside the pane.",
  },
  {
    rule: "invariant/no-raw-popover-api",
    target: "allComments",
    match: (f) => FLOATING_BAR_CHILD_RE.test(f),
    re: /\bclass\s*=\s*["'][^"']*\bfixed\b[^"']*["']/g,
    subject: "fixed-in-floating-bar",
    message:
      "Avoid `fixed` positioning inside FloatingBar children (`backdrop-blur` + `overflow-x-auto` creates a clipped containing block); use `<TopLayerPopover>`.",
  },
  {
    rule: "invariant/single-key-scope-classifier",
    target: "allComments",
    match: (f) => f !== CANONICAL_KEY_SCOPE_FILE && !isTestFile(f) && KEY_SCOPE_SCAN_RE.test(f),
    re: /\bdata-(?:embedded-surface|shell-overlay)\b/g,
    subject: (m) => m[0],
    message:
      'Use the unified `data-key-scope="shell" | "exclusive" | "overlay"` contract and `packages/agents/src/keys/keyScope.ts` instead of legacy key-scope attributes.',
  },
  {
    rule: "invariant/single-key-scope-classifier",
    target: "allComments",
    match: (f) => f !== CANONICAL_KEY_SCOPE_FILE && !isTestFile(f) && KEY_SCOPE_SCAN_RE.test(f),
    re: /["'`][^"'`]*(?:\.cm-editor[^"'`]*(?:input|textarea|contenteditable)|(?:input|textarea|contenteditable)[^"'`]*\.cm-editor)[^"'`]*["'`]/g,
    subject: "ad-hoc-editing-selector",
    message:
      "Use `isEditingTarget` / `classifyKeyTarget` from `@context/ui/keys` (`packages/ui/src/key-scope.ts`) instead of duplicating `.cm-editor`/input target-classification selectors.",
  },
  {
    rule: "invariant/no-lucide-icons",
    match: (f) => f !== "scripts/check-design.test.ts" && (f.endsWith(".ts") || f.endsWith(".svelte")),
    re: /\bfrom\s+["'](@?lucide(?:-[a-z]+)?(?:\/[^"']*)?)["']/g,
    subject: (m) => m[1] ?? "lucide",
    message:
      'Do not import Lucide icons. Use `<Icon name="..." />` from `@context/ui`; add missing icons via `node scripts/add-icon.ts <name> <phosphor-slug>` (see `packages/ui/CLAUDE.md`).',
  },
  {
    rule: "invariant/no-webgl",
    match: (f) => /\.(?:[cm]?ts|svelte)$/.test(f),
    re: /\.getContext\(\s*["'`](?:experimental-)?webgl2?["'`]\s*(?:,|\))|\bWebGL2?RenderingContext\b/g,
    subject: (m) => m[0].trim(),
    message: "Do not use WebGL or WebGL2; WebGPU (Web) and Metal (iPad) are the only GPU renderers.",
  },
  {
    rule: "invariant/no-raw-resize-observer",
    match: (f) =>
      f.startsWith("apps/sidebar/src/renderer/") &&
      f !== "apps/sidebar/src/renderer/src/lib/resize.ts" &&
      (f.endsWith(".ts") || f.endsWith(".svelte")),
    re: /\bnew\s+ResizeObserver\s*\(/g,
    subject: "new ResizeObserver",
    message: "Use the shared observeResize() singleton from $lib/resize instead of new ResizeObserver().",
  },
  {
    rule: "invariant/no-raw-window-sidebar",
    target: "allComments",
    match: (f) =>
      f.startsWith("apps/sidebar/src/renderer/src/") &&
      f !== "apps/sidebar/src/renderer/src/lib/ipc.ts" &&
      !isTestFile(f) &&
      (f.endsWith(".ts") || f.endsWith(".svelte")),
    re: /\bwindow\.sidebar\b/g,
    subject: "window.sidebar",
    message:
      "Import `sidebar` from `$lib/ipc` instead of calling raw `window.sidebar` directly so Svelte `$state` proxies are unwrapped before Electron's structured-clone IPC boundary.",
  },
  {
    rule: "invariant/no-unreasoned-effect",
    target: "strings",
    match: isSvelteCode,
    re: /(?<![.\w$])\$effect(?:\.(?:pre|root))?\s*\(/g,
    subject: (m) => m[0].replace(/\s*\($/, ""),
    message: UNREASONED_EFFECT_MSG,
  },
  {
    rule: "invariant/no-dom-test-env",
    target: "source",
    match: isTestFile,
    re: /@vitest-environment\s+(?:jsdom|happy-dom)\b|from\s+["'](?:jsdom|happy-dom)["']/g,
    subject: (m) => m[0],
    message: "Avoid jsdom/happy-dom in unit tests; keep unit tests pure or use real Chromium.",
  },
  {
    rule: "invariant/no-wall-clock-in-tests",
    target: "strings",
    match: isTestFile,
    re: /\bDate\.now\(\s*\)|\bnew\s+Date\(\s*\)/g,
    subject: (m) => m[0],
    message: "Avoid wall-clock `Date.now()`/`new Date()` in unit tests; inject a fixed timestamp.",
  },
  {
    rule: "invariant/no-real-time-wait-in-tests",
    target: "strings",
    match: isTestOrBrowser,
    re: /\b(?:setTimeout|sleep)\s*\(/g,
    subject: "timer-wait",
    message: "Avoid real-time `setTimeout`/`sleep` waits in tests; await a condition or event.",
  },
  {
    rule: "invariant/no-frame-waits-in-browser-tests",
    target: "strings",
    match: isTestOrBrowser,
    re: /\brequestAnimationFrame\s*\(/g,
    subject: "raf-wait",
    message: "Avoid `requestAnimationFrame` waits in browser tests; assert observable state instead.",
  },
  {
    rule: "invariant/no-unreasoned-skip-or-timeout",
    target: "strings",
    match: isTestOrBrowser,
    re: /\b(?:describe|it|test)\.(skip|only)\s*\(/g,
    filter: (_m, _t, c, line) => !hasReasonNear(c.lines, line),
    subject: (m) => m[1] ?? "skip",
    message: (m) => `Remove \`.${m[1] ?? "skip"}()\` or add a \`// -- reason\` explanation.`,
  },
  {
    rule: "invariant/no-unreasoned-skip-or-timeout",
    target: "strings",
    match: isTestOrBrowser,
    re: /\btimeout\s*:\s*([0-9_]{5,})\b/g,
    filter: (m, _t, c, line) => Number((m[1] ?? "0").replaceAll("_", "")) > 10_000 && !hasReasonNear(c.lines, line),
    subject: (m) => `timeout:${String(Number((m[1] ?? "0").replaceAll("_", "")))}`,
    message: (m) =>
      `Avoid inflated test timeout (${String(Number((m[1] ?? "0").replaceAll("_", "")))}ms) without a \`// -- reason\` justification.`,
  },
  {
    rule: "invariant/require-suppression-reason",
    target: "source",
    match: (f) => f.endsWith(".rs"),
    re: /#\[allow\(([^)]+)\)\]/g,
    filter: (m, _t, c, line) => !/\breason\s*=/.test(m[1] ?? "") && !/\/\/\s*reason:/i.test(c.lines[line - 1] ?? ""),
    subject: (m) => (m[1] ?? "").trim(),
    message: (m) => `Prefer \`#[expect(${(m[1] ?? "").trim()}, reason = "...")]\` over unreasoned \`#[allow(...)]\`.`,
  },
  {
    rule: "invariant/require-suppression-reason",
    target: "source",
    match: (f) => !f.endsWith(".swift") && !f.endsWith(".rs"),
    re: /\/\/\s*(eslint-disable(?:-next-line|-line)?|oxlint-disable(?:-next-line|-line)?|@ts-(?:expect-error|ignore|nocheck))\b([^\n]*)/g,
    filter: (m) => !hasJsSuppressionReason(m[1] ?? "", m[2] ?? ""),
    subject: (m) => m[1] ?? "",
    message: (m) => `Add a brief reason to \`${m[1] ?? ""}\` (e.g. \`// ${m[1] ?? ""} rule -- reason\`).`,
  },
  {
    rule: "invariant/no-low-value-comments",
    target: "source",
    match: (f) => !f.endsWith(".swift") && !f.endsWith(".rs"),
    re: /^[ \t]*\/\/[ \t]*(?:return|increment|decrement|set|update|initialize|check if|loop through|iterate over)\s+(?:the\s+)?[a-z0-9_]+\s*\.?\s*$/gim,
    subject: "narration-comment",
    message: "Drop narration comments that restate the next line; comment only non-obvious why/invariants.",
  },
];

function extractSwiftDrawBody(source: string): { bodyStart: number; body: string } | null {
  const fnMatch = /\bfunc\s+draw\s*\(\s*in\s+[^)]*\)\s*\{/.exec(source);
  if (!fnMatch) return null;
  const openBrace = fnMatch.index + fnMatch[0].length - 1;
  const closeBrace = findBalanced(source, openBrace, "{", "}");
  const bodyStart = openBrace + 1;
  return { bodyStart, body: maskComments(source.slice(bodyStart, closeBrace < 0 ? source.length : closeBrace)) };
}

/** Ban un-gated `*_json` FFI calls inside `MetalCanvasRenderer.swift`'s `draw(in:)` render hot path. */
export function checkMetalPerFrameJson(file: string, source: string): InvariantProblem[] {
  const fn = extractSwiftDrawBody(source);
  if (!fn) return [];
  const ctx = createScanContext<InvariantRule>(file, source, "invariant");
  for (const m of fn.body.matchAll(/\b[a-zA-Z0-9_]+_json\s*\(/g)) {
    const fnName = m[0].slice(0, -1);
    pushFinding(ctx, {
      line: lineAt(ctx.starts, fn.bodyStart + m.index),
      rule: "invariant/no-per-frame-json-ffi",
      subject: fnName,
      message: `Avoid per-frame JSON FFI call \`${fnName}\` inside MetalCanvasRenderer.draw(in:); gate behind overlay flags/epochs.`,
    });
  }
  return ctx.out;
}

function checkMetalDrawSemaphoreOrder(ctx: Ctx): void {
  const fn = extractSwiftDrawBody(ctx.source);
  if (!fn) return;
  const waitMatch = /\bframeSemaphore\.wait\s*\(([^)]*)\)/.exec(fn.body);
  if (!waitMatch) return;
  const waitLine = lineAt(ctx.starts, fn.bodyStart + waitMatch.index);
  if (!/\btimeout\s*:/.test((waitMatch[1] ?? "").trim())) {
    pushFinding(ctx, {
      line: waitLine,
      rule: "invariant/no-main-thread-metal-wait",
      subject: "frameSemaphore.wait()",
      message: "Use bounded `frameSemaphore.wait(timeout:)` in draw(in:) so GPU stalls never deadlock @MainActor.",
    });
  }
  const drawableMatch = /\b(?:currentDrawable|currentRenderPassDescriptor)\b/.exec(fn.body);
  if (drawableMatch && drawableMatch.index < waitMatch.index) {
    pushFinding(ctx, {
      line: waitLine,
      rule: "invariant/no-main-thread-metal-wait",
      subject: "frameSemaphore-after-drawable",
      message:
        "Acquire `frameSemaphore.wait(timeout:)` BEFORE requesting `currentDrawable` / `currentRenderPassDescriptor` to prevent CoreAnimation drawable starvation.",
    });
  }
}

function lintRawFocusoutClose(ctx: Ctx): void {
  if (!isCanvasComponent(ctx.file)) return;
  const masked = ctx.view("allComments");
  const focusoutMatch = /\bonfocusout\s*=/.exec(masked);
  if (!focusoutMatch || !/\brelatedTarget\b/.test(masked) || /\bisFocusWithinEditorScope\s*\(/.test(masked)) return;
  pushFinding(ctx, {
    line: lineAt(ctx.starts, focusoutMatch.index),
    rule: "invariant/no-raw-focusout-close",
    subject: "onfocusout-relatedTarget",
    message:
      "Use `isFocusWithinEditorScope(hostEl, e.relatedTarget)` from `#lib/canvas-viewport-bounds` in Canvas `onfocusout` handlers so companion inspector popovers do not dismiss active editing.",
  });
}

const WINDOW_RECEIVER_RE = /^(?:window|win|globalThis)\??$/;
const DEFERRED_FOCUS_LOSS_RE = /\b(?:afterFocusLoss|queueMicrotask)\s*\(/;

function splitTopLevelArgs(args: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < args.length; i++) {
    const ch = args[i];
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(args.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = args.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function handlerDefersFocusLoss(masked: string, handlerExpr: string): boolean {
  if (DEFERRED_FOCUS_LOSS_RE.test(handlerExpr)) return true;
  if (!/^[A-Za-z_$][\w$]*$/.test(handlerExpr)) return false;
  const declRe = new RegExp(`\\b(?:const|let|var|function)\\s+${handlerExpr}\\b`);
  const decl = declRe.exec(masked);
  if (!decl) return false;
  const afterDecl = masked.slice(decl.index);
  const brace = afterDecl.indexOf("{");
  const semi = afterDecl.indexOf(";");
  if (brace >= 0 && (semi < 0 || brace < semi)) {
    const close = findBalanced(afterDecl, brace, "{", "}");
    const body = afterDecl.slice(0, close < 0 ? afterDecl.length : close + 1);
    return DEFERRED_FOCUS_LOSS_RE.test(body);
  }
  const stmt = semi < 0 ? afterDecl : afterDecl.slice(0, semi + 1);
  return DEFERRED_FOCUS_LOSS_RE.test(stmt);
}

function lintRawDomFocusLoss(ctx: Ctx): void {
  if (!isAppOrPkgSource(ctx.file) || ctx.file === "packages/ui/src/focus.ts") return;
  const masked = ctx.view("allComments");
  const re = /([A-Za-z0-9_$?.]+)\s*\.addEventListener\s*\(\s*["'](blur|focusout)["']\s*,/g;
  for (const m of masked.matchAll(re)) {
    const receiver = m[1] ?? "";
    const eventName = m[2] ?? "focusout";
    if (WINDOW_RECEIVER_RE.test(receiver)) continue;
    const openParen = masked.indexOf("(", m.index + receiver.length);
    const closeParen = openParen >= 0 ? findBalanced(masked, openParen, "(", ")") : -1;
    const args = openParen >= 0 && closeParen > openParen ? masked.slice(openParen + 1, closeParen) : "";
    const handlerExpr = splitTopLevelArgs(args)[1] ?? "";
    if (handlerExpr && handlerDefersFocusLoss(masked, handlerExpr)) continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-raw-dom-focus-loss",
      subject: `addEventListener(${eventName})`,
      message:
        "Defer reactive updates inside manual DOM `blur`/`focusout` listeners using `afterFocusLoss(...)` from `@context/ui` (or `queueMicrotask`). Svelte 5 only wraps template `onblur`/`onfocusout` with `without_reactive_context`, so synchronous DOM-teardown `blur`/`focusout` in manual listeners throws `state_unsafe_mutation`. For non-Svelte DOM listeners, add `// invariant-ignore: no-raw-dom-focus-loss -- <reason>`.",
    });
  }
}

function findLoopBodies(masked: string, headerRe: RegExp): { headerIndex: number; body: string }[] {
  const out: { headerIndex: number; body: string }[] = [];
  for (const m of masked.matchAll(headerRe)) {
    const parenClose = findBalanced(masked, m.index + m[0].length - 1, "(", ")");
    if (parenClose < 0) continue;
    let cursor = parenClose + 1;
    while (cursor < masked.length && /\s/.test(masked[cursor] ?? "")) cursor++;
    if (masked[cursor] === "{") {
      const braceClose = findBalanced(masked, cursor, "{", "}");
      if (braceClose > cursor) out.push({ headerIndex: m.index, body: masked.slice(cursor + 1, braceClose) });
    } else {
      const stmtEnd = masked.indexOf("\n", cursor);
      out.push({ headerIndex: m.index, body: masked.slice(cursor, stmtEnd < 0 ? masked.length : stmtEnd) });
    }
  }
  return out;
}

function lintLoopInvariants(ctx: Ctx): void {
  const masked = ctx.view("strings");
  if (isTestFile(ctx.file)) {
    for (const loop of findLoopBodies(masked, /\b(?:for|while)\s*\(/g)) {
      if (!/(?<!\.)\b(?:it|test)\s*\(/.test(loop.body)) continue;
      pushFinding(ctx, {
        line: lineAt(ctx.starts, loop.headerIndex),
        rule: "invariant/no-test-in-loop",
        subject: "test-in-loop",
        message: "Avoid defining `it()`/`test()` inside a loop; use `it.each` or explicit test cases.",
      });
    }
  }
  for (const loop of findLoopBodies(masked, /\bwhile\s*\(/g)) {
    if (!/\bawait\b/.test(loop.body)) continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, loop.headerIndex),
      rule: "invariant/no-polling-loop-in-tests",
      subject: "polling-loop",
      message: "Avoid ad-hoc `while` polling loops in tests; use an event/helper with bounded failure diagnostics.",
    });
  }
}

function stripUntrackCalls(body: string): string {
  let out = "";
  let cursor = 0;
  for (const m of body.matchAll(/(?<![.\w$])untrack\s*\(/g)) {
    if (m.index < cursor) continue;
    out += body.slice(cursor, m.index);
    const close = findBalanced(body, m.index + m[0].length - 1, "(", ")");
    const end = close < 0 ? body.length : close + 1;
    out += " ".repeat(end - m.index);
    cursor = end;
  }
  return out + body.slice(cursor);
}

function hasStateReadAndWrite(body: string, bodyWithoutUntrack: string, varName: string): boolean {
  const writeRe = new RegExp(`(?<![.\\w$])${varName}\\s*(?:[+\\-*/%&|^]?=(?!=)|\\+\\+|--)`);
  if (!writeRe.test(body)) return false;
  const withoutDirectWrites = bodyWithoutUntrack.replace(new RegExp(`(?<![.\\w$])${varName}\\s*=(?!=)`, "g"), "__W__=");
  return new RegExp(`(?<![.\\w$])${varName}(?![\\w$])`).test(withoutDirectWrites);
}

function lintSvelteEffectSafety(ctx: Ctx): void {
  if (!isSvelteCode(ctx.file) || ctx.file === WATCH_PRIMITIVE_FILE) return;
  const masked = ctx.view("strings");
  const stateVars = [
    ...new Set(
      [...masked.matchAll(/\blet\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\$state(?:\.raw)?\s*(?:<[^>]*>)?\s*\(/g)]
        .map((m) => m[1])
        .filter((v): v is string => Boolean(v)),
    ),
  ];
  for (const m of masked.matchAll(/(?<![.\w$])\$effect(?:\.pre)?\s*\(/g)) {
    const line = lineAt(ctx.starts, m.index);
    const close = findBalanced(masked, m.index + m[0].length - 1, "(", ")");
    const body = masked.slice(m.index, close < 0 ? masked.length : close + 1);
    const withoutTick = body.replace(/\btick\s*\(\s*\)\s*\.then\s*\(/g, "tick_flush(");
    if (/\.(?:then|catch|finally)\s*\(|\basync\b|\bawait\b|\bfetch\s*\(/.test(withoutTick)) {
      pushFinding(ctx, {
        line,
        rule: "invariant/no-async-in-raw-effect",
        subject: m[0].replace(/\s*\($/, ""),
        message:
          "Do not run async work inside a raw `$effect`; implicit reactive reads can run cleanup mid-flight and strand loading state. Use `watch(source, fn)` from `@context/ui`, `{#await}`, or an event handler.",
      });
    }
    if (stateVars.length === 0) continue;
    const withoutUntrack = stripUntrackCalls(body);
    for (const varName of stateVars) {
      if (!hasStateReadAndWrite(body, withoutUntrack, varName)) continue;
      pushFinding(ctx, {
        line,
        rule: "invariant/no-effect-self-mutation",
        subject: varName,
        message: `Raw \`$effect\` both reads and writes \`$state\` variable \`${varName}\`, which can self-retrigger or cancel cleanup mid-flight. Use \`watch(source, fn)\` from \`@context/ui\`, wrap non-dependency reads in \`untrack()\`, or derive with \`$derived\`.`,
      });
    }
  }
}

/** Lint a single source file against ratchetable per-file invariant rules. */
export function lintInvariantFile(file: string, source: string): InvariantProblem[] {
  const ctx = createScanContext<InvariantRule>(file, source, "invariant");
  if (file === "apps/canvas-ipad/Sources/MetalCanvasRenderer.swift") {
    ctx.out.push(...checkMetalPerFrameJson(file, source));
    checkMetalDrawSemaphoreOrder(ctx);
  }
  runRegexRules(ctx, PER_FILE_RULES);
  if (file.endsWith(".swift")) return ctx.out;
  lintRawFocusoutClose(ctx);
  lintRawDomFocusLoss(ctx);
  lintSvelteEffectSafety(ctx);
  if (isTestOrBrowser(file)) lintLoopInvariants(ctx);
  return ctx.out;
}
