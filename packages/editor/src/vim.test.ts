import { EditorSelection, EditorState, type SelectionRange, type TransactionSpec } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { CodeMirror, Vim, type CodeMirrorV } from "@replit/codemirror-vim";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVimExtension, isAtVisualBoundary } from "./vim";

// @replit/codemirror-vim-core builds a status notification DOM node on yank (showConfirm).
beforeAll(() => {
  if (typeof globalThis.document === "undefined") {
    vi.stubGlobal("document", {
      createElement: () => ({ style: {}, setAttribute: vi.fn(), appendChild: vi.fn() }),
      createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    });
  }
});

afterAll(() => {
  vi.unstubAllGlobals();
});

const CHAR_W = 10;
const LINE_H = 20;

interface VisualRow {
  readonly from: number;
  readonly to: number;
  readonly isLineEnd: boolean;
}

function buildVisualRows(state: EditorState, wrapWidth: number): VisualRow[] {
  const rows: VisualRow[] = [];
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n);
    if (line.length === 0) {
      rows.push({ from: line.from, to: line.to, isLineEnd: true });
      continue;
    }
    for (let pos = line.from; pos < line.to; pos += wrapWidth) {
      const end = Math.min(pos + wrapWidth, line.to);
      rows.push({ from: pos, to: end, isLineEnd: end === line.to });
    }
  }
  return rows;
}

function findVisualRow(rows: readonly VisualRow[], offset: number, assoc = 1): number {
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (offset < row.from) return Math.max(0, i - 1);
    if (offset < row.to) return i;
    if (offset === row.to && (row.isLineEnd || assoc < 0)) return i;
  }
  return rows.length - 1;
}

function createWrappedVimHarness(doc: string, wrapWidth = 10, cursor = 0) {
  createVimExtension({ status: false });
  let state = EditorState.create({ doc, selection: { anchor: cursor } });

  const view = {
    get state() {
      return state;
    },
    dom: { clientHeight: 200 },
    scrollDOM: {
      scrollLeft: 0,
      scrollTop: 0,
      scrollHeight: 400,
      scrollWidth: 200,
      clientHeight: 200,
      clientWidth: 200,
    },
    contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0, right: wrapWidth * CHAR_W, bottom: 400 }) },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
    coordsAtPos(offset: number, assoc = 1) {
      const rows = buildVisualRows(state, wrapWidth);
      const idx = findVisualRow(rows, offset, assoc);
      const col = offset - rows[idx]!.from;
      return { left: col * CHAR_W, right: (col + 1) * CHAR_W, top: idx * LINE_H, bottom: (idx + 1) * LINE_H };
    },
    moveVertically(range: SelectionRange, forward: boolean) {
      const rows = buildVisualRows(state, wrapWidth);
      const idx = findVisualRow(rows, range.head, range.assoc || 1);
      const goal = range.goalColumn ?? (range.head - rows[idx]!.from) * CHAR_W;
      const nextIdx = idx + (forward ? 1 : -1);
      if (nextIdx < 0) return EditorSelection.cursor(0, 1);
      if (nextIdx >= rows.length) return EditorSelection.cursor(state.doc.length, -1);
      const target = rows[nextIdx]!;
      const maxCol = target.isLineEnd ? target.to - target.from : Math.max(0, target.to - target.from - 1);
      const col = Math.min(Math.round(goal / CHAR_W), maxCol);
      return EditorSelection.cursor(target.from + col, 1, undefined, goal);
    },
    moveToLineBoundary(range: SelectionRange, forward: boolean, includeWrap = true) {
      if (!includeWrap) {
        const line = state.doc.lineAt(range.head);
        return EditorSelection.cursor(forward ? line.to : line.from, forward ? -1 : 1);
      }
      const rows = buildVisualRows(state, wrapWidth);
      const idx = findVisualRow(rows, range.head, range.assoc || 1);
      const row = rows[idx]!;
      return EditorSelection.cursor(forward ? row.to : row.from, forward ? -1 : 1);
    },
  };

  const cm = new CodeMirror(view as unknown as EditorView) as unknown as CodeMirrorV;
  const press = (...keys: string[]) => {
    for (const key of keys) Vim.handleKey(cm, key, "user");
  };
  const setCursor = (offset: number) => {
    state = state.update({ selection: { anchor: offset } }).state;
  };
  return {
    cm,
    view: view as unknown as EditorView,
    press,
    setCursor,
    head: () => state.selection.main.head,
    anchor: () => state.selection.main.anchor,
    text: () => state.doc.toString(),
  };
}

describe("createVimExtension wrapped-line motions", () => {
  it("moves by wrapped display lines for uncounted j and k in normal mode", () => {
    // Line 0 wraps into 3 display rows: [0..10), [10..20), [20..25); line 1 starts at 26.
    const h = createWrappedVimHarness("0123456789abcdefghij01234\nsecond line", 10, 3);
    h.press("j");
    expect(h.head()).toBe(13);
    h.press("j");
    expect(h.head()).toBe(23);
    h.press("j");
    expect(h.head()).toBe(29); // line 1, col 3
    h.press("k");
    expect(h.head()).toBe(23);
    h.press("k");
    expect(h.head()).toBe(13);
    h.press("k");
    expect(h.head()).toBe(3);
  });

  it("preserves horizontal goal column across shorter wrapped rows and empty lines", () => {
    // Row 0: 0..10, Row 1: 10..12 ("ab"), Line 1: empty (13), Line 2: 14..24 ("0123456789")
    const h = createWrappedVimHarness("0123456789ab\n\n0123456789", 10, 7);
    h.press("j"); // clamps to col 1 of row 1 ("b" at 11)
    expect(h.head()).toBe(11);
    h.press("j"); // empty line 1 (offset 13)
    expect(h.head()).toBe(13);
    h.press("j"); // restores col 7 on line 2 (14 + 7 = 21)
    expect(h.head()).toBe(21);
  });

  it("moves by wrapped display lines for uncounted j and k in visual mode", () => {
    const h = createWrappedVimHarness("0123456789abcdefghij01234\nsecond line", 10, 2);
    h.press("v", "j");
    // Visual selection extends from anchor 2 through wrapped row 1 col 2 (inclusive head -> offset 13).
    expect(h.anchor()).toBe(2);
    expect(h.head()).toBe(13);
    h.press("j");
    expect(h.head()).toBe(23);
    h.press("k");
    expect(h.head()).toBe(13);
    h.press("d");
    expect(h.text()).toBe("01defghij01234\nsecond line");
  });

  it("preserves logical line jumps for counted j and k in normal and visual modes", () => {
    // Line 0 wraps across 3 display rows; lines 1..3 are short logical lines.
    const doc = "0123456789abcdefghij01234\nline1\nline2\nline3";
    const h = createWrappedVimHarness(doc, 10, 2);
    h.press("3", "j");
    expect(h.head()).toBe(doc.indexOf("line3") + 2);
    h.press("2", "k");
    expect(h.head()).toBe(doc.indexOf("line1") + 2);
    h.press("1", "k");
    expect(h.head()).toBe(2);
    // Explicit count of 1 also moves by logical line, skipping remaining wrapped rows of line 0.
    h.press("1", "j");
    expect(h.head()).toBe(doc.indexOf("line1") + 2);

    // Counted jump in visual mode also moves by logical lines.
    h.setCursor(2);
    h.press("v", "2", "j");
    expect(h.head()).toBe(doc.indexOf("line2") + 3);
  });

  it("preserves logical linewise operator-pending semantics for dj, dk, yj, and d2j", () => {
    const doc = "0123456789abcdefghij01234\nline1\nline2\nline3";
    const h1 = createWrappedVimHarness(doc, 10, 2);
    h1.press("d", "j");
    expect(h1.text()).toBe("line2\nline3");

    const h2 = createWrappedVimHarness(doc, 10, doc.indexOf("line2") + 1);
    h2.press("d", "k");
    expect(h2.text()).toBe("0123456789abcdefghij01234\nline3");

    const h3 = createWrappedVimHarness(doc, 10, 2);
    h3.press("d", "2", "j");
    expect(h3.text()).toBe("line3");

    const h4 = createWrappedVimHarness(doc, 10, 2);
    h4.press("2", "d", "j");
    expect(h4.text()).toBe("line3");

    const h5 = createWrappedVimHarness(doc, 10, 2);
    h5.press("y", "j", "G", "p");
    expect(h5.text()).toBe(`${doc}\n0123456789abcdefghij01234\nline1`);
  });

  it("keeps 0/$ logical, explicit gj/gk working, and <Down>/<Up> wrapped", () => {
    const h = createWrappedVimHarness("0123456789abcdefghij01234\nline1", 10, 12);
    h.press("0");
    expect(h.head()).toBe(0);
    h.press("$");
    expect(h.head()).toBe(24);
    h.press("0", "3", "l");
    expect(h.head()).toBe(3);
    h.press("g", "j");
    expect(h.head()).toBe(13);
    h.press("g", "k");
    expect(h.head()).toBe(3);
    h.press("<Down>");
    expect(h.head()).toBe(13);
    h.press("<Up>");
    expect(h.head()).toBe(3);
  });
});

describe("isAtVisualBoundary", () => {
  it("reports true only on the first/last wrapped display row of a single-line entry", () => {
    const h = createWrappedVimHarness("0123456789abcdefghij01234", 10, 3);
    // Row 0 of 3
    expect(isAtVisualBoundary(h.view, -1)).toBe(true);
    expect(isAtVisualBoundary(h.view, 1)).toBe(false);
    // Row 1 of 3 (middle)
    h.setCursor(13);
    expect(isAtVisualBoundary(h.view, -1)).toBe(false);
    expect(isAtVisualBoundary(h.view, 1)).toBe(false);
    // Row 2 of 3 (last)
    h.setCursor(22);
    expect(isAtVisualBoundary(h.view, -1)).toBe(false);
    expect(isAtVisualBoundary(h.view, 1)).toBe(true);
  });

  it("handles multi-line wrapped documents and short/empty documents", () => {
    const multi = createWrappedVimHarness("0123456789abcde\n0123456789xyz", 10, 2);
    expect(isAtVisualBoundary(multi.view, -1)).toBe(true);
    expect(isAtVisualBoundary(multi.view, 1)).toBe(false);
    multi.setCursor(12); // row 1 of line 1
    expect(isAtVisualBoundary(multi.view, -1)).toBe(false);
    expect(isAtVisualBoundary(multi.view, 1)).toBe(false);
    multi.setCursor(18); // row 0 of line 2
    expect(isAtVisualBoundary(multi.view, -1)).toBe(false);
    expect(isAtVisualBoundary(multi.view, 1)).toBe(false);
    multi.setCursor(27); // row 1 of line 2 (last visual row)
    expect(isAtVisualBoundary(multi.view, -1)).toBe(false);
    expect(isAtVisualBoundary(multi.view, 1)).toBe(true);

    const short = createWrappedVimHarness("hello", 10, 2);
    expect(isAtVisualBoundary(short.view, -1)).toBe(true);
    expect(isAtVisualBoundary(short.view, 1)).toBe(true);

    const empty = createWrappedVimHarness("", 10, 0);
    expect(isAtVisualBoundary(empty.view, -1)).toBe(true);
    expect(isAtVisualBoundary(empty.view, 1)).toBe(true);
  });
});
