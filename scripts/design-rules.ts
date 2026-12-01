// Pure Outtrue-inspired design-system lint rules for Svelte 5 + Tailwind v4 + @context/ui-theme.
// Zero external parser dependencies so checks finish in milliseconds across the whole repo.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { buildLineStarts, extractUiPrimitiveImports, lineAt, scanElementClasses } from "./design-scan.ts";

export type DesignRule =
  "design/no-important" | "design/no-raw-values" | "design/known-tokens" | "design/layout-only-class";

export interface DesignProblem {
  readonly file: string;
  readonly line: number;
  readonly rule: DesignRule;
  /** Stable identifier for ratcheting per file + rule. */
  readonly subject: string;
  readonly message: string;
}

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "release",
  "target",
  "vendor",
  ".git",
  ".svelte-kit",
  ".wrangler",
  ".claude",
  ".cache",
]);

/** Tailwind v4 / runtime CSS custom properties provided outside project stylesheets. */
const BUILTIN_TOKENS = new Set([
  "--spacing",
  "--desktop-window-controls-inset",
  "--color-black",
  "--color-white",
  "--color-transparent",
  "--color-current",
]);

const BUILTIN_TOKEN_PREFIXES = ["--tw-"];

const RAW_COLOR_RE =
  /^(?:bg|text|border|ring|outline|fill|stroke|decoration|accent|caret|shadow|from|via|to)-\[(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch|oklab|lch|lab)\([^)]+\))\]$/;

const RAW_RADIUS_RE = /^rounded(?:-[a-z]{1,2})?-\[[0-9.]+(?:px|rem|em)\]$/;

const RAW_LENGTH_RE =
  /^-?(?:p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|gap-x|gap-y|space-x|space-y|w|h|min-w|max-w|min-h|max-h|size|text|z)-\[[0-9.]+(?:px|rem|em)?\]$/;

const VISUAL_RESTYLE_RE =
  /^(?:rounded(?:-[a-z0-9-]+)?|shadow(?:-[a-z0-9-]+)?|backdrop-blur(?:-[a-z0-9-]+)?|border(?:-(?:0|2|4|8|t|r|b|l|x|y|solid|dashed|dotted|double|none))?|bg-(?!transparent$)[a-z0-9/-]+)$/;

const CSS_VAR_DECL_RE = /(--[a-zA-Z0-9_-]+)\s*:/g;
const CSS_VAR_REF_RE = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
const TW_VAR_SHORTHAND_RE = /(?:^|[\s:'"`])(?:[a-z0-9_-]+:)*-?[a-z]+(?:-[a-z0-9]+)*-\((--[a-zA-Z0-9_-]+)\)/g;
const APPLY_RE = /@apply\s+([^;]+);/g;

function walkCssFiles(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkCssFiles(full, out);
    else if (extname(entry.name) === ".css") out.push(full);
  }
}

/** Collect every CSS custom property (`--foo`) declared across repo stylesheets. */
export function collectKnownTokens(root: string): Set<string> {
  const tokens = new Set<string>(BUILTIN_TOKENS);
  const files: string[] = [];
  for (const top of ["packages", "apps"]) {
    try {
      walkCssFiles(join(root, top), files);
    } catch {
      // Optional top-level directory.
    }
  }
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(CSS_VAR_DECL_RE)) {
      if (match[1]) tokens.add(match[1]);
    }
  }
  return tokens;
}

function isKnownToken(token: string, known: ReadonlySet<string>): boolean {
  return known.has(token) || BUILTIN_TOKEN_PREFIXES.some((prefix) => token.startsWith(prefix));
}

function isIgnored(lines: readonly string[], line: number, rule: DesignRule): boolean {
  const short = rule.slice("design/".length);
  for (const idx of [line - 1, line - 2]) {
    const raw = lines[idx];
    if (!raw) continue;
    const m = /design-ignore(?::\s*([a-z0-9,/\s-]+))?/i.exec(raw);
    if (!m) continue;
    const list = m[1]?.trim();
    if (!list) return true;
    const items = list.split(/[,\s]+/).map((s) => s.trim());
    if (items.includes(rule) || items.includes(short)) return true;
  }
  return false;
}

/** Split a Tailwind utility token into its base utility (`hover:!bg-red` -> `!bg-red`). */
function stripVariants(token: string): string {
  let depth = 0;
  let lastColon = -1;
  for (let i = 0; i < token.length; i++) {
    const ch = token[i];
    if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === ":" && depth === 0) lastColon = i;
  }
  return lastColon >= 0 ? token.slice(lastColon + 1) : token;
}

function isImportantUtility(base: string): boolean {
  return base.length >= 2 && (base.startsWith("!") || base.endsWith("!"));
}

function isRawValueUtility(base: string): boolean {
  if (base.startsWith("[")) return false;
  return RAW_COLOR_RE.test(base) || RAW_RADIUS_RE.test(base) || RAW_LENGTH_RE.test(base);
}

interface TokenLintCtx {
  readonly file: string;
  readonly tagName: string;
  readonly isPrimitive: boolean;
  readonly line: number;
  readonly lines: readonly string[];
  readonly out: DesignProblem[];
}

function lintClassToken(ctx: TokenLintCtx, token: string): void {
  const base = stripVariants(token);
  if (!base) return;
  const { file, tagName, isPrimitive, line, lines, out } = ctx;
  if (isImportantUtility(base) && !isIgnored(lines, line, "design/no-important")) {
    out.push({
      file,
      line,
      rule: "design/no-important",
      subject: `${tagName}:${token}`,
      message: `Avoid important modifier \`${token}\`; resolve specificity or add a primitive variant instead.`,
    });
  }
  const cleanBase = base.replace(/^!|!$/g, "");
  if (isRawValueUtility(cleanBase) && !isIgnored(lines, line, "design/no-raw-values")) {
    const hint = cleanBase.startsWith("text-[")
      ? "a Tailwind scale step (e.g. text-3xs/text-2xs/text-xs)"
      : "a Tailwind scale step or @context/ui-theme token";
    out.push({
      file,
      line,
      rule: "design/no-raw-values",
      subject: `${tagName}:${cleanBase}`,
      message: `Avoid raw arbitrary value \`${token}\`; use ${hint}.`,
    });
  }
  if (isPrimitive && VISUAL_RESTYLE_RE.test(cleanBase) && !isIgnored(lines, line, "design/layout-only-class")) {
    out.push({
      file,
      line,
      rule: "design/layout-only-class",
      subject: `${tagName}:${cleanBase}`,
      message: `Avoid visual restyle \`${token}\` on primitive <${tagName}>; pass layout classes only or add a variant.`,
    });
  }
}

interface FileLintCtx {
  readonly file: string;
  readonly source: string;
  readonly lines: readonly string[];
  readonly starts: readonly number[];
  readonly knownTokens: ReadonlySet<string>;
  readonly out: DesignProblem[];
}

function lintTokenRefs(ctx: FileLintCtx): void {
  const masked = ctx.source
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  for (const re of [CSS_VAR_REF_RE, TW_VAR_SHORTHAND_RE]) {
    for (const m of masked.matchAll(re)) {
      const token = m[1];
      if (!token || isKnownToken(token, ctx.knownTokens)) continue;
      const line = lineAt(ctx.starts, m.index);
      if (isIgnored(ctx.lines, line, "design/known-tokens")) continue;
      ctx.out.push({
        file: ctx.file,
        line,
        rule: "design/known-tokens",
        subject: token,
        message: `Unknown CSS custom property \`${token}\` (not declared in @context/ui-theme or app stylesheets).`,
      });
    }
  }
}

function lintCssApply(ctx: FileLintCtx): void {
  const masked = ctx.source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  for (const m of masked.matchAll(APPLY_RE)) {
    const line = lineAt(ctx.starts, m.index);
    const tokenCtx: TokenLintCtx = {
      file: ctx.file,
      tagName: "@apply",
      isPrimitive: false,
      line,
      lines: ctx.lines,
      out: ctx.out,
    };
    for (const token of (m[1] ?? "").split(/\s+/)) {
      if (token) lintClassToken(tokenCtx, token);
    }
  }
}

/** Lint a single `.svelte` or `.css` file against all 4 design-system rules. */
export function lintDesignFile(file: string, source: string, knownTokens: ReadonlySet<string>): DesignProblem[] {
  const out: DesignProblem[] = [];
  const ctx: FileLintCtx = {
    file,
    source,
    lines: source.split("\n"),
    starts: buildLineStarts(source),
    knownTokens,
    out,
  };
  lintTokenRefs(ctx);
  if (file.endsWith(".css")) {
    lintCssApply(ctx);
    return out;
  }
  if (!file.endsWith(".svelte")) return out;

  const primitives = extractUiPrimitiveImports(source);
  for (const site of scanElementClasses(source)) {
    const isPrimitive = primitives.has(site.tagName);
    for (const chunk of site.chunks) {
      const tokenCtx: TokenLintCtx = {
        file,
        tagName: site.tagName,
        isPrimitive,
        line: chunk.line,
        lines: ctx.lines,
        out,
      };
      for (const token of chunk.text.split(/\s+/)) {
        if (token) lintClassToken(tokenCtx, token);
      }
    }
  }
  return out;
}
