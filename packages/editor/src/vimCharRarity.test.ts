import { EditorState, type TransactionSpec } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { CodeMirror, Vim, type CodeMirrorV } from "@replit/codemirror-vim";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createVimExtension } from "./vim.ts";
import {
  computeCharRaritySpans,
  readPendingCharFind,
  type CharFindKey,
  type CharRaritySpan,
  type CharRarityTier,
} from "./vimCharRarity.ts";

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

/** Expand coalesced spans into a per-offset map for readable assertions. */
function tiersByOffset(spans: readonly CharRaritySpan[], lineFrom = 0): Record<number, CharRarityTier> {
  const map: Record<number, CharRarityTier> = {};
  for (const span of spans) {
    for (let p = span.from; p < span.to; p++) map[p - lineFrom] = span.tier;
  }
  return map;
}

function createVimStateHarness(doc: string, cursor = 0) {
  createVimExtension({ status: false });
  let state = EditorState.create({ doc, selection: { anchor: cursor } });
  const viewObj: Record<string, unknown> = {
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
    contentDOM: { getBoundingClientRect: () => ({ left: 0, top: 0, right: 400, bottom: 400 }) },
    dispatch(spec: TransactionSpec) {
      state = state.update(spec).state;
    },
  };
  const view = viewObj as unknown as EditorView;
  const cm = new CodeMirror(view) as unknown as CodeMirrorV;
  viewObj.cm = cm;
  Vim.enterVimMode(cm);

  const press = (...keys: string[]) => {
    for (const key of keys) Vim.handleKey(cm, key, "user");
  };

  return {
    view,
    cm,
    press,
    pending: (triggers?: readonly CharFindKey[]) => readPendingCharFind(view, triggers ? new Set(triggers) : undefined),
    head: () => state.selection.main.head,
  };
}

describe("computeCharRaritySpans", () => {
  it("highlights only strictly after cursor for forward f and classifies unique, first, second, common", () => {
    // Index:  0 1 2 3 4 5 6 7 8 9 10 11 12
    // Text:   a | b c b d b e b
    // Cursor at index 1 ('x'): forward slice is "a b a c a b a" starting at col 2.
    const lineText = "xxa b a c a b a";
    const spans = computeCharRaritySpans({
      lineText,
      lineFrom: 100,
      cursorCol: 1,
      direction: "forward",
    });

    // Cursor (0, 1) and spaces (3, 5, 7, 9, 11, 13) must have no highlights.
    const map = tiersByOffset(spans, 100);
    expect(map[0]).toBeUndefined();
    expect(map[1]).toBeUndefined();
    expect(map[3]).toBeUndefined();
    expect(map[5]).toBeUndefined();

    // 'a' at cols 2 (1st of 4 -> first), 6 (2nd -> second), 10 (3rd -> common), 14 (4th -> common)
    expect(map[2]).toBe("first");
    expect(map[6]).toBe("second");
    expect(map[10]).toBe("common");
    expect(map[14]).toBe("common");

    // 'b' at cols 4 (1st of 2 -> first), 12 (2nd -> second)
    expect(map[4]).toBe("first");
    expect(map[12]).toBe("second");

    // 'c' at col 8 (only occurrence -> unique)
    expect(map[8]).toBe("unique");
  });

  it("highlights only strictly before cursor for backward F and ranks outward right-to-left", () => {
    // Cursor halfway through passage at index 11 ('|'):
    // Prefix [0..11): "abracadabra", Suffix [11..): "| zebra quick"
    const lineText = "abracadabra| zebra quick";
    const spans = computeCharRaritySpans({
      lineText,
      lineFrom: 50,
      cursorCol: 11,
      direction: "backward",
    });

    // Spans must remain strictly ascending in document order for CodeMirror RangeSetBuilder.
    for (let i = 1; i < spans.length; i++) {
      expect(spans[i]!.from).toBeGreaterThanOrEqual(spans[i - 1]!.to);
    }

    const map = tiersByOffset(spans, 50);
    // Nothing at or after cursorCol (11..end) may be highlighted.
    for (let col = 11; col < lineText.length; col++) {
      expect(map[col]).toBeUndefined();
    }

    // Scanning backward from col 10 -> 0 over "abracadabra":
    // 'a' occurs at cols 10 (1st -> first), 7 (2nd -> second), 5 (3rd -> common), 3 (4th -> common), 0 (5th -> common)
    expect(map[10]).toBe("first");
    expect(map[7]).toBe("second");
    expect(map[5]).toBe("common");
    expect(map[3]).toBe("common");
    expect(map[0]).toBe("common");

    // 'c' (col 4) and 'd' (col 6) each appear once before the cursor -> unique
    expect(map[4]).toBe("unique");
    expect(map[6]).toBe("unique");

    // 'r' at cols 9 (1st -> first) and 2 (2nd -> second)
    expect(map[9]).toBe("first");
    expect(map[2]).toBe("second");
  });

  it("is case-sensitive like Vim f/F and coalesces consecutive same-tier runs", () => {
    const spans = computeCharRaritySpans({
      lineText: "xAbcdA",
      lineFrom: 0,
      cursorCol: 0,
      direction: "forward",
    });
    // A(first), b(unique), c(unique), d(unique), A(second) -> bcd coalesces into [2, 5)
    expect(spans).toEqual([
      { from: 1, to: 2, tier: "first" },
      { from: 2, to: 5, tier: "unique" },
      { from: 5, to: 6, tier: "second" },
    ]);
  });

  it("shifts target ranks accurately for counted repeats (e.g. 2f)", () => {
    // Forward slice after col 0: "ababab"
    // 'a' at 1 (occ 1 < 2 -> common), 3 (occ 2 == repeat, total 3 -> first), 5 (occ 3 == repeat+1 -> second)
    // Add a character 'z' that occurs exactly twice: cols 7 (occ 1 -> common), 8 (occ 2 == total == repeat -> unique)
    const spans = computeCharRaritySpans({
      lineText: "xabababzz",
      lineFrom: 0,
      cursorCol: 0,
      direction: "forward",
      repeat: 2,
    });
    const map = tiersByOffset(spans);
    expect(map[1]).toBe("common");
    expect(map[3]).toBe("first");
    expect(map[5]).toBe("second");
    expect(map[7]).toBe("common");
    expect(map[8]).toBe("unique");
  });

  it("handles surrogate pairs without splitting UTF-16 code units and respects visible bounds", () => {
    const lineText = "x😀a😀b";
    const spans = computeCharRaritySpans({
      lineText,
      lineFrom: 10,
      cursorCol: 0,
      direction: "forward",
    });
    // 😀 is 2 UTF-16 code units: [11, 13) first, [13, 14) 'a' unique, [14, 16) second, [16, 17) 'b' unique
    expect(spans).toEqual([
      { from: 11, to: 13, tier: "first" },
      { from: 13, to: 14, tier: "unique" },
      { from: 14, to: 16, tier: "second" },
      { from: 16, to: 17, tier: "unique" },
    ]);

    const clamped = computeCharRaritySpans({
      lineText: "xabcdefghij",
      lineFrom: 0,
      cursorCol: 0,
      direction: "forward",
      visibleFrom: 0,
      visibleTo: 4,
    });
    expect(clamped).toEqual([{ from: 1, to: 4, tier: "unique" }]);
  });
});

describe("readPendingCharFind & Vim integration", () => {
  it("activates on f/F/t/T in normal, operator-pending, counted, and visual modes and clears on completion or Escape", () => {
    const h = createVimStateHarness("The quick brown fox jumps over the lazy dog", 16);

    expect(h.pending()).toBeNull();

    h.press("f");
    expect(h.pending()).toEqual({ head: 16, direction: "forward", repeat: 1 });
    h.press("z");
    expect(h.pending()).toBeNull();
    expect(h.head()).toBe(37); // landed on 'z' in "lazy"

    h.press("F");
    expect(h.pending()).toEqual({ head: 37, direction: "backward", repeat: 1 });
    h.press("<Esc>");
    expect(h.pending()).toBeNull();

    // Counted operator-pending: d2f
    h.press("d", "2");
    expect(h.pending()).toBeNull();
    h.press("f");
    expect(h.pending()).toEqual({ head: 37, direction: "forward", repeat: 2 });
    h.press("<Esc>");
    expect(h.pending()).toBeNull();

    // Prefix count + operator: 2dF
    h.press("2", "d", "F");
    expect(h.pending()).toEqual({ head: 37, direction: "backward", repeat: 2 });
    h.press("<Esc>");
    expect(h.pending()).toBeNull();

    // Visual mode vf / vF uses visual head
    h.press("v", "l", "F");
    expect(h.pending()).toEqual({ head: 38, direction: "backward", repeat: 1 });
    h.press("<Esc>");
    expect(h.pending()).toBeNull();
  });

  it("ignores non-trigger literal commands (r, m, gf) and insert mode, and respects custom trigger subsets", () => {
    const h = createVimStateHarness("hello world", 3);

    // Replace char ('r') and set mark ('m') expect a literal char, but must NOT trigger rarity highlights.
    h.press("r");
    expect(h.pending()).toBeNull();
    h.press("<Esc>");

    h.press("m");
    expect(h.pending()).toBeNull();
    h.press("<Esc>");

    // Custom triggers: only ["f", "F"] ignores "t"
    h.press("t");
    expect(h.pending()).toEqual({ head: 3, direction: "forward", repeat: 1 });
    expect(h.pending(["f", "F"])).toBeNull();
    h.press("<Esc>");

    // Insert mode never triggers
    h.press("i", "f");
    expect(h.pending()).toBeNull();
  });

  it("can be cleanly opted out via createVimExtension({ charRarity: false })", () => {
    const withState = EditorState.create({ doc: "hello", extensions: [createVimExtension({ status: false })] });
    const withoutState = EditorState.create({
      doc: "hello",
      extensions: [createVimExtension({ status: false, charRarity: false })],
    });
    expect(withState.facet(EditorView.decorations).length).toBeGreaterThan(
      withoutState.facet(EditorView.decorations).length,
    );
  });
});
