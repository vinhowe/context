import { EditorSelection, EditorState, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { describe, expect, it } from "vitest";
import { insertMarkdownLink, toggleBold, toggleCode, toggleInlineMark, toggleItalic, toggleStrike } from "./format";

function makeHarness(doc: string, from: number, to = from) {
  let state = EditorState.create({
    doc,
    selection: EditorSelection.single(from, to),
  });
  const view = {
    get state() {
      return state;
    },
    dispatch(tr: Transaction) {
      state = tr.state;
    },
  } as unknown as EditorView;
  return {
    view,
    doc: () => state.doc.toString(),
    sel: (): [number, number] => [state.selection.main.from, state.selection.main.to],
    selected: () => state.doc.sliceString(state.selection.main.from, state.selection.main.to),
  };
}

describe("markdown inline formatting shortcuts", () => {
  it("wraps and unwraps bold (**), italic (*), code (`), and strikethrough (~~)", () => {
    const cases: [string, (v: EditorView) => boolean, string][] = [
      ["bold", toggleBold, "**"],
      ["italic", toggleItalic, "*"],
      ["code", toggleCode, "`"],
      ["strike", toggleStrike, "~~"],
    ];
    for (const [_name, fn, m] of cases) {
      const h = makeHarness("say hello world", 4, 9);
      fn(h.view);
      expect(h.doc()).toBe(`say ${m}hello${m} world`);
      expect(h.selected()).toBe("hello");
      fn(h.view);
      expect(h.doc()).toBe("say hello world");
      expect(h.selected()).toBe("hello");
    }
  });

  it("composes and toggles bold and italic independently without stripping each other", () => {
    const h = makeHarness("hello", 0, 5);
    toggleBold(h.view);
    expect(h.doc()).toBe("**hello**");
    expect(h.selected()).toBe("hello");

    // Adding italic on bold wraps to ***hello*** (does NOT strip bold down to *hello*!)
    toggleItalic(h.view);
    expect(h.doc()).toBe("***hello***");
    expect(h.selected()).toBe("hello");

    // Removing bold leaves italic intact (*hello*)
    toggleBold(h.view);
    expect(h.doc()).toBe("*hello*");
    expect(h.selected()).toBe("hello");

    // Removing italic restores plain text
    toggleItalic(h.view);
    expect(h.doc()).toBe("hello");
    expect(h.selected()).toBe("hello");

    // Reverse order (italic first, then bold, then remove italic)
    toggleItalic(h.view);
    expect(h.doc()).toBe("*hello*");
    toggleBold(h.view);
    expect(h.doc()).toBe("***hello***");
    toggleItalic(h.view);
    expect(h.doc()).toBe("**hello**");
    toggleBold(h.view);
    expect(h.doc()).toBe("hello");
  });

  it("unwraps when the selection includes the surrounding markers", () => {
    const bold = makeHarness("a **hello** b", 2, 11);
    toggleBold(bold.view);
    expect(bold.doc()).toBe("a hello b");
    expect(bold.selected()).toBe("hello");

    // Selecting **hello** and pressing Mod-i adds italic rather than stripping bold
    const italicOnBold = makeHarness("a **hello** b", 2, 11);
    toggleItalic(italicOnBold.view);
    expect(italicOnBold.doc()).toBe("a ***hello*** b");
  });

  it("trims leading and trailing whitespace so markers hug the words", () => {
    const h = makeHarness("say hello world", 3, 10); // " hello "
    toggleBold(h.view);
    expect(h.doc()).toBe("say **hello** world");
    expect(h.selected()).toBe("hello");
  });

  it("inserts an empty pair centered on cursor and unwraps it on repeat", () => {
    const h = makeHarness("abc", 3);
    toggleBold(h.view);
    expect(h.doc()).toBe("abc****");
    expect(h.sel()).toEqual([5, 5]);
    toggleBold(h.view);
    expect(h.doc()).toBe("abc");
    expect(h.sel()).toEqual([3, 3]);
  });

  it("Mod-k wraps plain text as [text](|), URL as [|](url), and empty cursor as [|]()", () => {
    const plain = makeHarness("read docs here", 5, 9);
    insertMarkdownLink(plain.view);
    expect(plain.doc()).toBe("read [docs]() here");
    expect(plain.sel()).toEqual([12, 12]);

    const url = makeHarness("see https://example.com now", 4, 23);
    insertMarkdownLink(url.view);
    expect(url.doc()).toBe("see [](https://example.com) now");
    expect(url.sel()).toEqual([5, 5]);

    const empty = makeHarness("go ", 3);
    insertMarkdownLink(empty.view);
    expect(empty.doc()).toBe("go []()");
    expect(empty.sel()).toEqual([4, 4]);
  });

  it("double-toggle is an exact identity across markers and selections", () => {
    const assertDoubleToggle = (text: string, marker: string) => {
      for (let i = 0; i <= text.length; i += 2) {
        for (let j = i; j <= text.length; j += 3) {
          const slice = text.slice(i, j);
          if (/[*`~]/.test(slice)) continue;
          const h = makeHarness(text, i, j);
          toggleInlineMark(h.view, marker);
          toggleInlineMark(h.view, marker);
          expect(h.doc()).toBe(text);
        }
      }
    };
    const samples = ["hello", "alpha beta gamma", "a *b* c", "a **b** c", "foo bar baz"];
    for (const text of samples) {
      for (const marker of ["**", "*", "`", "~~"]) assertDoubleToggle(text, marker);
    }
  });
});
