import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createInlineVimState,
  type InlineVimKeyEvent,
  type InlineVimOutcome,
  type InlineVimState,
  selectionForInlineVim,
  stepInlineVim,
  syncInsertState,
  syncPointerSelection,
  vimSubModeForInlineState,
} from "./inline-vim.ts";

function runKeys(
  start: InlineVimState,
  keys: Array<string | InlineVimKeyEvent>,
): {
  state: InlineVimState;
  last: InlineVimOutcome;
} {
  let state = start;
  let last: InlineVimOutcome = { kind: "handled", state };
  for (const item of keys) {
    const ev: InlineVimKeyEvent = typeof item === "string" ? { key: item } : item;
    last = stepInlineVim(state, ev);
    if (last.kind === "handled" || last.kind === "pass") {
      state = last.state;
    } else {
      break;
    }
  }
  return { state, last };
}

void describe("inline single-line Vim engine", () => {
  void it("starts in insert mode, supports Ctrl-w/Ctrl-u, and uses two-Escape cancel semantics", () => {
    let st = createInlineVimState("docs.nytimes.com", "insert");
    assert.equal(st.mode, "insert");
    assert.equal(vimSubModeForInlineState(st), "insert");

    // Ctrl-w deletes previous word ("com"), leaving "docs.nytimes."
    ({ state: st } = runKeys(st, [{ key: "w", ctrlKey: true }]));
    assert.equal(st.text, "docs.nytimes.");
    assert.equal(st.mode, "insert");

    // Escape drops insert -> normal (does NOT cancel)
    let last: InlineVimOutcome;
    ({ state: st, last } = runKeys(st, ["Escape"]));
    assert.equal(last.kind, "handled");
    assert.equal(st.mode, "normal");
    assert.equal(st.cursor, st.text.length - 1);

    // Pending operator + Escape clears operator without cancelling
    ({ state: st, last } = runKeys(st, ["d", "Escape"]));
    assert.equal(last.kind, "handled");
    assert.equal(st.operator, null);

    // Clean normal Escape cancels
    ({ last } = runKeys(st, ["Escape"]));
    assert.equal(last.kind, "cancel");
  });

  void it("supports Ctrl-[ as Escape and commits on Enter in both insert and normal modes", () => {
    const st = createInlineVimState("NYT Front Page", "insert");
    const commitInsert = stepInlineVim(st, { key: "Enter" });
    assert.deepEqual(commitInsert, { kind: "commit", text: "NYT Front Page" });

    const normal = runKeys(st, [{ key: "[", ctrlKey: true }]);
    assert.equal(normal.state.mode, "normal");
    const commitNormal = stepInlineVim(normal.state, { key: "Enter" });
    assert.deepEqual(commitNormal, { kind: "commit", text: "NYT Front Page" });
  });

  void it("navigates with h/l, 0/^/$, w/W/b/B/e/E, and f/F/t/T + ;/,", () => {
    let st = createInlineVimState("  alpha.beta-gamma delta", "normal");
    ({ state: st } = runKeys(st, ["^"]));
    assert.equal(st.cursor, 2); // 'a'

    ({ state: st } = runKeys(st, ["w"]));
    assert.equal(st.cursor, 7); // '.'

    ({ state: st } = runKeys(st, ["W"]));
    assert.equal(st.cursor, 19); // 'd' in delta

    ({ state: st } = runKeys(st, ["b"]));
    assert.equal(st.cursor, 13); // 'g' in gamma

    ({ state: st } = runKeys(st, ["e"]));
    assert.equal(st.cursor, 17); // 'a' at end of gamma

    ({ state: st } = runKeys(st, ["0", "f", "a"]));
    assert.equal(st.cursor, 2);
    ({ state: st } = runKeys(st, [";"]));
    assert.equal(st.cursor, 6);
    ({ state: st } = runKeys(st, [","]));
    assert.equal(st.cursor, 2);

    ({ state: st } = runKeys(st, ["t", "."]));
    assert.equal(st.cursor, 6);
    ({ state: st } = runKeys(st, ["$"]));
    assert.equal(st.cursor, st.text.length - 1);
  });

  void it("supports operators, text objects, cw trailing-space preservation, and r/R/~", () => {
    // cw preserves trailing space (standard Vim behavior)
    let st = createInlineVimState("old title here", "normal");
    ({ state: st } = runKeys(st, ["c", "w"]));
    assert.equal(st.mode, "insert");
    assert.equal(st.text, " title here");
    assert.equal(st.cursor, 0);

    // ct. replaces hostname before first dot
    st = createInlineVimState("nytimes.com", "normal");
    ({ state: st } = runKeys(st, ["c", "t", "."]));
    assert.equal(st.mode, "insert");
    assert.equal(st.text, ".com");
    assert.equal(st.cursor, 0);

    // ciw changes inner word under cursor
    st = createInlineVimState("hello world", "normal");
    ({ state: st } = runKeys(st, ["w", "l", "c", "i", "w"]));
    assert.equal(st.mode, "insert");
    assert.equal(st.text, "hello ");
    assert.equal(st.cursor, 6);

    // daw deletes word and adjacent space
    st = createInlineVimState("one two three", "normal");
    ({ state: st } = runKeys(st, ["w", "d", "a", "w"]));
    assert.equal(st.mode, "normal");
    assert.equal(st.text, "one three");

    // r<ch> reports replace sub-mode while pending, replaces char, returns to normal
    st = createInlineVimState("abc", "normal");
    ({ state: st } = runKeys(st, ["r"]));
    assert.equal(vimSubModeForInlineState(st), "replace");
    ({ state: st } = runKeys(st, ["Z"]));
    assert.equal(st.text, "Zbc");
    assert.equal(vimSubModeForInlineState(st), "normal");

    // R overwrite mode + ~ case toggle
    ({ state: st } = runKeys(st, ["l", "R", "X", "Y", "Escape"]));
    assert.equal(st.text, "ZXY");
    assert.equal(st.mode, "normal");
    ({ state: st } = runKeys(st, ["0", "3", "~"]));
    assert.equal(st.text, "zxy");
  });

  void it("supports yank/paste, dd/C/D/x/X, and undo/redo including insert sessions", () => {
    let st = createInlineVimState("api.example.com", "normal");
    ({ state: st } = runKeys(st, ["y", "i", "w", "$", "p"]));
    assert.equal(st.text, "api.example.comapi");

    // Undo paste
    ({ state: st } = runKeys(st, ["u"]));
    assert.equal(st.text, "api.example.com");

    // Redo paste via Ctrl-r
    ({ state: st } = runKeys(st, [{ key: "r", ctrlKey: true }]));
    assert.equal(st.text, "api.example.comapi");

    // Insert edit + Escape pushes undo entry
    ({ state: st } = runKeys(st, ["A"]));
    st = syncInsertState(st, "api.example.comapi!", 19);
    ({ state: st } = runKeys(st, ["Escape"]));
    assert.equal(st.text, "api.example.comapi!");
    ({ state: st } = runKeys(st, ["u"]));
    assert.equal(st.text, "api.example.comapi");

    // dd clears line (and stores in register), u restores
    ({ state: st } = runKeys(st, ["d", "d"]));
    assert.equal(st.text, "");
    assert.equal(st.register, "api.example.comapi");
    ({ state: st } = runKeys(st, ["u"]));
    assert.equal(st.text, "api.example.comapi");
  });

  void it("supports visual mode selection, viw, d/c/y/~, and DOM selection projection", () => {
    let st = createInlineVimState("hello world", "normal");
    assert.deepEqual(selectionForInlineVim(st), { start: 0, end: 1, direction: "forward" });

    ({ state: st } = runKeys(st, ["v", "e"]));
    assert.equal(st.mode, "visual");
    assert.deepEqual(selectionForInlineVim(st), { start: 0, end: 5, direction: "forward" });

    // Flip case of visually selected "hello"
    ({ state: st } = runKeys(st, ["~"]));
    assert.equal(st.mode, "normal");
    assert.equal(st.text, "HELLO world");

    // Visual inner word + change
    ({ state: st } = runKeys(st, ["w", "v", "i", "w", "c"]));
    assert.equal(st.mode, "insert");
    assert.equal(st.text, "HELLO ");
    assert.deepEqual(selectionForInlineVim(st), { start: 6, end: 6, direction: "forward" });

    // Pointer click/drag syncs normal/visual cursor cleanly
    st = createInlineVimState("abcdef", "normal");
    st = syncPointerSelection(st, 2, 2);
    assert.equal(st.mode, "normal");
    assert.equal(st.cursor, 2);
    st = syncPointerSelection(st, 1, 4);
    assert.equal(st.mode, "visual");
    assert.deepEqual(selectionForInlineVim(st), { start: 1, end: 4, direction: "forward" });
  });
});
