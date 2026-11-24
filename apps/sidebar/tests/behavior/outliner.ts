// The last of the script: the thread view as an outliner (docs/outliner.md). A thread shows what
// refers to it under Linked from, after its rows, and f files one there; gd goes into one of its
// entries and _ back up to it.
import { cmd, emit, js, k, row, S, t } from "./script.ts";

// ---- Linked from: what refers to a thread, after its rows
const link = (n: number, type: string, data: unknown) => ({
  id: `L0${String(n)}`,
  type,
  v: 1,
  at: "2026-11-21T15:00:00.000Z",
  actor: "you",
  device: "other",
  data,
});
S(
  "an entry in Blog outline refers to Groceries, from another device",
  emit("store:events", [
    link(1, "create", { entry: "lk", text: "the shopping list is in [[groc]]" }),
    link(2, "file", { entry: "lk", thread: "blog" }),
  ]),
);
S("into Groceries: it shows under Linked from, after its rows", k("q"), row("Groceries"), k("Enter"));
S("G, f: filed in Groceries, its last row", k("G", "f"));
S("u: back under Linked from", k("u"));
S("j, gd on it: to where it lives, Blog renamed, it selected there", k("j", "g", "d"));
S("_: back up to Groceries, where it came from", k("_"));

// ---- A window of its own (popout.ts): ⌃w T pops the pane you're in out (main opens it).
S("⌃w T: Groceries, in a window of its own (one pane: the sidebar keeps it)", k("Control+w", "T"));
S(":window at glance: glance in one", k("q"), cmd("window"));

// ---- Copy review (copyreview.ts): ⌥-click on a line of the interface's copy, a note on it.
/** ⌥-click on the middle of the view's name ("Glance"), as the mouse would. */
const altClickViewName = js(`(() => {
  const h = document.querySelector('header h1[title="A view, not a thread"]');
  const w = document.createTreeWalker(h, NodeFilter.SHOW_TEXT);
  let t = w.nextNode();
  while (t && !t.nodeValue.trim()) t = w.nextNode();
  const range = document.createRange();
  range.selectNodeContents(t);
  const r = range.getBoundingClientRect();
  h.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
})()`);
S("⌥-click on Glance: a note on its words", altClickViewName);
S("↵ unchanged: kept, in sans now", k("Enter"));
S("⌥-click again, new words, ↵: said, shown at once", altClickViewName, t("Overview"), k("Enter"));
/** ⌥-click on the empty entry box, where its placeholder is. */
const altClickBox = js(`(() => {
  const r = document.querySelector("footer .cm-content").getBoundingClientRect();
  const at = document.elementFromPoint(r.left + 20, r.top + r.height / 2);
  at.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true, clientX: r.left + 20, clientY: r.top + r.height / 2 }));
})()`);
S(
  "the entry box: its draft deleted (dd), and left",
  js(`document.querySelector("footer .cm-content").focus()`),
  k("d", "d", "Escape"),
);
S("⌥-click on the empty entry box: a note on its placeholder", altClickBox);
S("↵: kept", k("Enter"));

// ---- Writing in the outline (newrow.ts): o / O a new row in place, ⇧↵ the next, ↵ a new line.
S("into Groceries; G, o: a new row after the last, being written", k("Space"), t("groceries"), k("Enter", "G", "o"));
S("words, ⇧↵: kept, and the next row started after it", t("eggs"), k("Shift+Enter"));
S(
  "words, ↵ a second line, Esc Esc: kept, two lines",
  t("bread"),
  k("Enter"),
  t("the seeded one"),
  k("Escape", "Escape"),
);
S(
  "gg, O, words, Esc Esc: a row before the first, the thread in your order",
  k("g", "g", "O"),
  t("first of all"),
  k("Escape", "Escape"),
);
S("u: gone again", k("u"));
S("o, Esc Esc with nothing written: nothing", k("o", "Escape", "Escape"));
S("i on a row, ⇧↵: kept as it was, a new row after it", k("i", "Shift+Enter"), t("after that"), k("Escape", "Escape"));
S(
  "q, gg, o on the month's heading: its first row",
  k("q", "g", "g", "o"),
  t("this month, first"),
  k("Escape", "Escape"),
);
S("u: gone again", k("u"));

// ---- Editing moves between rows as one buffer (edit.ts handoff): any row, the new one too.
S(
  "into Groceries, G, o, words, Esc, k: kept, and editing the row above",
  k("Space"),
  t("groceries"),
  k("Enter", "G", "o"),
  t("butter"),
  k("Escape", "k"),
);
S("j: down into it again; k k: up two rows", k("j", "k", "k"));
S("Esc: back to moving between rows", k("Escape"));
S("G, o, Esc with nothing written, k: nothing kept, editing the row above", k("G", "o", "Escape", "k"));
S("Esc", k("Escape"));

// ---- A level in or out (nesting.ts): Tab / ⇧Tab, >> / <<, writing too.
S("Tab on butter: under the row above it, its last", k("Tab"));
S("⇧Tab: out again, right after that row", k("Shift+Tab"));
S(">> in, << out", k(">", ">", "<", "<"));
S("gg, Tab on the first row: nothing above it to go under, said", k("g", "g", "Tab"));
S("G, o, words, Tab: the row being written goes under the one above", k("G", "o"), t("salt"), k("Tab"));
S("⇧Tab: out again, still being written; Esc Esc: kept", k("Shift+Tab", "Escape", "Escape"));
S("i, Tab: saved, a level in, still editing it", k("i", "Tab"));
S("Esc Esc, u: out a level again", k("Escape", "Escape", "u"));

// ---- At glance too: the row above isn't a thread yet, and glance's folds aren't open by default.
S("q, Tab on Morning run: under the row above it, its fold open", k("q"), row("Morning run"), k("Tab"));
S("⇧Tab: out again, right after it", k("Shift+Tab"));

// ---- # in a row being written (rowchoices.ts): its choices, as the entry box's, kept with it.
S(
  "into Groceries, G, o, words and #reci: Recipes offered",
  k("Space"),
  t("groceries"),
  k("Enter", "G", "o"),
  t("flour for the bread #reci"),
);
S("↵: Recipes chosen, a chip under the row, #reci gone from its words", k("Enter"));
S("#3 ↵: stance 3; #pin 2w ↵: a pin", t(" #3"), k("Enter"), t(" #pin 2w"), k("Enter"));
S("Esc Esc: kept, in Groceries and Recipes, felt, pinned", k("Escape", "Escape"));

// ---- The store's sync (docs/livestore.md): the hub out of reach, a line written meanwhile kept
// here and counted as not yet confirmed; the hub back, and it goes.
S("the hub out of reach: offline in the mode line", js("window.__test.hubDown(true)"), { clock: 1000 });
S("a line written meanwhile: kept here, one not confirmed", k("G", "o"), t("written offline"), k("Escape", "Escape"));
S(
  "the hub back: it goes, and the count with it",
  js("window.__test.hubDown(false)"),
  // (A second at a time: LiveStore tries again on a timer, after work of its own between.)
  ...Array.from({ length: 6 }, () => ({ clock: 1000 })),
);
