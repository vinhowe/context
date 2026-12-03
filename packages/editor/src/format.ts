// Obsidian-style inline markdown formatting shortcuts:
//   Mod-b       -> **bold**
//   Mod-i       -> *italic*
//   Mod-e       -> `inline code`
//   Mod-Shift-x -> ~~strikethrough~~
//   Mod-k       -> [text](url)
// Shared by all @context/editor surfaces (outline rows, thread notes, composer, writing window,
// agents editor). Bold (**) and italic (*) track asterisk parity so they compose and toggle
// independently without stripping each other.
import { EditorSelection, Prec, type ChangeSpec, type Extension, type SelectionRange } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

const URL_RE = /^https?:\/\/\S+$/;

/** Count contiguous copies of `ch` immediately before `pos` (dir = -1) or at `pos` (dir = 1). */
function countChar(
  doc: { length: number; sliceString(from: number, to: number): string },
  pos: number,
  ch: string,
  dir: 1 | -1,
): number {
  let n = 0;
  for (let i = dir > 0 ? pos : pos - 1; i >= 0 && i < doc.length; i += dir) {
    if (doc.sliceString(i, i + 1) !== ch) break;
    n++;
  }
  return n;
}

/** True when `[from, to]` is immediately enclosed by `marker` on the outside (respecting `*`
 *  parity so `**word**` is recognized as bold, not italic). */
function hasOuterMarker(
  doc: { length: number; sliceString(from: number, to: number): string },
  from: number,
  to: number,
  marker: string,
): boolean {
  const len = marker.length;
  if (from < len || to + len > doc.length) return false;
  if (doc.sliceString(from - len, from) !== marker || doc.sliceString(to, to + len) !== marker) return false;
  if (marker === "*") {
    const leftOdd = countChar(doc, from, "*", -1) % 2 === 1;
    const rightOdd = countChar(doc, to, "*", 1) % 2 === 1;
    return from === to ? leftOdd || rightOdd : leftOdd && rightOdd;
  }
  return true;
}

/** True when the selected text itself starts and ends with `marker` (respecting `*` parity). */
function hasInnerMarker(text: string, marker: string): boolean {
  const len = marker.length;
  if (text.length < len * 2 || !text.startsWith(marker) || !text.endsWith(marker)) return false;
  if (marker === "*") {
    const lead = /^\*+/.exec(text)?.[0].length ?? 0;
    const trail = /\*+$/.exec(text)?.[0].length ?? 0;
    return lead % 2 === 1 && trail % 2 === 1;
  }
  return true;
}

/** Shrink `[from, to]` to exclude leading/trailing spaces so wrapping `"word "` yields `"**word** "`. */
function trimRange(text: string, from: number, to: number): { from: number; to: number; text: string } {
  const lead = /^\s*/.exec(text)?.[0].length ?? 0;
  const trail = /\s*$/.exec(text)?.[0].length ?? 0;
  if (lead + trail >= text.length) return { from, to, text };
  return { from: from + lead, to: to - trail, text: text.slice(lead, text.length - trail) };
}

function wrapChange(
  doc: { length: number; sliceString(from: number, to: number): string },
  range: SelectionRange,
  marker: string,
): { changes: ChangeSpec; range: SelectionRange } {
  const len = marker.length;
  const raw = doc.sliceString(range.from, range.to);
  const { from, to, text } = range.empty
    ? { from: range.from, to: range.to, text: "" }
    : trimRange(raw, range.from, range.to);

  if (hasOuterMarker(doc, from, to, marker)) {
    return {
      changes: [
        { from: from - len, to: from, insert: "" },
        { from: to, to: to + len, insert: "" },
      ],
      range: EditorSelection.range(from - len, to - len),
    };
  }
  if (!range.empty && hasInnerMarker(text, marker)) {
    return {
      changes: { from, to, insert: text.slice(len, text.length - len) },
      range: EditorSelection.range(from, to - len * 2),
    };
  }
  return {
    changes: { from, to, insert: `${marker}${text}${marker}` },
    range: EditorSelection.range(from + len, to + len),
  };
}

/** Toggle inline markdown wrapper (`**`, `*`, `` ` ``, `~~`) on every selection range. */
export function toggleInlineMark(view: EditorView, marker: string): boolean {
  const tr = view.state.changeByRange((r) => wrapChange(view.state.doc, r, marker));
  view.dispatch(view.state.update(tr, { scrollIntoView: true, userEvent: "input.format" }));
  return true;
}

function linkChange(
  doc: { sliceString(from: number, to: number): string },
  range: SelectionRange,
): { changes: ChangeSpec; range: SelectionRange } {
  if (range.empty) {
    return {
      changes: { from: range.from, to: range.to, insert: "[]()" },
      range: EditorSelection.cursor(range.from + 1),
    };
  }
  const { from, to, text } = trimRange(doc.sliceString(range.from, range.to), range.from, range.to);
  if (URL_RE.test(text)) {
    return {
      changes: { from, to, insert: `[](${text})` },
      range: EditorSelection.cursor(from + 1),
    };
  }
  return {
    changes: { from, to, insert: `[${text}]()` },
    range: EditorSelection.cursor(from + text.length + 3),
  };
}

/** Mod-k: wrap selection as `[text]()` (or `[](url)` if selection is a URL), or insert `[]()`. */
export function insertMarkdownLink(view: EditorView): boolean {
  const tr = view.state.changeByRange((r) => linkChange(view.state.doc, r));
  view.dispatch(view.state.update(tr, { scrollIntoView: true, userEvent: "input.format" }));
  return true;
}

export const toggleBold = (view: EditorView): boolean => toggleInlineMark(view, "**");
export const toggleItalic = (view: EditorView): boolean => toggleInlineMark(view, "*");
export const toggleCode = (view: EditorView): boolean => toggleInlineMark(view, "`");
export const toggleStrike = (view: EditorView): boolean => toggleInlineMark(view, "~~");

/** Obsidian-style inline markdown formatting shortcuts (`Mod-b`, `Mod-i`, `Mod-e`, `Mod-Shift-x`, `Mod-k`). */
export const markdownFormatKeymap: Extension = Prec.high(
  keymap.of([
    { key: "Mod-b", run: toggleBold },
    { key: "Mod-i", run: toggleItalic },
    { key: "Mod-e", run: toggleCode },
    { key: "Mod-Shift-x", run: toggleStrike },
    { key: "Mod-k", run: insertMarkdownLink },
  ]),
);
