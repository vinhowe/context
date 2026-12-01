// Lightweight zero-dependency Svelte template and script scanner for design-system linting.

export interface ClassChunk {
  readonly text: string;
  readonly line: number;
}

export interface ElementClassSite {
  readonly tagName: string;
  readonly chunks: readonly ClassChunk[];
}

const UI_IMPORT_RE = /import\s+([^;]+?)\s+from\s+["'](?:[^"']*\/components\/ui\/[^"']*|@context\/ui(?:\/[^"']*)?)["']/g;
const SCRIPT_BLOCK_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;

/** Return 0-based byte offsets of each line start for fast offset -> 1-based line lookup. */
export function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) starts.push(i + 1);
  }
  return starts;
}

export function lineAt(starts: readonly number[], offset: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] ?? 0) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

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

/** Extract component names imported from `.../components/ui/...` inside a Svelte `<script>` block. */
export function extractUiPrimitiveImports(source: string): Set<string> {
  const names = new Set<string>();
  for (const script of source.matchAll(SCRIPT_BLOCK_RE)) {
    for (const m of (script[1] ?? "").matchAll(UI_IMPORT_RE)) {
      if (m[1]) addImportClauseNames(m[1], names);
    }
  }
  return names;
}

function advanceQuoted(text: string, start: number, quote: string): number {
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i];
    if (ch === "\\" && quote !== "`") {
      i++;
      continue;
    }
    if (ch === quote) return i;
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

/** Extract string literals inside a JS expression (e.g. `cn("a b", ok && "c")`). */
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

export function maskTemplateNonMarkup(source: string): string {
  const blank = (m: string) => m.replace(/[^\n]/g, " ");
  return source
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blank)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, blank);
}

function scanTagClassAttr(tagBody: string, tagStart: number, starts: readonly number[]): ClassChunk[] {
  const chunks: ClassChunk[] = [];
  const attrRe = /(?:^|\s)class\s*=\s*/g;
  for (const m of tagBody.matchAll(attrRe)) {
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

/** Extract every element/component opening tag and its `class` literal chunks from a Svelte template. */
export function scanElementClasses(source: string): ElementClassSite[] {
  const masked = maskTemplateNonMarkup(source);
  const starts = buildLineStarts(source);
  const sites: ElementClassSite[] = [];
  for (let i = 0; i < masked.length; i++) {
    if (masked[i] !== "<") continue;
    const tagMatch = /^<([A-Za-z][A-Za-z0-9_.:-]*)\b/.exec(masked.slice(i));
    if (!tagMatch?.[1]) continue;
    const bodyStart = i + tagMatch[0].length;
    const end = findTagEnd(masked, bodyStart);
    const chunks = scanTagClassAttr(masked.slice(bodyStart, end), bodyStart, starts);
    if (chunks.length > 0) sites.push({ tagName: tagMatch[1], chunks });
    i = end;
  }
  return sites;
}
