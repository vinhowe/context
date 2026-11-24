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
