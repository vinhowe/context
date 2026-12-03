/** Pure single-line Vim motion, char-find, text-object, and insert-delete helpers. */

export type FindKind = "f" | "F" | "t" | "T";
export type WordObjectKind = "iw" | "aw" | "iW" | "aW";

export interface CharFind {
  readonly kind: FindKind;
  readonly ch: string;
}

export interface TextRange {
  readonly from: number;
  readonly to: number;
}

type CharClass = 0 | 1 | 2;

const WORD_CHAR_RE = /[A-Za-z0-9_]/;
const SPACE_RE = /\s/;

function charClass(ch: string, bigWord: boolean): CharClass {
  if (SPACE_RE.test(ch)) return 0;
  if (bigWord || WORD_CHAR_RE.test(ch)) return 1;
  return 2;
}

export function clampNormalCursor(pos: number, len: number): number {
  if (len <= 0) return 0;
  return Math.max(0, Math.min(len - 1, pos));
}

export function clampInsertCaret(pos: number, len: number): number {
  return Math.max(0, Math.min(len, pos));
}

function findFirstNonBlank(text: string): number {
  let i = 0;
  while (i < text.length && SPACE_RE.test(text.charAt(i))) i += 1;
  return clampNormalCursor(i, text.length);
}

function stepWordForwardOnce(text: string, start: number, bigWord: boolean, stopAtEnd: boolean): number {
  const len = text.length;
  if (start >= len) return len;
  let i = start;
  const startClass = charClass(text.charAt(i), bigWord);
  if (startClass !== 0) {
    while (i < len && charClass(text.charAt(i), bigWord) === startClass) i += 1;
    if (stopAtEnd) return i;
  }
  while (i < len && charClass(text.charAt(i), bigWord) === 0) i += 1;
  return i;
}

/** `w` / `W` motion; when `forChange` is true, last word stops before trailing whitespace (Vim `cw`). */
function findNextWordStart(
  text: string,
  pos: number,
  opts: { bigWord: boolean; count: number; forChange?: boolean },
): number {
  let cur = Math.max(0, Math.min(text.length, pos));
  for (let n = 0; n < opts.count; n += 1) {
    const isLast = n === opts.count - 1;
    const stopAtEnd = Boolean(
      opts.forChange && isLast && cur < text.length && charClass(text.charAt(cur), opts.bigWord) !== 0,
    );
    cur = stepWordForwardOnce(text, cur, opts.bigWord, stopAtEnd);
  }
  return cur;
}

function stepWordBackwardOnce(text: string, start: number, bigWord: boolean): number {
  if (start <= 0) return 0;
  let i = Math.min(start - 1, text.length - 1);
  while (i > 0 && charClass(text.charAt(i), bigWord) === 0) i -= 1;
  const cls = charClass(text.charAt(i), bigWord);
  while (i > 0 && charClass(text.charAt(i - 1), bigWord) === cls) i -= 1;
  return i;
}

/** `b` / `B` motion. */
function findPrevWordStart(text: string, pos: number, bigWord: boolean, count: number): number {
  let cur = clampNormalCursor(pos, text.length);
  for (let n = 0; n < count; n += 1) {
    cur = stepWordBackwardOnce(text, cur, bigWord);
  }
  return cur;
}

function stepWordEndOnce(text: string, start: number, bigWord: boolean): number {
  const len = text.length;
  if (len === 0) return 0;
  let i = Math.min(start + 1, len - 1);
  while (i < len - 1 && charClass(text.charAt(i), bigWord) === 0) i += 1;
  const cls = charClass(text.charAt(i), bigWord);
  while (i < len - 1 && charClass(text.charAt(i + 1), bigWord) === cls) i += 1;
  return i;
}

/** `e` / `E` motion (returns inclusive end char index). */
function findWordEnd(text: string, pos: number, bigWord: boolean, count: number): number {
  let cur = clampNormalCursor(pos, text.length);
  for (let n = 0; n < count; n += 1) {
    cur = stepWordEndOnce(text, cur, bigWord);
  }
  return cur;
}

function reverseFindKind(kind: FindKind): FindKind {
  if (kind === "f") return "F";
  if (kind === "F") return "f";
  return kind === "t" ? "T" : "t";
}

function scanNthChar(text: string, opts: { start: number; step: 1 | -1; ch: string; count: number }): number {
  let remaining = opts.count;
  for (let i = opts.start; i >= 0 && i < text.length; i += opts.step) {
    if (text.charAt(i) !== opts.ch) continue;
    remaining -= 1;
    if (remaining <= 0) return i;
  }
  return -1;
}

/** `f`/`F`/`t`/`T` character find on a single line; returns `null` when not found. */
export function findCharOnLine(text: string, pos: number, find: CharFind, count: number): number | null {
  const step: 1 | -1 = find.kind === "f" || find.kind === "t" ? 1 : -1;
  const isTill = find.kind === "t" || find.kind === "T";
  let start = pos + step;
  if (isTill && text.charAt(start) === find.ch) start += step;
  const found = scanNthChar(text, { start, step, ch: find.ch, count });
  if (found === -1) return null;
  return isTill ? found - step : found;
}

function expandSameClass(text: string, cur: number, bigWord: boolean): { from: number; to: number; cls: CharClass } {
  const cls = charClass(text.charAt(cur), bigWord);
  let from = cur;
  let to = cur + 1;
  while (from > 0 && charClass(text.charAt(from - 1), bigWord) === cls) from -= 1;
  while (to < text.length && charClass(text.charAt(to), bigWord) === cls) to += 1;
  return { from, to, cls };
}

function expandAroundWhitespace(text: string, range: TextRange, bigWord: boolean): TextRange {
  let { from, to } = range;
  if (to < text.length && charClass(text.charAt(to), bigWord) === 0) {
    while (to < text.length && charClass(text.charAt(to), bigWord) === 0) to += 1;
    return { from, to };
  }
  while (from > 0 && charClass(text.charAt(from - 1), bigWord) === 0) from -= 1;
  return { from, to };
}

/** `iw` / `aw` / `iW` / `aW` word text object bounds `[from, to)` around `pos`. */
export function resolveWordTextObject(text: string, pos: number, kind: WordObjectKind): TextRange | null {
  if (text.length === 0) return null;
  const bigWord = kind === "iW" || kind === "aW";
  const around = kind === "aw" || kind === "aW";
  const span = expandSameClass(text, clampNormalCursor(pos, text.length), bigWord);
  if (!around) return { from: span.from, to: span.to };
  if (span.cls === 0) {
    let to = span.to;
    while (to < text.length && charClass(text.charAt(to), bigWord) !== 0) to += 1;
    return { from: span.from, to };
  }
  return expandAroundWhitespace(text, span, bigWord);
}

/** Insert-mode `Ctrl-w`: delete previous word before caret. */
export function deletePrevWord(text: string, caret: number): { text: string; caret: number } {
  const end = clampInsertCaret(caret, text.length);
  let start = end;
  while (start > 0 && charClass(text.charAt(start - 1), false) === 0) start -= 1;
  if (start > 0) {
    const cls = charClass(text.charAt(start - 1), false);
    while (start > 0 && charClass(text.charAt(start - 1), false) === cls) start -= 1;
  }
  return { text: text.slice(0, start) + text.slice(end), caret: start };
}

/** Insert-mode `Ctrl-u`: delete from start of line to caret. */
export function deleteToLineStart(text: string, caret: number): { text: string; caret: number } {
  const end = clampInsertCaret(caret, text.length);
  return { text: text.slice(end), caret: 0 };
}

export function toggleCharCase(ch: string): string {
  const upper = ch.toUpperCase();
  const lower = ch.toLowerCase();
  if (ch === upper && ch !== lower) return lower;
  if (ch === lower && ch !== upper) return upper;
  return ch;
}

export interface MotionResult {
  readonly target: number;
  readonly inclusive: boolean;
  readonly lastFind?: CharFind;
}

export interface MotionQuery {
  readonly text: string;
  readonly cursor: number;
  readonly count: number;
  readonly forChange: boolean;
}

type MotionFn = (q: MotionQuery) => MotionResult;

const SIMPLE_MOTIONS = new Map<string, MotionFn>([
  ["h", (q) => ({ target: Math.max(0, q.cursor - q.count), inclusive: false })],
  ["ArrowLeft", (q) => ({ target: Math.max(0, q.cursor - q.count), inclusive: false })],
  ["l", (q) => ({ target: Math.min(q.text.length, q.cursor + q.count), inclusive: false })],
  ["ArrowRight", (q) => ({ target: Math.min(q.text.length, q.cursor + q.count), inclusive: false })],
  ["0", () => ({ target: 0, inclusive: false })],
  ["Home", () => ({ target: 0, inclusive: false })],
  ["^", (q) => ({ target: findFirstNonBlank(q.text), inclusive: false })],
  ["$", (q) => ({ target: Math.max(0, q.text.length - 1), inclusive: true })],
  ["End", (q) => ({ target: Math.max(0, q.text.length - 1), inclusive: true })],
  [
    "w",
    (q) => ({
      target: findNextWordStart(q.text, q.cursor, { bigWord: false, count: q.count, forChange: q.forChange }),
      inclusive: false,
    }),
  ],
  [
    "W",
    (q) => ({
      target: findNextWordStart(q.text, q.cursor, { bigWord: true, count: q.count, forChange: q.forChange }),
      inclusive: false,
    }),
  ],
  ["b", (q) => ({ target: findPrevWordStart(q.text, q.cursor, false, q.count), inclusive: false })],
  ["B", (q) => ({ target: findPrevWordStart(q.text, q.cursor, true, q.count), inclusive: false })],
  ["e", (q) => ({ target: findWordEnd(q.text, q.cursor, false, q.count), inclusive: true })],
  ["E", (q) => ({ target: findWordEnd(q.text, q.cursor, true, q.count), inclusive: true })],
]);

/** Resolve a single-key motion or `;`/`,` repeat find against `(text, cursor)`. */
export function resolveInlineMotion(key: string, query: MotionQuery, lastFind: CharFind | null): MotionResult | null {
  const simple = SIMPLE_MOTIONS.get(key);
  if (simple) return simple(query);
  if ((key !== ";" && key !== ",") || !lastFind) return null;
  const find: CharFind = key === ";" ? lastFind : { kind: reverseFindKind(lastFind.kind), ch: lastFind.ch };
  const target = findCharOnLine(query.text, query.cursor, find, query.count);
  return target === null ? null : { target, inclusive: true };
}
