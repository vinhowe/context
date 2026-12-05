// Pure Outtrue-inspired design-system lint rules for Svelte 5 + Tailwind v4 + @context/ui-theme.
// Zero external parser dependencies so checks finish in milliseconds across the whole repo.
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import {
  lintCatalogToml,
  lintCodeStringCopyPunctuation,
  lintCssBlockRules,
  lintSvelteCopyAndWeb,
  lintSwiftHardcodedCopy,
  NON_PASSIVE_RULE,
} from "./design-web-rules.ts";
import {
  createScanContext,
  lineAt,
  type LintFinding,
  maskBlockComments,
  maskHtmlComments,
  pushFinding,
  runRegexRules,
  type ScanContext,
} from "./lib/scan.ts";

export type DesignRule =
  | "design/no-important"
  | "design/no-raw-values"
  | "design/known-tokens"
  | "design/layout-only-class"
  | "design/svelte-ignore-reason"
  | "design/no-centered-dot"
  | "design/no-em-dash-copy"
  | "design/no-sparkles-icon"
  | "design/no-native-title-tooltip"
  | "design/no-unicode-ui-symbols"
  | "design/no-unscoped-has"
  | "design/button-has-type"
  | "design/no-hardcoded-copy"
  | "web/no-custom-dialog-div"
  | "web/require-reduced-motion"
  | "web/no-non-passive-scroll-touch"
  | "web/no-clickable-div"
  | "web/no-legacy-css-prefixes"
  | "web/no-mega-zindex";

export type DesignProblem = LintFinding<DesignRule>;
type Ctx = ScanContext<DesignRule>;

interface ClassChunk {
  readonly text: string;
  readonly line: number;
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
  ".svelte-check",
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

const RAW_COLOR_RE =
  /^(?:bg|text|border|ring|outline|fill|stroke|decoration|accent|caret|shadow|from|via|to)-\[(?:#[0-9a-fA-F]{3,8}|(?:rgba?|hsla?|oklch|oklab|lch|lab)\([^)]+\))\](?:\/(?:\d{1,3}|\[[^\]]+\]))?$/;
const RAW_PALETTE_COLOR_RE =
  /^(?:bg|text|border(?:-[trblxy])?|ring(?:-offset)?|outline|fill|stroke|decoration|accent|caret|shadow|divide|placeholder|from|via|to)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|100|200|300|400|500|600|700|800|900|950)(?:\/(?:\d{1,3}|\[[^\]]+\]))?$/;
const RAW_RADIUS_RE = /^rounded(?:-[a-z]{1,2})?-\[[0-9.]+(?:px|rem|em)\]$/;
const RAW_LENGTH_RE =
  /^-?(?:p|px|py|pt|pr|pb|pl|m|mx|my|mt|mr|mb|ml|gap|gap-x|gap-y|space-x|space-y|w|h|min-w|max-w|min-h|max-h|size|text|z)-\[[0-9.]+(?:px|rem|em)?\]$/;
const VISUAL_RESTYLE_RE =
  /^(?:rounded(?:-[a-z0-9-]+)?|shadow(?:-[a-z0-9-]+)?|backdrop-blur(?:-[a-z0-9-]+)?|border(?:-(?:0|2|4|8|t|r|b|l|x|y|solid|dashed|dotted|double|none))?|bg-(?!transparent$)[a-z0-9/-]+)$/;
const CSS_VAR_DECL_RE = /(--[a-zA-Z0-9_-]+)\s*:/g;
const CSS_VAR_REF_RE = /var\(\s*(--[a-zA-Z0-9_-]+)/g;
const TW_VAR_SHORTHAND_RE = /(?:^|[\s:'"`])(?:[a-z0-9_-]+:)*-?[a-z]+(?:-[a-z0-9]+)*-\((--[a-zA-Z0-9_-]+)\)/g;
const UI_IMPORT_RE = /import\s+([^;]+?)\s+from\s+["'](?:[^"']*\/components\/ui\/[^"']*|@context\/ui(?:\/[^"']*)?)["']/g;
const SVELTE_IGNORE_RES = [
  /<!--\s*svelte-ignore\b([\s\S]*?)-->/g,
  /\/\/\s*svelte-ignore\b([^\n]*)/g,
  /\/\*\s*svelte-ignore\b([\s\S]*?)\*\//g,
];
const SVELTE_IGNORE_CODES_RE = /^[ \t]*(?:[a-z][a-z0-9]*[_-][a-z0-9_-]*(?:[ \t]*,[ \t]*|[ \t]+|$))+/;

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
    for (const match of readFileSync(file, "utf8").matchAll(CSS_VAR_DECL_RE)) {
      if (match[1]) tokens.add(match[1]);
    }
  }
  return tokens;
}

// ---- Lightweight Svelte template class & UI-primitive import scanner ----

function addImportClauseNames(clause: string, out: Set<string>): void {
  const clean = clause.replace(/\btype\b/g, "").trim();
  const brace = /\{([^}]+)\}/.exec(clean);
  if (brace?.[1]) {
    for (const part of brace[1].split(",")) {
      const alias =
        part
          .trim()
          .split(/\s+as\s+/i)
          .at(-1)
          ?.trim() ?? "";
      if (/^[A-Z]/.test(alias)) out.add(alias);
    }
  }
  const def = clean
    .replace(/\{[^}]*\}/, "")
    .replace(/,/g, "")
    .trim();
  if (/^[A-Z]/.test(def)) out.add(def);
}

function extractUiPrimitiveImports(source: string): Set<string> {
  const names = new Set<string>();
  for (const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    for (const m of (script[1] ?? "").matchAll(UI_IMPORT_RE)) {
      if (m[1]) addImportClauseNames(m[1], names);
    }
  }
  return names;
}

function advanceQuoted(text: string, start: number, quote: string): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === "\\" && quote !== "`") {
      i++;
      continue;
    }
    if (text[i] === quote) return i;
  }
  return text.length - 1;
}

function skipBalanced(text: string, start: number, open: string, close: string): number {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (ch === '"' || ch === "'" || ch === "`") {
      i = advanceQuoted(text, i, ch);
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return i + 1;
  }
  return text.length;
}

function readOneString(
  expr: string,
  start: number,
  baseOffset: number,
  starts: readonly number[],
): { chunks: ClassChunk[]; next: number } {
  const quote = expr[start] ?? "";
  const chunks: ClassChunk[] = [];
  let buf = "";
  let chunkStart = start + 1;
  let j = start + 1;
  const flush = (): void => {
    if (buf.trim()) chunks.push({ text: buf, line: lineAt(starts, baseOffset + chunkStart) });
    buf = "";
  };
  while (j < expr.length) {
    const c = expr[j] ?? "";
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (quote === "`" && c === "$" && expr[j + 1] === "{") {
      flush();
      j = skipBalanced(expr, j + 1, "{", "}");
      chunkStart = j;
      continue;
    }
    if (c === quote) {
      flush();
      return { chunks, next: j };
    }
    buf += c;
    j++;
  }
  return { chunks, next: j };
}

function extractStringChunks(expr: string, baseOffset: number, starts: readonly number[]): ClassChunk[] {
  const chunks: ClassChunk[] = [];
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (ch !== '"' && ch !== "'" && ch !== "`") continue;
    const res = readOneString(expr, i, baseOffset, starts);
    chunks.push(...res.chunks);
    i = res.next;
  }
  return chunks;
}

function scanTagClassAttr(tagBody: string, tagStart: number, starts: readonly number[]): ClassChunk[] {
  const chunks: ClassChunk[] = [];
  for (const m of tagBody.matchAll(/(?:^|\s)class\s*=\s*/g)) {
    const valPos = m.index + m[0].length;
    const first = tagBody[valPos];
    if (first === '"' || first === "'") {
      const end = tagBody.indexOf(first, valPos + 1);
      if (end <= valPos) continue;
      const cleaned = tagBody.slice(valPos + 1, end).replace(/\{[^}]*\}/g, " ");
      if (cleaned.trim()) chunks.push({ text: cleaned, line: lineAt(starts, tagStart + valPos + 1) });
    } else if (first === "{") {
      const end = skipBalanced(tagBody, valPos, "{", "}");
      const expr = tagBody.slice(valPos + 1, Math.max(valPos + 1, end - 1));
      chunks.push(...extractStringChunks(expr, tagStart + valPos + 1, starts));
    }
  }
  return chunks;
}

function findTagEnd(masked: string, start: number): number {
  for (let j = start; j < masked.length; j++) {
    const ch = masked[j] ?? "";
    if (ch === '"' || ch === "'") j = advanceQuoted(masked, j, ch);
    else if (ch === "{") j = skipBalanced(masked, j, "{", "}") - 1;
    else if (ch === ">") return j;
  }
  return masked.length;
}

// ---- Design token, class utility, and svelte-ignore rules ----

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

function rawValueMessage(token: string, cleanBase: string): string | null {
  if (RAW_PALETTE_COLOR_RE.test(cleanBase)) {
    return `Avoid raw Tailwind palette color \`${token}\`; use a @context/ui-theme semantic token (e.g. text-destructive, bg-muted).`;
  }
  if (cleanBase.startsWith("[")) return null;
  if (!RAW_COLOR_RE.test(cleanBase) && !RAW_RADIUS_RE.test(cleanBase) && !RAW_LENGTH_RE.test(cleanBase)) return null;
  const hint = cleanBase.startsWith("text-[")
    ? "a Tailwind scale step (e.g. text-3xs/text-2xs/text-xs)"
    : "a Tailwind scale step or @context/ui-theme token";
  return `Avoid raw arbitrary value \`${token}\`; use ${hint}.`;
}

function lintClassList(ctx: Ctx, tagName: string, isPrimitive: boolean, chunk: ClassChunk): void {
  for (const token of chunk.text.split(/\s+/)) {
    const base = stripVariants(token);
    if (!base) continue;
    if (base.length >= 2 && (base.startsWith("!") || base.endsWith("!"))) {
      pushFinding(ctx, {
        line: chunk.line,
        rule: "design/no-important",
        subject: `${tagName}:${token}`,
        message: `Avoid important modifier \`${token}\`; resolve specificity or add a primitive variant instead.`,
      });
    }
    const cleanBase = base.replace(/^!|!$/g, "");
    const rawMsg = rawValueMessage(token, cleanBase);
    if (rawMsg) {
      pushFinding(ctx, {
        line: chunk.line,
        rule: "design/no-raw-values",
        subject: `${tagName}:${cleanBase}`,
        message: rawMsg,
      });
    }
    if (isPrimitive && VISUAL_RESTYLE_RE.test(cleanBase)) {
      pushFinding(ctx, {
        line: chunk.line,
        rule: "design/layout-only-class",
        subject: `${tagName}:${cleanBase}`,
        message: `Avoid visual restyle \`${token}\` on primitive <${tagName}>; pass layout classes only or add a variant.`,
      });
    }
  }
}

function lintTokenRefs(ctx: Ctx, knownTokens: ReadonlySet<string>): void {
  const masked = maskBlockComments(maskHtmlComments(ctx.source));
  for (const re of [CSS_VAR_REF_RE, TW_VAR_SHORTHAND_RE]) {
    for (const m of masked.matchAll(re)) {
      const token = m[1];
      if (!token || knownTokens.has(token) || token.startsWith("--tw-")) continue;
      pushFinding(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "design/known-tokens",
        subject: token,
        message: `Unknown CSS custom property \`${token}\` (not declared in @context/ui-theme or app stylesheets).`,
      });
    }
  }
}

function lintSvelteIgnoreReason(ctx: Ctx): void {
  for (const re of SVELTE_IGNORE_RES) {
    for (const m of ctx.source.matchAll(re)) {
      const body = m[1] ?? "";
      const matched = SVELTE_IGNORE_CODES_RE.exec(body)?.[0] ?? "";
      const reason = body
        .slice(matched.length)
        .trim()
        .replace(/^(?:--|—|:|-)\s*/, "")
        .replace(/^\(([\s\S]*)\)$/, "$1")
        .trim();
      if (/[a-zA-Z0-9]/.test(reason)) continue;
      const codes = matched
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .join(",");
      const sample = codes ? codes.replaceAll(",", ", ") : "a11y_...";
      pushFinding(ctx, {
        line: lineAt(ctx.starts, m.index),
        rule: "design/svelte-ignore-reason",
        subject: codes || "svelte-ignore",
        message: `Add a brief parenthetical reason to \`svelte-ignore\` (e.g. \`<!-- svelte-ignore ${sample} (reason) -->\`).`,
      });
    }
  }
}

function lintSvelteClasses(ctx: Ctx): void {
  const primitives = extractUiPrimitiveImports(ctx.source);
  const masked = ctx.view("markup");
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== "<") continue;
    const tagMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)\b/.exec(masked.slice(i));
    if (!tagMatch?.[1]) continue;
    const bodyStart = i + tagMatch[0].length;
    const end = findTagEnd(masked, bodyStart);
    const isPrimitive = primitives.has(tagMatch[1]);
    for (const chunk of scanTagClassAttr(masked.slice(bodyStart, end), bodyStart, ctx.starts)) {
      lintClassList(ctx, tagMatch[1], isPrimitive, chunk);
    }
    i = end;
  }
}

function lintCodeDesign(ctx: Ctx): void {
  lintCodeStringCopyPunctuation(ctx);
  if (ctx.file.endsWith(".swift")) lintSwiftHardcodedCopy(ctx);
  if (ctx.file.endsWith(".ts")) runRegexRules(ctx, NON_PASSIVE_RULE);
}

/** Lint a `.svelte`, `.css`, `copy/catalog.toml`, or UI `.ts`/`.swift`/`.rs` file against design & web rules. */
export function lintDesignFile(file: string, source: string, knownTokens: ReadonlySet<string>): DesignProblem[] {
  const ctx = createScanContext<DesignRule>(file, source, "design");
  if (file === "copy/catalog.toml" || file.endsWith("/copy/catalog.toml")) {
    lintCatalogToml(ctx);
    return ctx.out;
  }
  if (/\.(?:ts|swift|rs)$/.test(file)) {
    lintCodeDesign(ctx);
    return ctx.out;
  }
  lintTokenRefs(ctx, knownTokens);
  if (file.endsWith(".css")) {
    for (const m of ctx.view("css").matchAll(/@apply\s+([^;]+);/g)) {
      lintClassList(ctx, "@apply", false, { text: m[1] ?? "", line: lineAt(ctx.starts, m.index) });
    }
    lintCssBlockRules(ctx, source, 0);
    return ctx.out;
  }
  if (file.endsWith(".svelte")) {
    lintSvelteCopyAndWeb(ctx);
    lintSvelteIgnoreReason(ctx);
    lintSvelteClasses(ctx);
  }
  return ctx.out;
}
