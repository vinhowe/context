// Pure LaTeX math scanner ($...$ inline, $$...$$ display) and cached KaTeX renderer.
// Skips fenced code blocks, inline code spans, escaped \$, and currency like "$5 and $10".
import katex from "katex";

export interface MathSpan {
  readonly from: number;
  readonly to: number;
  readonly latex: string;
  readonly display: boolean;
}

export interface MathPlaceholder {
  readonly token: string;
  readonly latex: string;
  readonly display: boolean;
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;

function findLineEnd(text: string, pos: number): number {
  const nl = text.indexOf("\n", pos);
  return nl < 0 ? text.length : nl;
}

function matchFenceOpen(line: string): { char: string; len: number } | null {
  const m = FENCE_OPEN.exec(line);
  if (!m?.[1]) return null;
  const marker = m[1];
  const info = m[2] ?? "";
  if (marker.startsWith("`") && info.includes("`")) return null;
  return { char: marker[0] ?? "`", len: marker.length };
}

function isFenceClose(line: string, char: string, len: number): boolean {
  const trimmed = line.replace(/^ {0,3}/, "").replace(/[ \t\r]+$/, "");
  if (trimmed.length < len) return false;
  for (const ch of trimmed) {
    if (ch !== char) return false;
  }
  return true;
}

/** If `lineStart` opens a CommonMark fenced code block, return the index after its closing line. */
function skipFencedBlock(text: string, lineStart: number): number {
  const firstEnd = findLineEnd(text, lineStart);
  const fence = matchFenceOpen(text.slice(lineStart, firstEnd));
  if (!fence) return -1;
  let pos = firstEnd < text.length ? firstEnd + 1 : text.length;
  while (pos < text.length) {
    const end = findLineEnd(text, pos);
    const next = end < text.length ? end + 1 : text.length;
    if (isFenceClose(text.slice(pos, end), fence.char, fence.len)) return next;
    pos = next;
  }
  return text.length;
}

/** Skip past an inline code span starting at a backtick run; unmatched runs skip only themselves. */
function skipInlineCode(text: string, start: number): number {
  let ticks = 0;
  while (text[start + ticks] === "`") ticks++;
  let pos = start + ticks;
  while (pos < text.length) {
    if (text[pos] !== "`") {
      pos++;
      continue;
    }
    let run = 0;
    while (text[pos + run] === "`") run++;
    if (run === ticks) return pos + run;
    pos += run;
  }
  return start + ticks;
}

/** Scan `$$...$$` display math starting at `start`. */
function scanDisplayMath(text: string, start: number): MathSpan | null {
  let j = start + 2;
  while (j < text.length) {
    if (text[j] === "\\") {
      j += 2;
      continue;
    }
    if (text[j] === "$" && text[j + 1] === "$") {
      const latex = text.slice(start + 2, j).trim();
      return latex.length > 0 ? { from: start, to: j + 2, latex, display: true } : null;
    }
    j++;
  }
  return null;
}

/** True when a newline at `pos` begins a blank line (only optional spaces/tabs before the next newline). */
function isBlankLineBreak(text: string, pos: number): boolean {
  let k = pos + 1;
  while (k < text.length && (text[k] === " " || text[k] === "\t" || text[k] === "\r")) k++;
  return text[k] === "\n";
}

function isValidInlineClose(text: string, closePos: number, openPos: number): boolean {
  if (closePos <= openPos + 1) return false;
  const prev = text[closePos - 1] ?? "";
  const next = text[closePos + 1] ?? "";
  if (/\s/.test(prev)) return false;
  if (/[0-9$]/.test(next)) return false;
  return true;
}

/** Scan `$...$` inline math starting at `start` (caller guarantees `text[start + 1] !== "$"`). */
function scanInlineMath(text: string, start: number): MathSpan | null {
  const afterOpen = text[start + 1];
  if (afterOpen === undefined || /\s/.test(afterOpen)) return null;
  let j = start + 1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === "\\") {
      j += 2;
      continue;
    }
    if (ch === "\n" && isBlankLineBreak(text, j)) return null;
    if (ch === "$") {
      if (!isValidInlineClose(text, j, start)) return null;
      return { from: start, to: j + 1, latex: text.slice(start + 1, j), display: false };
    }
    j++;
  }
  return null;
}

function scanDollar(text: string, start: number, spans: MathSpan[]): number {
  const isDisplay = text[start + 1] === "$";
  const span = isDisplay ? scanDisplayMath(text, start) : scanInlineMath(text, start);
  if (span) {
    spans.push(span);
    return span.to;
  }
  return start + (isDisplay ? 2 : 1);
}

function scanAt(text: string, i: number, spans: MathSpan[]): number {
  if (i === 0 || text[i - 1] === "\n") {
    const fencedEnd = skipFencedBlock(text, i);
    if (fencedEnd >= 0) return fencedEnd;
  }
  const ch = text[i];
  if (ch === "`") return skipInlineCode(text, i);
  if (ch === "\\") return i + 2;
  if (ch === "$") return scanDollar(text, i, spans);
  return i + 1;
}

/** Find all `$...$` inline and `$$...$$` display math spans in markdown text. */
export function findMathSpans(text: string): MathSpan[] {
  if (!text.includes("$")) return [];
  const spans: MathSpan[] = [];
  for (let i = 0; i < text.length;) i = scanAt(text, i, spans);
  return spans;
}

function skipFenceAt(text: string, i: number): number {
  return i === 0 || text[i - 1] === "\n" ? skipFencedBlock(text, i) : -1;
}

function stepBeforeHead(text: string, i: number, head: number): { next: number; abort?: true; openAt?: number } {
  const fencedEnd = skipFenceAt(text, i);
  if (fencedEnd >= 0) return head < fencedEnd ? { next: fencedEnd, abort: true } : { next: fencedEnd };
  const ch = text[i];
  if (ch === "`") {
    const end = skipInlineCode(text, i);
    return head < end ? { next: end, abort: true } : { next: end };
  }
  if (ch === "\\") return { next: i + 2 };
  if (ch === "$" && text[i + 1] === "$") {
    const closed = scanDisplayMath(text, i);
    return closed ? { next: closed.to } : { next: i + 2, openAt: i };
  }
  return { next: i + 1 };
}

/**
 * Find an unclosed `$$...` display math block containing `head`, so live preview can render as
 * the user types before closing `$$`. Returns null if `head` is inside code or no open `$$` exists.
 */
export function findUnclosedDisplayMath(text: string, head: number): MathSpan | null {
  if (!text.includes("$$")) return null;
  let openStart = -1;
  for (let i = 0; i < text.length && i <= head;) {
    const step = stepBeforeHead(text, i, head);
    if (step.abort) return null;
    if (step.openAt !== undefined) {
      openStart = step.openAt;
      break;
    }
    i = step.next;
  }
  if (openStart < 0 || head < openStart + 2) return null;
  const end = Math.max(head, findLineEnd(text, head));
  const latex = text.slice(openStart + 2, end).trim();
  return latex.length > 0 ? { from: openStart, to: end, latex, display: true } : null;
}

const katexCache = new Map<string, string>();
const MAX_KATEX_CACHE = 1000;

/** Render LaTeX to HTML via KaTeX, cached in a bounded LRU map. */
export function renderKatex(latex: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}\0${latex}`;
  const cached = katexCache.get(key);
  if (cached !== undefined) {
    katexCache.delete(key);
    katexCache.set(key, cached);
    return cached;
  }
  const rendered = katex.renderToString(latex, {
    displayMode,
    throwOnError: false,
    strict: false,
    output: "html",
  });
  if (katexCache.size >= MAX_KATEX_CACHE) {
    const oldest = katexCache.keys().next().value;
    if (oldest !== undefined) katexCache.delete(oldest);
  }
  katexCache.set(key, rendered);
  return rendered;
}

/**
 * Replace math spans with collision-free alphanumeric placeholders before passing markdown to
 * `marked`, so underscores and backslashes inside LaTeX are never mangled as markdown syntax.
 */
export function extractMathPlaceholders(markdown: string): {
  readonly text: string;
  readonly tokens: readonly MathPlaceholder[];
} {
  const spans = findMathSpans(markdown);
  if (spans.length === 0) return { text: markdown, tokens: [] };
  let prefix = "KATEXPH";
  while (markdown.includes(prefix)) prefix += "X";
  const parts: string[] = [];
  const tokens: MathPlaceholder[] = [];
  let cursor = 0;
  for (const [idx, span] of spans.entries()) {
    parts.push(markdown.slice(cursor, span.from));
    const token = `${prefix}${idx}END`;
    parts.push(token);
    tokens.push({ token, latex: span.latex, display: span.display });
    cursor = span.to;
  }
  parts.push(markdown.slice(cursor));
  return { text: parts.join(""), tokens };
}

/** Restore placeholders emitted by `extractMathPlaceholders` with rendered KaTeX HTML. */
export function restoreMathPlaceholders(html: string, tokens: readonly MathPlaceholder[]): string {
  if (tokens.length === 0) return html;
  let out = html;
  for (const item of tokens) {
    out = out.replace(item.token, () => renderKatex(item.latex, item.display));
  }
  return out;
}
