// Tab and Shift-Tab on a list item, as in Obsidian: indent or outdent by the marker's width
// ("- " is 2, "1. " is 3), plus Enter to continue lists/blockquotes.
import { insertNewlineContinueMarkup } from "@codemirror/lang-markdown";
import { Prec, type EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { keymap, type EditorView } from "@codemirror/view";

/** A list item's start: its indent, then its marker and the space after it. */
const ITEM = /^(\s*)([-*+]|\d+[.)])(\s+)/;

/** The list lines a selection range touches, by line number. */
function listLines(state: EditorState, r: SelectionRange): number[] {
  const out: number[] = [];
  const last = state.doc.lineAt(r.to).number;
  for (let n = state.doc.lineAt(r.from).number; n <= last; n++) if (ITEM.test(state.doc.line(n).text)) out.push(n);
  return out;
}

/** Is the cursor (or the selection) on a list item? */
export const onListItem = (state: EditorState): boolean =>
  state.selection.ranges.some((r) => listLines(state, r).length > 0);

/** The width an item moves by: its marker and the space after it. */
const width = (text: string): number => {
  const m = ITEM.exec(text);
  return m ? (m[2]?.length ?? 1) + (m[3]?.length ?? 1) : 2;
};

function shift(view: EditorView, out: boolean): boolean {
  const { state } = view;
  const lines = [...new Set(state.selection.ranges.flatMap((r) => listLines(state, r)))];
  if (!lines.length) return false;
  const changes = lines.map((n) => {
    const l = state.doc.line(n);
    const by = width(l.text);
    if (!out) return { from: l.from, insert: " ".repeat(by) };
    const indent = /^\s*/.exec(l.text)?.[0].length ?? 0;
    return { from: l.from, to: l.from + Math.min(by, indent) };
  });
  view.dispatch(state.update({ changes, scrollIntoView: true, userEvent: out ? "delete.dedent" : "input.indent" }));
  return true;
}

export const indentItem = (view: EditorView): boolean => shift(view, false);
export const outdentItem = (view: EditorView): boolean => shift(view, true);

/** Enter continues lists, and Tab / Shift-Tab move list items in and out. */
export const markdownListKeymap: Extension = Prec.high(
  keymap.of([
    { key: "Enter", run: insertNewlineContinueMarkup },
    { key: "Tab", run: indentItem },
    { key: "Shift-Tab", run: outdentItem },
  ]),
);

export { insertNewlineContinueMarkup };
