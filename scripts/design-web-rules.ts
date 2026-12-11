// Copy, UI taste, hardcoded-copy, and modern-web-guidance rules (zero external deps).
// All rules honor `design-ignore` via ScanContext and run through scripts/design-rules.ts.
import { type DesignRule } from "./design-rules.ts";
import {
  blank,
  lineAt,
  maskBlockComments,
  pushFinding,
  type RegexRule,
  runRegexRules,
  type ScanContext,
} from "./lib/scan.ts";

type Ctx = ScanContext<DesignRule>;

const CENTERED_DOT_RE = /·|&middot;|&#183;|&#x[bB]7;/g;
const EM_DASH_RE = /—|&mdash;|&#8212;|&#x2014;/gi;
// Icon-like Unicode glyphs (deliberately excludes macOS modifier keys ⌘ ⇧ ⌥ ⌃ and math/prose).
const UNICODE_UI_SYMBOL_RE = /[✓✔✗✘✕✖⚠★☆▶▼◀▲▸▾◂▴⚙✎✏🗑📎🔗✨🔥💡✅❌⏳🔴🟢🟡🔵]/gu;
const ANIMATE_UTIL_RE = /\banimate-(?:pulse|spin|bounce|ping)\b/;
const TOML_STRING_RE = /^[^#\n]*=\s*("(?:[^"\\]|\\.)*"|'(?:[^']*)')/gm;
const QUOTED_LITERAL_RE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
const SWIFT_UI_TEXT_RE =
  /\b(?:Text|Button|TextField|Picker|Label)\(\s*"([^"\\]*)"|\bUIAccessibilityCustomAction\(\s*name:\s*"([^"\\]*)"/g;
const SVELTE_ATTR_COPY_RE = /\b(placeholder|aria-label)\s*=\s*"([^"{}]*)"/g;
const NON_COPY_TAGS_RE = /<(?:code|pre|svg|kbd|Copy|Text)\b[^>]*>[\s\S]*?<\/(?:code|pre|svg|kbd|Copy|Text)>/gi;
const KEYCAP_WORDS = new Set(["esc", "tab", "enter", "shift", "ctrl", "alt", "cmd", "opt", "fn", "del", "ins", "ok"]);

const isCustomDialogAllowed = (file: string): boolean =>
  // Agents & Sidebar enforce app-owned vim root focus (packages/agents/README.md); native focus-trapping dialogs conflict.
  file.startsWith("packages/agents/") || file.startsWith("apps/sidebar/");

const TOML_COPY_RULES: readonly RegexRule<DesignRule>[] = [
  {
    rule: "design/no-centered-dot",
    re: CENTERED_DOT_RE,
    subject: "·",
    message: "Avoid centered dot `·` in copy/catalog.toml; separate items with layout, chips, or commas.",
  },
  {
    rule: "design/no-em-dash-copy",
    re: EM_DASH_RE,
    subject: "—",
    message: "Avoid em dash `—` in UI copy; use short plain phrasing, commas, or separate elements.",
  },
  {
    rule: "design/no-unicode-ui-symbols",
    re: UNICODE_UI_SYMBOL_RE,
    subject: (m) => m[0],
    message: (m) => `Avoid Unicode symbol \`${m[0]}\` in UI copy; render an \`@context/ui\` \`<Icon>\` instead.`,
  },
];

const SVELTE_COPY_RULES: readonly RegexRule<DesignRule>[] = [
  {
    rule: "design/no-centered-dot",
    target: "markup",
    re: CENTERED_DOT_RE,
    subject: "·",
    message: "Avoid centered dot `·` in UI text; separate items with layout, chips, or commas instead.",
  },
  {
    rule: "design/no-em-dash-copy",
    target: "markup",
    re: EM_DASH_RE,
    subject: "—",
    message: "Avoid em dash `—` in UI template text; use short plain phrasing, commas, or separate elements.",
  },
  {
    rule: "design/no-unicode-ui-symbols",
    target: "markup",
    re: UNICODE_UI_SYMBOL_RE,
    subject: (m) => m[0],
    message: (m) => `Avoid Unicode symbol \`${m[0]}\` in UI markup; render an \`@context/ui\` \`<Icon>\` instead.`,
  },
  {
    rule: "design/no-native-title-tooltip",
    target: "markup",
    // Match native HTML elements and UI primitives that forward `title` to HTML, not arbitrary PascalCase data props.
    re: /<([a-z][a-z0-9-]*|Button|Badge|Kbd|GutterMark)\b[^>]*?(?:^|\s)title\s*=/g,
    // `<iframe title="...">` is required for accessibility, not a hover tooltip.
    filter: (m) => (m[1] ?? "").toLowerCase() !== "iframe",
    subject: (m) => `${(m[1] ?? "").toLowerCase()}:title`,
    message: (m) =>
      `Avoid native \`title\` tooltip on <${(m[1] ?? "").toLowerCase()}>; use a styled tooltip component or accessible \`aria-label\`.`,
  },
  {
    rule: "design/button-has-type",
    target: "markup",
    re: /<button\b([^>]*)>/g,
    filter: (m) => {
      const attrs = m[1] ?? "";
      return !/(?:^|\s)type\s*=/.test(attrs) && !attrs.includes("{...");
    },
    subject: "button:type",
    message: 'Add an explicit `type="button"` (or `submit`/`reset`) on `<button>` to avoid accidental form submits.',
  },
  {
    rule: "design/no-sparkles-icon",
    target: "allComments",
    re: /\bSparkles\b/g,
    subject: "Sparkles",
    message: "Avoid the cliché `Sparkles` icon; pick a specific `@context/ui` `<Icon>` describing the action.",
  },
];

export const NON_PASSIVE_RULE: readonly RegexRule<DesignRule>[] = [
  {
    rule: "web/no-non-passive-scroll-touch",
    target: "comments",
    re: /\.addEventListener\(\s*["'](scroll|wheel|touchstart|touchmove)["']\s*,[^)\n]+(?:\n[^)\n]+)?\)/g,
    filter: (m) => !/\bpassive\s*:/.test(m[0]),
    subject: (m) => `addEventListener:${m[1] ?? "scroll"}`,
    message: (m) =>
      `Pass explicit \`{ passive: true }\` (or \`passive: false\` when calling preventDefault) on \`${m[1] ?? "scroll"}\` listener.`,
  },
];

const SVELTE_WEB_RULES: readonly RegexRule<DesignRule>[] = [
  ...NON_PASSIVE_RULE,
  {
    rule: "web/no-custom-dialog-div",
    target: "markup",
    match: (f) => !isCustomDialogAllowed(f),
    re: /<div\b[^>]*\brole\s*=\s*["'](alertdialog|dialog)["'][^>]*>/gi,
    subject: (m) => `div:${m[1] ?? "dialog"}`,
    message: (m) =>
      `Prefer native \`<dialog>\` + \`showModal()\` over \`<div role="${m[1] ?? "dialog"}">\` for top-layer, backdrop, and focus management.`,
  },
  {
    rule: "web/no-clickable-div",
    target: "markup",
    re: /<(div|span)\b[^>]*\bonclick\s*=/gi,
    subject: (m) => `${m[1] ?? "div"}:onclick`,
    message: (m) => `Prefer a native \`<button type="button">\` over clickable \`<${m[1] ?? "div"} onclick=...>\`.`,
  },
  {
    rule: "web/require-reduced-motion",
    target: "markup",
    re: /<[a-zA-Z][a-zA-Z0-9_.:-]*\b[^>]*\bclass\s*=\s*(?:"[^"]*"|'[^']*'|\{[^}]*\})[^>]*>/g,
    filter: (m) => ANIMATE_UTIL_RE.test(m[0]) && !m[0].includes("motion-reduce:"),
    subject: "animate-utility",
    message: "Pair Tailwind `animate-*` utilities with `motion-reduce:animate-none` to respect prefers-reduced-motion.",
  },
  {
    rule: "web/no-mega-zindex",
    target: "markup",
    re: /\bz-\[(\d{3,})\]/g,
    filter: (m) => Number(m[1] ?? "0") >= 999,
    subject: (m) => `z-[${m[1] ?? "0"}]`,
    message: (m) =>
      `Avoid arbitrary \`z-[${m[1] ?? "0"}]\`; promote overlays to the Top Layer via \`<dialog>\` or Popover API.`,
  },
];

const CSS_RULES: readonly RegexRule<DesignRule>[] = [
  {
    rule: "design/no-unscoped-has",
    re: /(?:^|[{},;\n])\s*(?::root|html|body)?\s*:has\(/g,
    subject: ":has()",
    message:
      "Scope `:has()` to a specific component container class rather than `:root`/`html`/`body` or bare `:has()`.",
  },
  {
    rule: "web/no-legacy-css-prefixes",
    re: /-ms-overflow-style\s*:/g,
    subject: "-ms-overflow-style",
    message: "Remove legacy IE/Edge `-ms-overflow-style`; standard `scrollbar-width` is Baseline.",
  },
  {
    rule: "web/no-legacy-css-prefixes",
    re: /::-webkit-scrollbar\b/g,
    filter: (_m, text) => !/\bscrollbar-(?:width|color)\s*:/.test(text),
    subject: "::-webkit-scrollbar",
    message: "Pair or replace `::-webkit-scrollbar` with standard `scrollbar-width` / `scrollbar-color`.",
  },
  {
    rule: "web/no-mega-zindex",
    re: /\bz-index\s*:\s*(\d{3,})\b/g,
    filter: (m) => Number(m[1] ?? "0") >= 999,
    subject: (m) => `z-index:${m[1] ?? "0"}`,
    message: (m) =>
      `Avoid arbitrary \`z-index: ${m[1] ?? "0"}\`; promote overlays to the Top Layer via \`<dialog>\` or Popover API.`,
  },
  {
    rule: "web/require-reduced-motion",
    re: /@keyframes\s+([a-zA-Z0-9_-]+)/g,
    filter: (_m, text) => !text.includes("prefers-reduced-motion"),
    subject: (m) => `@keyframes:${m[1] ?? "anim"}`,
    message: (m) =>
      `Guard \`@keyframes ${m[1] ?? "anim"}\` with a \`@media (prefers-reduced-motion: reduce)\` fallback.`,
  },
];

function isCatalogableCopy(raw: string): boolean {
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || !/[A-Za-z]{2,}/.test(text)) return false;
  if (/^(?:https?:\/\/|\/[a-z0-9/_.-]+|[a-z0-9_.-]+\.[a-z]{2,5})$/i.test(text)) return false;
  const words = text.split(/\s+/).map((w) => w.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, ""));
  return words.some((w) => w.length >= 2 && !KEYCAP_WORDS.has(w));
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

/** Check `copy/catalog.toml` values for centered dots, em dashes, and Unicode UI symbols. */
export function lintCatalogToml(ctx: Ctx): void {
  for (const m of ctx.source.matchAll(TOML_STRING_RE)) {
    const literal = m[1];
    if (!literal) continue;
    runRegexRules(ctx, TOML_COPY_RULES, { text: literal, baseOffset: m.index + m[0].indexOf(literal) });
  }
}

/** Check non-test `.ts`, `.swift`, and `.rs` string literals for centered dots or em dashes leaking into UI text. */
export function lintCodeStringCopyPunctuation(ctx: Ctx): void {
  for (const m of ctx.view("comments").matchAll(QUOTED_LITERAL_RE)) {
    const literal = m[0];
    const line = lineAt(ctx.starts, m.index);
    if (literal.includes("·")) {
      pushFinding(ctx, {
        line,
        rule: "design/no-centered-dot",
        subject: "·",
        message: "Avoid centered dot `·` in UI strings; separate items with layout, chips, or commas instead.",
      });
    }
    if (literal.includes("—")) {
      pushFinding(ctx, {
        line,
        rule: "design/no-em-dash-copy",
        subject: "—",
        message: "Avoid em dash `—` in UI strings; use short plain phrasing, commas, or separate elements.",
      });
    }
  }
}

/** Check SwiftUI display views for literal English strings bypassing CopyText / copy/catalog.toml. */
export function lintSwiftHardcodedCopy(ctx: Ctx): void {
  if (ctx.file.endsWith("CopyText.swift") || ctx.file.endsWith("DebugShotScenario.swift")) return;
  for (const m of ctx.view("comments").matchAll(SWIFT_UI_TEXT_RE)) {
    const val = m[1] ?? m[2] ?? "";
    if (!isCatalogableCopy(val)) continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `swift:${val.slice(0, 32)}`,
      message: `Move hardcoded SwiftUI string "${val.slice(0, 40)}" into copy/catalog.toml and use CopyText(...) / copyText(...).`,
    });
  }
}

/** Check CSS (or `<style>` blocks) for unscoped `:has()`, legacy prefixes, mega z-index, and unguarded `@keyframes`. */
export function lintCssBlockRules(ctx: Ctx, css: string, baseOffset: number): void {
  runRegexRules(ctx, CSS_RULES, { text: maskBlockComments(css), baseOffset });
}

function lintSvelteHardcodedCopy(ctx: Ctx): void {
  const stripped = ctx.view("markup").replace(NON_COPY_TAGS_RE, blank);
  for (const m of stripped.matchAll(SVELTE_ATTR_COPY_RE)) {
    const val = m[2] ?? "";
    if (!isCatalogableCopy(val)) continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `${m[1] ?? "attr"}:${val.slice(0, 32)}`,
      message: `Move hardcoded \`${m[1] ?? "attr"}="${val.slice(0, 40)}"\` into copy/catalog.toml and read it via copy().`,
    });
  }
  const textBetweenTags = maskBalancedBraces(stripped).replace(/<[^>]+>/g, blank);
  for (const m of textBetweenTags.matchAll(/[^\n]+/g)) {
    if (!isCatalogableCopy(m[0])) continue;
    const sample = m[0].replace(/\s+/g, " ").trim().slice(0, 36);
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-hardcoded-copy",
      subject: `text:${sample}`,
      message: `Move hardcoded UI text \`${sample}\` into copy/catalog.toml and render via <Copy id="..." /> or <Text id="..." />.`,
    });
  }
}

/** Check `.svelte` templates, `<script>`, and `<style>` for UI taste, copy, and modern-web guidance. */
export function lintSvelteCopyAndWeb(ctx: Ctx): void {
  runRegexRules(ctx, SVELTE_COPY_RULES);
  for (const m of ctx.source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const body = m[1] ?? "";
    lintCssBlockRules(ctx, body, m.index + m[0].indexOf(body));
  }
  lintSvelteHardcodedCopy(ctx);
  runRegexRules(ctx, SVELTE_WEB_RULES);
}
