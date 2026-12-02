// Platform-specific mechanical invariants for Canvas Web (top-layer popovers, embedded viewport bounds)
// and Canvas iPad (Metal frame semaphore/waitUntilCompleted safety, bounded ImageIO decoding).
import { buildLineStarts, lineAt } from "./design-scan.ts";
import { hasIgnoreComment, type InvariantProblem, maskComments } from "./invariants-rules.ts";

const RAW_POPOVER_METHOD_RE = /\.(showPopover|hidePopover)\s*\(/g;
const RAW_POPOVER_ATTR_RE = /\bpopover\s*=\s*["']manual["']/g;
const WINDOW_VIEWPORT_RE = /\bwindow\.inner(?:Width|Height)\b/g;
const FIXED_CLASS_RE = /\bclass\s*=\s*["'][^"']*\bfixed\b[^"']*["']/g;
const METAL_WAIT_COMPLETED_RE = /\.waitUntilCompleted\s*\(/g;
const FULL_RES_IMAGE_DECODE_RE = /\bCGImageSourceCreateImageAtIndex\s*\(/g;
const RAW_UIIMAGE_DATA_RE = /\bUIImage\s*\(\s*data\s*:/g;
const FOCUSOUT_ATTR_RE = /\bonfocusout\s*=/;
const LEGACY_KEY_SCOPE_ATTR_RE = /\bdata-(?:embedded-surface|shell-overlay)\b/g;
const AD_HOC_EDITING_SELECTOR_RE =
  /["'`][^"'`]*(?:\.cm-editor[^"'`]*(?:input|textarea|contenteditable)|(?:input|textarea|contenteditable)[^"'`]*\.cm-editor)[^"'`]*["'`]/g;

const CANONICAL_KEY_SCOPE_FILE = "packages/agents/src/keys/keyScope.ts";
const KEY_SCOPE_SCAN_RE = /^(?:packages\/agents|apps\/sidebar|apps\/canvas-web)\/src\/.*\.(?:ts|svelte)$/;

const SANCTIONED_POPOVER_ATTR_FILES = new Set([
  "apps/canvas-web/src/lib/components/TopLayerPopover.svelte",
  "apps/canvas-web/src/lib/components/CanvasTooltip.svelte",
]);

const FLOATING_BAR_CHILD_RE =
  /^apps\/canvas-web\/src\/lib\/components\/(?:Selection[^/]*|ToolConfigBar|CanvasToolbar)\.svelte$/;

const CANVAS_MEDIA_SWIFT_RE = /^apps\/canvas-ipad\/Sources\/(?:BlobCache|MediaImport|PdfRasterizer|Metal[^/]*)\.swift$/;

interface ScanCtx {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly out: InvariantProblem[];
}

function pushIfNotIgnored(ctx: ScanCtx, problem: InvariantProblem): void {
  if (hasIgnoreComment(ctx.lines, problem.line, problem.rule)) return;
  ctx.out.push(problem);
}

function extractSwiftMethodBody(source: string, headerRe: RegExp): { bodyStart: number; body: string } | null {
  const fnMatch = headerRe.exec(source);
  if (!fnMatch) return null;
  let depth = 1;
  let end = fnMatch.index + fnMatch[0].length;
  for (; end < source.length && depth > 0; end++) {
    if (source[end] === "{") depth++;
    else if (source[end] === "}") depth--;
  }
  const bodyStart = fnMatch.index + fnMatch[0].length;
  return { bodyStart, body: maskComments(source.slice(bodyStart, end)) };
}

/** Check `MetalCanvasRenderer.draw(in:)` semaphore safety: bounded timeout and strictly before drawable acquisition. */
function checkMetalDrawSemaphoreOrder(ctx: ScanCtx): void {
  const fn = extractSwiftMethodBody(ctx.source, /\bfunc\s+draw\s*\(\s*in\s+[^)]*\)\s*\{/);
  if (!fn) return;
  const waitMatch = /\bframeSemaphore\.wait\s*\(([^)]*)\)/.exec(fn.body);
  if (!waitMatch) return;
  const waitLine = lineAt(ctx.starts, fn.bodyStart + waitMatch.index);
  const args = (waitMatch[1] ?? "").trim();
  if (!/\btimeout\s*:/.test(args)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: waitLine,
      rule: "invariant/no-main-thread-metal-wait",
      subject: "frameSemaphore.wait()",
      message: "Use bounded `frameSemaphore.wait(timeout:)` in draw(in:) so GPU stalls never deadlock @MainActor.",
    });
  }
  const drawableMatch = /\b(?:currentDrawable|currentRenderPassDescriptor)\b/.exec(fn.body);
  if (drawableMatch && drawableMatch.index < waitMatch.index) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: waitLine,
      rule: "invariant/no-main-thread-metal-wait",
      subject: "frameSemaphore-after-drawable",
      message:
        "Acquire `frameSemaphore.wait(timeout:)` BEFORE requesting `currentDrawable` / `currentRenderPassDescriptor` to prevent CoreAnimation drawable starvation.",
    });
  }
}

function lintSwiftImageDecode(ctx: ScanCtx, masked: string): void {
  if (ctx.file === "apps/canvas-ipad/Sources/BlobImageDecode.swift") return;
  for (const m of masked.matchAll(FULL_RES_IMAGE_DECODE_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-unbounded-image-decode",
      subject: "CGImageSourceCreateImageAtIndex",
      message:
        "Route image decoding through `BlobCache.decodeOrientedCGImage(from:)` in `BlobImageDecode.swift` so large HDR photos downsample in one ImageIO pass.",
    });
  }
  if (!CANVAS_MEDIA_SWIFT_RE.test(ctx.file)) return;
  for (const m of masked.matchAll(RAW_UIIMAGE_DATA_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-unbounded-image-decode",
      subject: "UIImage(data:)",
      message:
        "Use `BlobCache.decodeOrientedCGImage(from:)` instead of unbounded `UIImage(data:)` in canvas media/Metal code.",
    });
  }
}

function lintSwiftMetalAndImageDecode(ctx: ScanCtx): void {
  const masked = maskComments(ctx.source);
  if (ctx.file === "apps/canvas-ipad/Sources/MetalCanvasRenderer.swift") {
    checkMetalDrawSemaphoreOrder(ctx);
  }
  if (ctx.file !== "apps/canvas-ipad/Sources/MetalTextureUploader.swift") {
    for (const m of masked.matchAll(METAL_WAIT_COMPLETED_RE)) {
      pushIfNotIgnored(ctx, {
        file: ctx.file,
        line: lineAt(ctx.starts, m.index),
        rule: "invariant/no-main-thread-metal-wait",
        subject: "waitUntilCompleted",
        message:
          "Do not call `waitUntilCompleted()` outside off-main-thread `MetalTextureUploader.swift`; blocking `@MainActor` freezes iPad rendering.",
      });
    }
  }
  lintSwiftImageDecode(ctx, masked);
}

function lintRawPopoverMethods(ctx: ScanCtx, masked: string): void {
  if (ctx.file === "apps/canvas-web/src/lib/top-layer-popover.ts") return;
  for (const m of masked.matchAll(RAW_POPOVER_METHOD_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-raw-popover-api",
      subject: `${m[1] ?? "showPopover"}()`,
      message:
        "Use the shared `topLayerPopover` action or `<TopLayerPopover>` instead of raw `.showPopover()`/`.hidePopover()`.",
    });
  }
}

function lintRawPopoverAttr(ctx: ScanCtx, masked: string): void {
  if (!ctx.file.endsWith(".svelte") || SANCTIONED_POPOVER_ATTR_FILES.has(ctx.file)) return;
  for (const m of masked.matchAll(RAW_POPOVER_ATTR_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-raw-popover-api",
      subject: 'popover="manual"',
      message: 'Use `<TopLayerPopover>` instead of duplicating raw `popover="manual"` + outside-click/Escape wiring.',
    });
  }
}

function lintRawPopoverApi(ctx: ScanCtx, masked: string): void {
  const isSource = (ctx.file.startsWith("apps/") || ctx.file.startsWith("packages/")) && !ctx.file.endsWith(".test.ts");
  if (!isSource || (!ctx.file.endsWith(".ts") && !ctx.file.endsWith(".svelte"))) return;
  lintRawPopoverMethods(ctx, masked);
  lintRawPopoverAttr(ctx, masked);
}

function lintEmbeddedCanvasViewport(ctx: ScanCtx, masked: string): void {
  if (!ctx.file.startsWith("apps/canvas-web/src/lib/components/") || !ctx.file.endsWith(".svelte")) return;
  for (const m of masked.matchAll(WINDOW_VIEWPORT_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-window-viewport-in-embedded-canvas",
      subject: m[0],
      message:
        "Use `getCanvasContainerBounds(el)` from `#lib/canvas-viewport-bounds` instead of `window.innerWidth`/`innerHeight` so embedded Electron Context canvas clamping stays inside the pane.",
    });
  }
}

function lintFixedInFloatingBar(ctx: ScanCtx, masked: string): void {
  if (!FLOATING_BAR_CHILD_RE.test(ctx.file)) return;
  for (const m of masked.matchAll(FIXED_CLASS_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/no-raw-popover-api",
      subject: "fixed-in-floating-bar",
      message:
        "Avoid `fixed` positioning inside FloatingBar children (`backdrop-blur` + `overflow-x-auto` creates a clipped containing block); use `<TopLayerPopover>`.",
    });
  }
}

function lintRawFocusoutClose(ctx: ScanCtx, masked: string): void {
  if (!ctx.file.startsWith("apps/canvas-web/src/lib/components/") || !ctx.file.endsWith(".svelte")) return;
  const focusoutMatch = FOCUSOUT_ATTR_RE.exec(masked);
  if (!focusoutMatch || !/\brelatedTarget\b/.test(masked)) return;
  if (/\bisFocusWithinEditorScope\s*\(/.test(masked)) return;
  pushIfNotIgnored(ctx, {
    file: ctx.file,
    line: lineAt(ctx.starts, focusoutMatch.index),
    rule: "invariant/no-raw-focusout-close",
    subject: "onfocusout-relatedTarget",
    message:
      "Use `isFocusWithinEditorScope(hostEl, e.relatedTarget)` from `#lib/canvas-viewport-bounds` in Canvas `onfocusout` handlers so companion inspector popovers do not dismiss active editing.",
  });
}

function lintSingleKeyScopeClassifier(ctx: ScanCtx, masked: string): void {
  if (ctx.file === CANONICAL_KEY_SCOPE_FILE || ctx.file.endsWith(".test.ts") || !KEY_SCOPE_SCAN_RE.test(ctx.file)) {
    return;
  }
  for (const m of masked.matchAll(LEGACY_KEY_SCOPE_ATTR_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/single-key-scope-classifier",
      subject: m[0],
      message:
        'Use the unified `data-key-scope="shell" | "exclusive" | "overlay"` contract and `packages/agents/src/keys/keyScope.ts` instead of legacy key-scope attributes.',
    });
  }
  for (const m of masked.matchAll(AD_HOC_EDITING_SELECTOR_RE)) {
    pushIfNotIgnored(ctx, {
      file: ctx.file,
      line: lineAt(ctx.starts, m.index),
      rule: "invariant/single-key-scope-classifier",
      subject: "ad-hoc-editing-selector",
      message:
        "Use `isEditingTarget` / `classifyKeyTarget` from `packages/agents/src/keys/keyScope.ts` instead of duplicating `.cm-editor`/input target-classification selectors.",
    });
  }
}

/** Run Canvas Web + iPad Metal/ImageIO platform invariants for a single source file. */
export function lintPlatformInvariants(file: string, source: string): InvariantProblem[] {
  const ctx: ScanCtx = { file, source, lines: source.split("\n"), starts: buildLineStarts(source), out: [] };
  if (file.startsWith("apps/canvas-ipad/Sources/") && file.endsWith(".swift")) {
    lintSwiftMetalAndImageDecode(ctx);
    return ctx.out;
  }
  const masked = maskComments(source).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  lintRawPopoverApi(ctx, masked);
  lintEmbeddedCanvasViewport(ctx, masked);
  lintFixedInFloatingBar(ctx, masked);
  lintRawFocusoutClose(ctx, masked);
  lintSingleKeyScopeClassifier(ctx, masked);
  return ctx.out;
}
