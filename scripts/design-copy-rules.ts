// Copy, UI taste, and modern-CSS selector rules layered onto scripts/design-rules.ts.
// Zero external parser dependencies; all rules are ratcheted against HEAD by check-design.ts.
import { lineAt, maskTemplateNonMarkup } from "./design-scan.ts";

export type CopyDesignRule =
  | "design/no-centered-dot"
  | "design/no-em-dash-copy"
  | "design/no-sparkles-icon"
  | "design/no-native-title-tooltip"
  | "design/no-unicode-ui-symbols"
  | "design/no-unscoped-has"
  | "design/button-has-type";

export interface CopyDesignProblem {
  readonly file: string;
  readonly line: number;
  readonly rule: CopyDesignRule;
  readonly subject: string;
  readonly message: string;
}

export interface CopyLintCtx {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly isIgnored: (line: number, rule: CopyDesignRule) => boolean;
  readonly emit: (problem: CopyDesignProblem) => void;
}

const CENTERED_DOT_RE = /·|&middot;|&#183;|&#x[bB]7;/g;
const EM_DASH_RE = /—|&mdash;|&#8212;|&#x2014;/gi;
const SPARKLES_IMPORT_RE = /\bSparkles\b/g;
const NATIVE_TITLE_ATTR_RE = /<([a-z][a-z0-9-]*)\b[^>]*?(?:^|\s)title\s*=/gi;
const BUTTON_TAG_RE = /<button\b([^>]*)>/g;
// Icon-like Unicode glyphs (deliberately excludes macOS modifier keys ⌘ ⇧ ⌥ ⌃ and math/prose).
const UNICODE_UI_SYMBOL_RE = /[✓✔✗✘✕✖⚠★☆▶▼◀▲▸▾◂▴⚙✎✏🗑📎🔗✨🔥💡✅❌⏳🔴🟢🟡🔵]/gu;
const STYLE_BLOCK_RE = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const UNSCOPED_HAS_RE = /(?:^|[{},;\n])\s*(?::root|html|body)?\s*:has\(/g;
const TOML_STRING_RE = /^[^#\n]*=\s*("(?:[^"\\]|\\.)*"|'(?:[^']*)')/gm;
const QUOTED_LITERAL_RE = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

interface FindingInput {
  readonly line: number;
  readonly rule: CopyDesignRule;
  readonly subject: string;
  readonly message: string;
}

interface ScanSpec {
  readonly text: string;
  readonly baseOffset: number;
  readonly re: RegExp;
  readonly rule: CopyDesignRule;
  readonly subject: string | ((m: RegExpExecArray) => string);
  readonly message: string | ((m: RegExpExecArray) => string);
}

function pushFinding(ctx: CopyLintCtx, hit: FindingInput): void {
  if (ctx.isIgnored(hit.line, hit.rule)) return;
  ctx.emit({ file: ctx.file, ...hit });
}

function scanPattern(ctx: CopyLintCtx, spec: ScanSpec): void {
  for (const m of spec.text.matchAll(spec.re)) {
    const line = lineAt(ctx.starts, spec.baseOffset + m.index);
    const subject = typeof spec.subject === "function" ? spec.subject(m) : spec.subject;
    const message = typeof spec.message === "function" ? spec.message(m) : spec.message;
    pushFinding(ctx, { line, rule: spec.rule, subject, message });
  }
}

function maskCommentsForCode(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return source.replace(/\/\*[\s\S]*?\*\//g, blank).replace(/\/\/[^\n]*/g, blank);
}

/** Check `copy/catalog.toml` values for centered dots, em dashes, and Unicode UI symbols. */
export function lintCatalogToml(ctx: CopyLintCtx): void {
  for (const m of ctx.source.matchAll(TOML_STRING_RE)) {
    const literal = m[1];
    if (!literal) continue;
    const baseOffset = m.index + m[0].indexOf(literal);
    scanPattern(ctx, {
      text: literal,
      baseOffset,
      re: CENTERED_DOT_RE,
      rule: "design/no-centered-dot",
      subject: "·",
      message: "Avoid centered dot `·` in copy/catalog.toml; separate items with layout, chips, or commas.",
    });
    scanPattern(ctx, {
      text: literal,
      baseOffset,
      re: EM_DASH_RE,
      rule: "design/no-em-dash-copy",
      subject: "—",
      message: "Avoid em dash `—` in UI copy; use short plain phrasing, commas, or separate elements.",
    });
    scanPattern(ctx, {
      text: literal,
      baseOffset,
      re: UNICODE_UI_SYMBOL_RE,
      rule: "design/no-unicode-ui-symbols",
      subject: (hit) => hit[0],
      message: (hit) => `Avoid Unicode symbol \`${hit[0]}\` in UI copy; render a Lucide icon instead.`,
    });
  }
}

/** Check non-test `.ts`, `.swift`, and `.rs` string literals for centered dots or em dashes leaking into UI text. */
export function lintCodeStringCopyPunctuation(ctx: CopyLintCtx): void {
  const masked = maskCommentsForCode(ctx.source);
  for (const m of masked.matchAll(QUOTED_LITERAL_RE)) {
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

/** Check `.css` or Svelte `<style>` blocks for expensive root/unscoped `:has()` selectors. */
export function lintUnscopedHas(ctx: CopyLintCtx, css: string, baseOffset: number): void {
  const masked = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  scanPattern(ctx, {
    text: masked,
    baseOffset,
    re: UNSCOPED_HAS_RE,
    rule: "design/no-unscoped-has",
    subject: ":has()",
    message:
      "Scope `:has()` to a specific component container class rather than `:root`/`html`/`body` or bare `:has()`.",
  });
}

function lintSvelteTagAttrs(ctx: CopyLintCtx, maskedMarkup: string): void {
  for (const m of maskedMarkup.matchAll(NATIVE_TITLE_ATTR_RE)) {
    const tag = (m[1] ?? "").toLowerCase();
    // `<iframe title="...">` is required for accessibility, not a hover tooltip.
    if (tag === "iframe") continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-native-title-tooltip",
      subject: `${tag}:title`,
      message: `Avoid native \`title\` tooltip on <${tag}>; use a styled tooltip component or accessible \`aria-label\`.`,
    });
  }

  for (const m of maskedMarkup.matchAll(BUTTON_TAG_RE)) {
    const attrs = m[1] ?? "";
    if (/(?:^|\s)type\s*=/.test(attrs) || attrs.includes("{...")) continue;
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/button-has-type",
      subject: "button:type",
      message: 'Add an explicit `type="button"` (or `submit`/`reset`) on `<button>` to avoid accidental form submits.',
    });
  }
}

/** Check `.svelte` templates and `<script>` / `<style>` for UI taste and copy rules. */
export function lintSvelteCopyAndTaste(ctx: CopyLintCtx): void {
  const maskedMarkup = maskTemplateNonMarkup(ctx.source);
  scanPattern(ctx, {
    text: maskedMarkup,
    baseOffset: 0,
    re: CENTERED_DOT_RE,
    rule: "design/no-centered-dot",
    subject: "·",
    message: "Avoid centered dot `·` in UI text; separate items with layout, chips, or commas instead.",
  });
  scanPattern(ctx, {
    text: maskedMarkup,
    baseOffset: 0,
    re: EM_DASH_RE,
    rule: "design/no-em-dash-copy",
    subject: "—",
    message: "Avoid em dash `—` in UI template text; use short plain phrasing, commas, or separate elements.",
  });
  scanPattern(ctx, {
    text: maskedMarkup,
    baseOffset: 0,
    re: UNICODE_UI_SYMBOL_RE,
    rule: "design/no-unicode-ui-symbols",
    subject: (hit) => hit[0],
    message: (hit) => `Avoid Unicode symbol \`${hit[0]}\` in UI markup; render a Lucide icon instead.`,
  });

  lintSvelteTagAttrs(ctx, maskedMarkup);

  const noComments = maskCommentsForCode(ctx.source).replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "));
  for (const m of noComments.matchAll(SPARKLES_IMPORT_RE)) {
    pushFinding(ctx, {
      line: lineAt(ctx.starts, m.index),
      rule: "design/no-sparkles-icon",
      subject: "Sparkles",
      message: "Avoid the cliché `Sparkles` icon; pick a specific Lucide icon describing the action.",
    });
  }

  for (const m of ctx.source.matchAll(STYLE_BLOCK_RE)) {
    const body = m[1] ?? "";
    const bodyOffset = m.index + m[0].indexOf(body);
    lintUnscopedHas(ctx, body, bodyOffset);
  }
}
