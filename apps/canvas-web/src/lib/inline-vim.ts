/** Pure single-line Vim state machine for lightweight canvas title/label editing. */
import {
  type CharFind,
  clampInsertCaret,
  clampNormalCursor,
  deletePrevWord,
  deleteToLineStart,
  findCharOnLine,
  type FindKind,
  type MotionResult,
  resolveInlineMotion,
  resolveWordTextObject,
  type TextRange,
  toggleCharCase,
  type WordObjectKind,
} from "./inline-vim-motions.ts";
import type { VimSubMode } from "./live-preview.ts";

type InlineVimMode = "insert" | "normal" | "visual" | "replace";
type InlineVimOperator = "d" | "c" | "y";
type InlineVimPrefix = FindKind | "r" | "i" | "a";

interface UndoEntry {
  readonly text: string;
  readonly cursor: number;
}

export interface InlineVimState {
  readonly mode: InlineVimMode;
  readonly text: string;
  readonly cursor: number;
  readonly visualAnchor: number | null;
  readonly count: string;
  readonly operator: InlineVimOperator | null;
  readonly pendingPrefix: InlineVimPrefix | null;
  readonly lastFind: CharFind | null;
  readonly register: string;
  readonly insertSnapshot: UndoEntry | null;
  readonly undoStack: readonly UndoEntry[];
  readonly redoStack: readonly UndoEntry[];
}

export interface InlineVimKeyEvent {
  readonly key: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly altKey?: boolean;
  readonly isComposing?: boolean;
}

export type InlineVimOutcome =
  | { readonly kind: "pass"; readonly state: InlineVimState }
  | { readonly kind: "handled"; readonly state: InlineVimState }
  | { readonly kind: "commit"; readonly text: string }
  | { readonly kind: "cancel" };

export interface InlineVimSelection {
  readonly start: number;
  readonly end: number;
  readonly direction: "forward" | "backward";
}

const MAX_UNDO = 64;
const MAX_COUNT = 999;
const FIND_KEYS = new Set<FindKind>(["f", "F", "t", "T"]);
const VISUAL_PREFIX_KEYS = new Set<InlineVimPrefix>(["f", "F", "t", "T", "i", "a"]);
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

export function createInlineVimState(initialText: string, mode: InlineVimMode = "insert"): InlineVimState {
  const cursor = mode === "insert" ? initialText.length : clampNormalCursor(0, initialText.length);
  return {
    mode,
    text: initialText,
    cursor,
    visualAnchor: null,
    count: "",
    operator: null,
    pendingPrefix: null,
    lastFind: null,
    register: "",
    insertSnapshot:
      mode === "insert"
        ? { text: initialText, cursor: clampNormalCursor(initialText.length - 1, initialText.length) }
        : null,
    undoStack: [],
    redoStack: [],
  };
}

export function vimSubModeForInlineState(state: InlineVimState): VimSubMode {
  return state.pendingPrefix === "r" ? "replace" : state.mode;
}

export function selectionForInlineVim(state: InlineVimState): InlineVimSelection {
  const len = state.text.length;
  if (state.mode === "insert") {
    const pos = clampInsertCaret(state.cursor, len);
    return { start: pos, end: pos, direction: "forward" };
  }
  if (state.mode === "visual" && state.visualAnchor !== null && len > 0) {
    const a = clampNormalCursor(state.visualAnchor, len);
    const b = clampNormalCursor(state.cursor, len);
    return a <= b
      ? { start: a, end: Math.min(len, b + 1), direction: "forward" }
      : { start: b, end: Math.min(len, a + 1), direction: "backward" };
  }
  if (len === 0) return { start: 0, end: 0, direction: "forward" };
  const cur = clampNormalCursor(state.cursor, len);
  return { start: cur, end: Math.min(len, cur + 1), direction: "forward" };
}

/** Sync native insert-mode input value + caret into Vim state without disturbing undo history. */
export function syncInsertState(state: InlineVimState, text: string, caretEnd: number): InlineVimState {
  if (state.mode !== "insert") return state;
  return { ...state, text, cursor: clampInsertCaret(caretEnd, text.length) };
}

/** Sync mouse click/drag inside the input while in normal or visual mode. */
export function syncPointerSelection(state: InlineVimState, start: number, end: number): InlineVimState {
  if (state.mode === "insert" || state.mode === "replace") {
    return { ...state, cursor: clampInsertCaret(end, state.text.length) };
  }
  const len = state.text.length;
  if (len === 0) return clearPending({ ...state, mode: "normal", cursor: 0, visualAnchor: null });
  if (end - start > 1) {
    return clearPending({
      ...state,
      mode: "visual",
      visualAnchor: clampNormalCursor(start, len),
      cursor: clampNormalCursor(end - 1, len),
    });
  }
  return clearPending({ ...state, mode: "normal", cursor: clampNormalCursor(start, len), visualAnchor: null });
}

function isEscapeKey(ev: InlineVimKeyEvent): boolean {
  return ev.key === "Escape" || (Boolean(ev.ctrlKey) && ev.key === "[");
}

function isPlainKey(ev: InlineVimKeyEvent): boolean {
  return !ev.ctrlKey && !ev.metaKey && !ev.altKey;
}

function isCountDigit(count: string, key: string): boolean {
  return /^[0-9]$/.test(key) && (key !== "0" || count !== "");
}

function parseCount(count: string): number {
  return count === "" ? 1 : Math.min(Number(count), MAX_COUNT);
}

function clearPending(state: InlineVimState): InlineVimState {
  return { ...state, count: "", operator: null, pendingPrefix: null };
}

function pushUndo(state: InlineVimState, entry?: UndoEntry): InlineVimState {
  const snap = entry ?? { text: state.text, cursor: clampNormalCursor(state.cursor, state.text.length) };
  const top = state.undoStack[state.undoStack.length - 1];
  if (top && top.text === snap.text && top.cursor === snap.cursor) return state;
  return { ...state, undoStack: [...state.undoStack, snap].slice(-MAX_UNDO), redoStack: [] };
}

function enterInsert(state: InlineVimState, caret: number): InlineVimState {
  return clearPending({
    ...state,
    mode: "insert",
    cursor: clampInsertCaret(caret, state.text.length),
    visualAnchor: null,
    insertSnapshot: { text: state.text, cursor: clampNormalCursor(state.cursor, state.text.length) },
  });
}

function exitInsertToNormal(state: InlineVimState, caretForNormal: number): InlineVimState {
  const withUndo =
    state.insertSnapshot && state.insertSnapshot.text !== state.text ? pushUndo(state, state.insertSnapshot) : state;
  return clearPending({
    ...withUndo,
    mode: "normal",
    cursor: clampNormalCursor(caretForNormal, withUndo.text.length),
    visualAnchor: null,
    insertSnapshot: null,
  });
}

function applyRangeEdit(state: InlineVimState, range: TextRange, op: InlineVimOperator): InlineVimState {
  const from = Math.max(0, Math.min(state.text.length, range.from));
  const to = Math.max(from, Math.min(state.text.length, range.to));
  const slice = state.text.slice(from, to);
  if (op === "y") {
    return clearPending({
      ...state,
      mode: "normal",
      cursor: clampNormalCursor(from, state.text.length),
      visualAnchor: null,
      register: slice,
    });
  }
  const base = pushUndo(state);
  const nextText = base.text.slice(0, from) + base.text.slice(to);
  const nextState: InlineVimState = { ...clearPending(base), text: nextText, register: slice, visualAnchor: null };
  return op === "c"
    ? { ...nextState, mode: "insert", cursor: from, insertSnapshot: null }
    : { ...nextState, mode: "normal", cursor: clampNormalCursor(from, nextText.length) };
}

function motionToRange(cur: number, motion: MotionResult, len: number): TextRange {
  if (motion.target >= cur) {
    const end = motion.inclusive ? Math.min(len, motion.target + 1) : Math.min(len, motion.target);
    return { from: cur, to: end };
  }
  return { from: Math.max(0, motion.target), to: Math.min(len, cur) };
}

function applyMotion(state: InlineVimState, motion: MotionResult): InlineVimState {
  const nextBase = motion.lastFind ? { ...state, lastFind: motion.lastFind } : state;
  if (nextBase.operator) {
    return applyRangeEdit(nextBase, motionToRange(nextBase.cursor, motion, nextBase.text.length), nextBase.operator);
  }
  return clearPending({ ...nextBase, cursor: clampNormalCursor(motion.target, nextBase.text.length) });
}

function stepReplaceSingle(state: InlineVimState, ch: string): InlineVimOutcome {
  const count = parseCount(state.count);
  const { text, cursor } = state;
  if (text.length === 0 || cursor + count > text.length) return { kind: "handled", state: clearPending(state) };
  const base = pushUndo(state);
  const nextText = base.text.slice(0, cursor) + ch.repeat(count) + base.text.slice(cursor + count);
  return { kind: "handled", state: clearPending({ ...base, text: nextText, cursor: cursor + count - 1 }) };
}

function stepTextObject(state: InlineVimState, prefix: "i" | "a", key: string): InlineVimOutcome {
  if (key !== "w" && key !== "W") return { kind: "handled", state: clearPending(state) };
  const kind: WordObjectKind = `${prefix}${key}`;
  const range = resolveWordTextObject(state.text, state.cursor, kind);
  if (!range) return { kind: "handled", state: clearPending(state) };
  if (state.mode === "visual") {
    return {
      kind: "handled",
      state: clearPending({ ...state, visualAnchor: range.from, cursor: Math.max(range.from, range.to - 1) }),
    };
  }
  return state.operator
    ? { kind: "handled", state: applyRangeEdit(state, range, state.operator) }
    : { kind: "handled", state: clearPending(state) };
}

function stepPendingPrefix(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  const prefix = state.pendingPrefix;
  if (!prefix || isEscapeKey(ev) || !isPlainKey(ev) || ev.key.length !== 1) {
    return { kind: "handled", state: clearPending(state) };
  }
  if (prefix === "r") return stepReplaceSingle(state, ev.key);
  if (prefix === "i" || prefix === "a") return stepTextObject(state, prefix, ev.key);
  const find: CharFind = { kind: prefix, ch: ev.key };
  const target = findCharOnLine(state.text, state.cursor, find, parseCount(state.count));
  if (target === null) return { kind: "handled", state: clearPending({ ...state, lastFind: find }) };
  return { kind: "handled", state: applyMotion(state, { target, inclusive: true, lastFind: find }) };
}

function stepInsert(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  if (isEscapeKey(ev)) return { kind: "handled", state: exitInsertToNormal(state, Math.max(0, state.cursor - 1)) };
  if (ev.key === "Enter") return { kind: "commit", text: state.text };
  if (!ev.ctrlKey || ev.metaKey || ev.altKey) return { kind: "pass", state };
  if (ev.key === "w") {
    const next = deletePrevWord(state.text, state.cursor);
    return { kind: "handled", state: { ...state, text: next.text, cursor: next.caret } };
  }
  if (ev.key === "u") {
    const next = deleteToLineStart(state.text, state.cursor);
    return { kind: "handled", state: { ...state, text: next.text, cursor: next.caret } };
  }
  if (ev.key === "h" && state.cursor > 0) {
    const nextText = state.text.slice(0, state.cursor - 1) + state.text.slice(state.cursor);
    return { kind: "handled", state: { ...state, text: nextText, cursor: state.cursor - 1 } };
  }
  return { kind: "pass", state };
}

function stepReplaceMode(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  if (isEscapeKey(ev)) return { kind: "handled", state: exitInsertToNormal(state, Math.max(0, state.cursor - 1)) };
  if (ev.key === "Enter") return { kind: "commit", text: state.text };
  if (ev.key === "Backspace") return { kind: "handled", state: { ...state, cursor: Math.max(0, state.cursor - 1) } };
  if (!isPlainKey(ev) || ev.key.length !== 1) return { kind: "handled", state };
  const base = state.insertSnapshot ? state : { ...state, insertSnapshot: { text: state.text, cursor: state.cursor } };
  const cur = clampInsertCaret(base.cursor, base.text.length);
  const nextText =
    cur < base.text.length ? base.text.slice(0, cur) + ev.key + base.text.slice(cur + 1) : base.text + ev.key;
  return { kind: "handled", state: { ...base, text: nextText, cursor: cur + 1 } };
}

function applyUndoEntry(state: InlineVimState, fromRedo: boolean): InlineVimOutcome {
  const source = fromRedo ? state.redoStack : state.undoStack;
  const entry = source[source.length - 1];
  if (!entry) return { kind: "handled", state: clearPending(state) };
  const current: UndoEntry = { text: state.text, cursor: clampNormalCursor(state.cursor, state.text.length) };
  const nextUndo = fromRedo ? [...state.undoStack, current].slice(-MAX_UNDO) : state.undoStack.slice(0, -1);
  const nextRedo = fromRedo ? state.redoStack.slice(0, -1) : [...state.redoStack, current].slice(-MAX_UNDO);
  return {
    kind: "handled",
    state: clearPending({
      ...state,
      text: entry.text,
      cursor: clampNormalCursor(entry.cursor, entry.text.length),
      undoStack: nextUndo,
      redoStack: nextRedo,
    }),
  };
}

function stepPaste(state: InlineVimState, before: boolean): InlineVimOutcome {
  if (state.register.length === 0) return { kind: "handled", state: clearPending(state) };
  const base = pushUndo(state);
  const inserted = base.register.repeat(parseCount(base.count));
  const at = before || base.text.length === 0 ? base.cursor : Math.min(base.text.length, base.cursor + 1);
  const nextText = base.text.slice(0, at) + inserted + base.text.slice(at);
  return {
    kind: "handled",
    state: clearPending({ ...base, text: nextText, cursor: Math.max(0, at + inserted.length - 1) }),
  };
}

function stepToggleCase(state: InlineVimState, from: number, to: number): InlineVimOutcome {
  if (state.text.length === 0 || from >= to) return { kind: "handled", state: clearPending(state) };
  const base = pushUndo(state);
  let flipped = "";
  for (let i = from; i < to; i += 1) flipped += toggleCharCase(base.text.charAt(i));
  const nextText = base.text.slice(0, from) + flipped + base.text.slice(to);
  return {
    kind: "handled",
    state: clearPending({
      ...base,
      mode: "normal",
      text: nextText,
      cursor: clampNormalCursor(to, nextText.length),
      visualAnchor: null,
    }),
  };
}

function stepNormalInsertEntry(state: InlineVimState, key: string): InlineVimOutcome | null {
  const len = state.text.length;
  if (key === "i") return { kind: "handled", state: enterInsert(state, state.cursor) };
  if (key === "a") return { kind: "handled", state: enterInsert(state, len === 0 ? 0 : state.cursor + 1) };
  if (key === "I") return { kind: "handled", state: enterInsert(state, 0) };
  if (key === "A") return { kind: "handled", state: enterInsert(state, len) };
  if (key === "R") {
    return {
      kind: "handled",
      state: clearPending({ ...state, mode: "replace", insertSnapshot: { text: state.text, cursor: state.cursor } }),
    };
  }
  return null;
}

function stepNormalMutators(state: InlineVimState, key: string, count: number): InlineVimOutcome | null {
  const { text, cursor } = state;
  if (key === "x") return { kind: "handled", state: applyRangeEdit(state, { from: cursor, to: cursor + count }, "d") };
  if (key === "X")
    return { kind: "handled", state: applyRangeEdit(state, { from: Math.max(0, cursor - count), to: cursor }, "d") };
  if (key === "s") return { kind: "handled", state: applyRangeEdit(state, { from: cursor, to: cursor + count }, "c") };
  if (key === "S") return { kind: "handled", state: applyRangeEdit(state, { from: 0, to: text.length }, "c") };
  if (key === "D") return { kind: "handled", state: applyRangeEdit(state, { from: cursor, to: text.length }, "d") };
  if (key === "C") return { kind: "handled", state: applyRangeEdit(state, { from: cursor, to: text.length }, "c") };
  if (key === "p" || key === "P") return stepPaste(state, key === "P");
  if (key === "~") return stepToggleCase(state, cursor, Math.min(text.length, cursor + count));
  return null;
}

function isFindKey(key: string): key is FindKind {
  return FIND_KEYS.has(key as FindKind);
}

function isVisualPrefixKey(key: string): key is InlineVimPrefix {
  return VISUAL_PREFIX_KEYS.has(key as InlineVimPrefix);
}

function isRedoKey(ev: InlineVimKeyEvent): boolean {
  return Boolean(ev.ctrlKey) && !ev.metaKey && !ev.altKey && ev.key === "r";
}

function stepNormalPrefix(state: InlineVimState, key: string): InlineVimOutcome | null {
  if (isFindKey(key)) return { kind: "handled", state: { ...state, pendingPrefix: key } };
  if (key === "r" && state.operator === null) return { kind: "handled", state: { ...state, pendingPrefix: "r" } };
  if ((key === "i" || key === "a") && state.operator !== null) {
    return { kind: "handled", state: { ...state, pendingPrefix: key } };
  }
  return null;
}

function stepNormalOperator(state: InlineVimState, key: string): InlineVimOutcome | null {
  if (key !== "d" && key !== "c" && key !== "y") return null;
  if (state.operator === key) {
    return { kind: "handled", state: applyRangeEdit(state, { from: 0, to: state.text.length }, key) };
  }
  return state.operator === null
    ? { kind: "handled", state: { ...state, operator: key } }
    : { kind: "handled", state: clearPending(state) };
}

function stepNormalPlainKey(state: InlineVimState, key: string): InlineVimOutcome {
  if (key === "u") return applyUndoEntry(state, false);
  if (isCountDigit(state.count, key))
    return { kind: "handled", state: { ...state, count: (state.count + key).slice(0, 3) } };
  const prefixOrOp = stepNormalPrefix(state, key) ?? stepNormalOperator(state, key);
  if (prefixOrOp) return prefixOrOp;
  const count = parseCount(state.count);
  const motion = resolveInlineMotion(
    key,
    { text: state.text, cursor: state.cursor, count, forChange: state.operator === "c" },
    state.lastFind,
  );
  if (motion) return { kind: "handled", state: applyMotion(state, motion) };
  if (state.operator !== null) return { kind: "handled", state: clearPending(state) };
  if (key === "v")
    return { kind: "handled", state: clearPending({ ...state, mode: "visual", visualAnchor: state.cursor }) };
  return (
    stepNormalInsertEntry(state, key) ??
    stepNormalMutators(state, key, count) ?? { kind: "handled", state: clearPending(state) }
  );
}

function stepNormal(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  if (state.pendingPrefix) return stepPendingPrefix(state, ev);
  if (isEscapeKey(ev)) {
    return state.count !== "" || state.operator !== null
      ? { kind: "handled", state: clearPending(state) }
      : { kind: "cancel" };
  }
  if (ev.key === "Enter") return { kind: "commit", text: state.text };
  if (isRedoKey(ev)) return applyUndoEntry(state, true);
  if (!isPlainKey(ev)) return { kind: "pass", state };
  return stepNormalPlainKey(state, ev.key);
}

function visualRange(state: InlineVimState): TextRange {
  const len = state.text.length;
  if (len === 0) return { from: 0, to: 0 };
  const a = clampNormalCursor(state.visualAnchor ?? state.cursor, len);
  const b = clampNormalCursor(state.cursor, len);
  return { from: Math.min(a, b), to: Math.min(len, Math.max(a, b) + 1) };
}

function stepVisualAction(state: InlineVimState, key: string): InlineVimOutcome | null {
  const range = visualRange(state);
  if (key === "d" || key === "x") return { kind: "handled", state: applyRangeEdit(state, range, "d") };
  if (key === "c" || key === "s") return { kind: "handled", state: applyRangeEdit(state, range, "c") };
  if (key === "y") return { kind: "handled", state: applyRangeEdit(state, range, "y") };
  if (key === "~") return stepToggleCase(state, range.from, range.to);
  if (key === "o" && state.visualAnchor !== null) {
    return {
      kind: "handled",
      state: clearPending({ ...state, cursor: state.visualAnchor, visualAnchor: state.cursor }),
    };
  }
  return null;
}

function stepVisualPlainKey(state: InlineVimState, key: string): InlineVimOutcome {
  if (key === "v") return { kind: "handled", state: clearPending({ ...state, mode: "normal", visualAnchor: null }) };
  if (isCountDigit(state.count, key))
    return { kind: "handled", state: { ...state, count: (state.count + key).slice(0, 3) } };
  if (isVisualPrefixKey(key)) {
    return { kind: "handled", state: { ...state, pendingPrefix: key } };
  }
  const count = parseCount(state.count);
  const motion = resolveInlineMotion(
    key,
    { text: state.text, cursor: state.cursor, count, forChange: false },
    state.lastFind,
  );
  if (motion) return { kind: "handled", state: applyMotion(state, motion) };
  return stepVisualAction(state, key) ?? { kind: "handled", state: clearPending(state) };
}

function stepVisual(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  if (state.pendingPrefix) return stepPendingPrefix(state, ev);
  if (isEscapeKey(ev))
    return { kind: "handled", state: clearPending({ ...state, mode: "normal", visualAnchor: null }) };
  if (ev.key === "Enter") return { kind: "commit", text: state.text };
  if (!isPlainKey(ev)) return { kind: "pass", state };
  return stepVisualPlainKey(state, ev.key);
}

/** Step the single-line Vim state machine by one keydown event. */
export function stepInlineVim(state: InlineVimState, ev: InlineVimKeyEvent): InlineVimOutcome {
  if (ev.isComposing || MODIFIER_KEYS.has(ev.key)) return { kind: "pass", state };
  if (state.mode === "insert") return stepInsert(state, ev);
  if (state.mode === "replace") return stepReplaceMode(state, ev);
  if (state.mode === "visual") return stepVisual(state, ev);
  return stepNormal(state, ev);
}
