// Hardcoded-copy and GoogleChrome/modern-web-guidance lint rules (zero external deps).
// All rules are ratcheted against HEAD by check-design.ts and honor `design-ignore`.
import { lineAt, maskTemplateNonMarkup } from "./design-scan.ts";

export type WebDesignRule =
  | "design/no-hardcoded-copy"
  | "web/no-custom-dialog-div"
  | "web/require-reduced-motion"
  | "web/no-non-passive-scroll-touch"
  | "web/no-clickable-div"
  | "web/no-legacy-css-prefixes"
  | "web/no-mega-zindex";

export interface WebDesignProblem {
  readonly file: string;
  readonly line: number;
  readonly rule: WebDesignRule;
  readonly subject: string;
  readonly message: string;
}

export interface WebLintCtx {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly isIgnored: (line: number, rule: WebDesignRule) => boolean;
  readonly emit: (problem: WebDesignProblem) => void;
}

const DIALOG_DIV_RE = /<div\b[^>]*\brole\s*=\s*["'](alertdialog|dialog)["'][^>]*>/gi;
const CLICKABLE_DIV_RE = /<(div|span)\b[^>]*\bonclick\s*=/gi;
const ANIMATE_TAG_RE = /<[a-zA-Z][a-zA-Z0-9_.:-]*\b[^>]*\bclass\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})[^>]*>/g;
const ANIMATE_UTIL_RE = /\banimate-(?:pulse|spin|bounce|ping)\b/;
const KEYFRAMES_RE = /@keyframes\s+([a-zA-Z0-9_-]+)/g;
const LEGACY_MS_OVERFLOW_RE = /-ms-overflow-style\s*:/g;
const WEBKIT_SCROLLBAR_RE = /::-webkit-scrollbar\b/g;
const MEGA_Z_CSS_RE = /\bz-index\s*:\s*(\d{3,})\b/g;
const MEGA_Z_TW_RE = /\bz-\[(\d{3,})\]/g;
const SCROLL_TOUCH_LISTENER_RE =
  /\.addEventListener\(\s*["'](scroll|wheel|touchstart|touchmove)["']\s*,[^)\n]+(?:\n[^)\n]+)?\)/g;
const SWIFT_UI_TEXT_RE =
  /\b(?:Text|Button|TextField|Picker|Label)\(\s*"([^"\\]*)"|\bUIAccessibilityCustomAction\(\s*name:\s*"([^"\\]*)"/g;
const SVELTE_ATTR_COPY_RE = /\b(placeholder|aria-label)\s*=\s*"([^"{}]*)"/g;
const NON_COPY_TAGS_RE = /<(?:code|pre|svg|kbd|Copy|Text)\b[^>]*>[\s\S]*?<\/(?:code|pre|svg|kbd|Copy|Text)>/gi;
const KEYCAP_WORDS = new Set(["esc", "tab", "enter", "shift", "ctrl", "alt", "cmd", "opt", "fn", "del", "ins", "ok"]);
const REAL_WORD_RE = /[A-Za-z]{2,}/;

function emitIfNotIgnored(ctx: WebLintCtx, hit: Omit<WebDesignProblem, "file">): void {
  if (ctx.isIgnored(hit.line, hit.rule)) return;
  ctx.emit({ file: ctx.file, ...hit });
}

function maskCodeComments(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
}

function isCatalogableCopy(raw: string): boolean {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || !REAL_WORD_RE.test(text)) return false;
  if (/^(?:https?:\/\/|\/[a-z0-9/_.-]+|[a-z0-9_.-]+\.[a-z]{2,5})$/i.test(text)) return false;
  const words = text.split(/\s+/).map((w) => w.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, ""));
  return words.some((w) => w.length >= 2 && !KEYCAP_WORDS.has(w));
}

function isCustomDialogAllowed(file: string): boolean {
  // Agents & Sidebar enforce app-owned vim root focus (packages/agents/README.md); native focus-trapping dialogs conflict.
  return file.startsWith("packages/agents/") || file.startsWith("apps/sidebar/");
}

function maskBalancedBraces(text: string): string {
  let out = "";
  let depth = 0;
  for (const ch of text) {
    if (ch === "{") {
      depth++;
      out += " ";
    } else if (ch === "}" && depth > 0) {
      depth--;
      out += " ";
    } else {
      out += depth > 0 && ch !== "\n" ? " " : ch;
    }
  }
  return out;
}

function lintSvelteHardcodedCopy(ctx: WebLintCtx, maskedMarkup: string): void {
  const stripped = maskedMarkup.replace(NON_COPY_TAGS_RE, (m) => m.replace(/[^\n]/g, " "));
  for (const m of stripped.matchAll(SVELTE_ATTR_COPY_RE)) {
    const val = m[2] ?? "";
    if (!isCatalogableCopy(val)) continue;
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `${m[1] ?? "attr"}:${val.slice(0, 32)}`,
      message: `Move hardcoded \`${m[1] ?? "attr"}="${val.slice(0, 40)}"\` into copy/catalog.toml and read it via copy().`,
    });
  }
  const textBetweenTags = maskBalancedBraces(stripped).replace(/<[^>]+>/g, (m) => m.replace(/[^\n]/g, " "));
  for (const m of textBetweenTags.matchAll(/[^\n]+/g)) {
    const chunk = m[0];
    if (!isCatalogableCopy(chunk)) continue;
    const sample = chunk.replace(/\s+/g, " ").trim().slice(0, 36);
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `text:${sample}`,
      message: `Move hardcoded UI text \`${sample}\` into copy/catalog.toml and render via <Copy id="..." /> or <Text id="..." />.`,
    });
  }
}

/** Check SwiftUI display views for literal English strings bypassing CopyText / copy/catalog.toml. */
export function lintSwiftHardcodedCopy(ctx: WebLintCtx): void {
  if (ctx.file.endsWith("CopyText.swift") || ctx.file.endsWith("DebugShotScenario.swift")) return;
  const masked = maskCodeComments(ctx.source);
  for (const m of masked.matchAll(SWIFT_UI_TEXT_RE)) {
    const val = m[1] ?? m[2] ?? "";
    if (!isCatalogableCopy(val)) continue;
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `swift:${val.slice(0, 32)}`,
      message: `Move hardcoded SwiftUI string "${val.slice(0, 40)}" into copy/catalog.toml and use CopyText(...) / copyText(...).`,
    });
  }
}

/** Check JS/TS or Svelte `<script>` for scroll/wheel/touch listeners missing explicit `{ passive }`. */
export function lintNonPassiveListeners(ctx: WebLintCtx): void {
  const masked = maskCodeComments(ctx.source);
  for (const m of masked.matchAll(SCROLL_TOUCH_LISTENER_RE)) {
    if (/\bpassive\s*:/.test(m[0])) continue;
    const evt = m[1] ?? "scroll";
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "web/no-non-passive-scroll-touch",
      subject: `addEventListener:${evt}`,
      message: `Pass explicit \`{ passive: true }\` (or \`passive: false\` when calling preventDefault) on \`${evt}\` listener.`,
    });
  }
}

function lintCssScrollPrefixes(ctx: WebLintCtx, masked: string, baseOffset: number): void {
  for (const m of masked.matchAll(LEGACY_MS_OVERFLOW_RE)) {
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, baseOffset + m.index),
      rule: "web/no-legacy-css-prefixes",
      subject: "-ms-overflow-style",
      message: "Remove legacy IE/Edge `-ms-overflow-style`; standard `scrollbar-width` is Baseline.",
    });
  }
  if (/\bscrollbar-(?:width|color)\s*:/.test(masked)) return;
  for (const m of masked.matchAll(WEBKIT_SCROLLBAR_RE)) {
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, baseOffset + m.index),
      rule: "web/no-legacy-css-prefixes",
      subject: "::-webkit-scrollbar",
      message: "Pair or replace `::-webkit-scrollbar` with standard `scrollbar-width` / `scrollbar-color`.",
    });
  }
}

/** Check CSS (or `<style>` blocks) for legacy prefixes, mega z-index, and unguarded `@keyframes`. */
export function lintCssWebGuidance(ctx: WebLintCtx, css: string, baseOffset: number): void {
  const masked = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  lintCssScrollPrefixes(ctx, masked, baseOffset);
  for (const m of masked.matchAll(MEGA_Z_CSS_RE)) {
    const val = m[1] ?? "0";
    if (Number(val) < 999) continue;
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, baseOffset + m.index),
      rule: "web/no-mega-zindex",
      subject: `z-index:${val}`,
      message: `Avoid arbitrary \`z-index: ${val}\`; promote overlays to the Top Layer via \`<dialog>\` or Popover API.`,
    });
  }
  if (masked.includes("prefers-reduced-motion")) return;
  for (const m of masked.matchAll(KEYFRAMES_RE)) {
    const name = m[1] ?? "anim";
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, baseOffset + m.index),
      rule: "web/require-reduced-motion",
      subject: `@keyframes:${name}`,
      message: `Guard \`@keyframes ${name}\` with a \`@media (prefers-reduced-motion: reduce)\` fallback.`,
    });
  }
}

function lintSvelteDialogAndClicks(ctx: WebLintCtx, maskedMarkup: string): void {
  if (!isCustomDialogAllowed(ctx.file)) {
    for (const m of maskedMarkup.matchAll(DIALOG_DIV_RE)) {
      const role = m[1] ?? "dialog";
      emitIfNotIgnored(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "web/no-custom-dialog-div",
        subject: `div:${role}`,
        message: `Prefer native \`<dialog>\` + \`showModal()\` over \`<div role="${role}">\` for top-layer, backdrop, and focus management.`,
      });
    }
  }
  for (const m of maskedMarkup.matchAll(CLICKABLE_DIV_RE)) {
    const tag = m[1] ?? "div";
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "web/no-clickable-div",
      subject: `${tag}:onclick`,
      message: `Prefer a native \`<button type="button">\` over clickable \`<${tag} onclick=...>\`.`,
    });
  }
}

function lintSvelteMotionAndZ(ctx: WebLintCtx, maskedMarkup: string): void {
  for (const m of maskedMarkup.matchAll(ANIMATE_TAG_RE)) {
    if (!ANIMATE_UTIL_RE.test(m[0]) || m[0].includes("motion-reduce:")) continue;
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "web/require-reduced-motion",
      subject: "animate-utility",
      message:
        "Pair Tailwind `animate-*` utilities with `motion-reduce:animate-none` to respect prefers-reduced-motion.",
    });
  }
  for (const m of maskedMarkup.matchAll(MEGA_Z_TW_RE)) {
    const val = m[1] ?? "0";
    if (Number(val) < 999) continue;
    emitIfNotIgnored(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "web/no-mega-zindex",
      subject: `z-[${val}]`,
      message: `Avoid arbitrary \`z-[${val}]\`; promote overlays to the Top Layer via \`<dialog>\` or Popover API.`,
    });
  }
}

/** Check `.svelte` templates for modern-web-guidance patterns and hardcoded copy. */
export function lintSvelteWebGuidance(ctx: WebLintCtx): void {
  const maskedMarkup = maskTemplateNonMarkup(ctx.source);
  lintSvelteHardcodedCopy(ctx, maskedMarkup);
  lintNonPassiveListeners(ctx);
  lintSvelteDialogAndClicks(ctx, maskedMarkup);
  lintSvelteMotionAndZ(ctx, maskedMarkup);
}
