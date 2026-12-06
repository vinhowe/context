// The last of the script: the thread view as an outliner (docs/outliner.md). A thread shows what
// refers to it under Linked from, after its rows, and f files one there; gd goes into one of its
// entries and _ back up to it.
import { cmd, emit, js, k, row, S, t } from "./script.ts";

// ---- Linked from: what refers to a thread, after its rows
const link = (n: number, type: string, data: unknown) => ({
  id: `L0${String(n)}`,
  type,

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
S("into Groceries: Linked from starts folded after its rows", k("q"), row("Groceries"), k("g", "d"));
S("G, l: open Linked from", k("G", "l"));
S("G, f: filed in Groceries, cursor drops on its new row", k("G", "f"));
S("u: back under Linked from", k("u"));
S("G, m: moved straight into Groceries from Blog renamed", k("G", "m"));
S("u: back in Blog renamed and Linked from", k("u"));
S("G, gd on it: to where it lives, Blog renamed, it selected there", k("G", "g", "d"));
S("gr on it: jumps into Groceries with Linked from opened and it selected", k("g", "r"));
S("gf on it in Linked from: bounces back to Blog renamed with it selected", k("g", "f"));
S("_: back up to Groceries, where it came from", k("_"));

// ---- A window of its own (popout.ts): ⌃w T pops the pane you're in out (main opens it).
S("⌃w T: Groceries, in a window of its own (one pane: the sidebar keeps it)", k("Control+w", "T"));
S(":window at glance: glance in one", k("q"), cmd("window"));

// ---- Writing in the outline (newrow.ts): o / O a new row in place, ↵ the next, ⇧↵ a new line.
S("into Groceries; G, o: a new row after the last, being written", k("Space"), t("groceries"), k("Enter", "G", "o"));
S("words, ↵: kept, and the next row started after it", t("eggs"), k("Enter"));
S(
  "words, ⇧↵ a second line, Esc Esc: kept, two lines",
  t("bread"),
  k("Shift+Enter"),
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
S("o, Esc with nothing written: straight back to outline normal mode", k("o", "Escape"));
S("i on a row, ↵: kept as it was, a new row after it", k("i", "Enter"), t("after that"), k("Escape", "Escape"));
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
S("G, o, Esc with nothing written: nothing kept, straight back to normal mode", k("G", "o", "Escape"));

// ---- A level in or out (nesting.ts): Tab / ⇧Tab, >> / <<, writing too.
S("Tab on butter: under the row above it, its last", row("butter"), k("Tab"));
S("⇧Tab: out again, right after that row", k("Shift+Tab"));
S(">> in, << out", k(">", ">", "<", "<"));
S("gg, Tab on the first row: nothing above it to go under, said", k("g", "g", "Tab"));
S("G, o, words, Tab: the row being written goes under the one above", k("G", "o"), t("salt"), k("Tab"));
S("⇧Tab: out again, still being written; Esc Esc: kept", k("Shift+Tab", "Escape", "Escape"));
S("i, Tab: saved, a level in, still editing it", k("i", "Tab"));
S("Esc Esc, u: out a level again", k("Escape", "Escape", "u"));

// ---- At glance too: the row above isn't a thread yet, and glance's folds open by default.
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
S("⇧↵: Recipes chosen to file, a chip under the row, #reci gone from its words", k("Shift+Enter"));
S("#3 ↵: stance 3; #pin 2w ↵: a pin", t(" #3"), k("Enter"), t(" #pin 2w"), k("Enter"));
S("Esc Esc: kept, in Groceries and Recipes, felt, pinned", k("Escape", "Escape"));

// ---- The store's sync (docs/livestore.md): the hub out of reach, a line written meanwhile kept
// here and counted as not yet confirmed; the hub back, and it goes.
S("the hub out of reach: offline in the mode line", js("window.__test.hubDown(true)"), { clock: 1000 });
S("a line written meanwhile: kept here, one not confirmed", k("G", "o"), t("written offline"), k("Escape", "Escape"));
S(
  "the hub back: it goes, and the count with it",
  js("window.__test.hubDown(false)"),
  // (A second at a time: the hub is tried again each second, hubsync.ts.)
  ...Array.from({ length: 8 }, () => ({ clock: 1000 })),
);

// ---- Highlight while opening a new row (O) and restoring on empty Esc.
S("O: new row above is active/selected, previous row not highlighted", k("O"));
S("Esc with nothing written: highlight returns to previous row", k("Escape"));

// ---- Cross-post grouping, Option B (o / O / ↵ stay in group), and Tab / Shift+Tab / empty ↵ stepping.
S("Tab on a saved plain row below a Recipes row: joins Recipes", k("Tab"));
S("⇧Tab on that saved cross-posted row: unfiles Recipes, stays in Groceries", k("Shift+Tab"));
S(
  "o, #reci ⇧↵, ↵: kept in Groceries and Recipes; next row inherits Recipes under the same header",
  k("o"),
  t("yeast #reci"),
  k("Shift+Enter", "Enter"),
);
S(
  "words, ↵, ↵ (empty): second row joins under one Recipes header; empty ↵ steps out to plain Groceries",
  t("olive oil"),
  k("Enter", "Enter"),
);
S("words, Esc Esc: kept in Groceries alone", t("napkins"), k("Escape", "Escape"));
S(
  "k, o (inherits Recipes directly), words, Esc Esc: grouped under the same Recipes header",
  k("k", "o"),
  t("garlic"),
  k("Escape", "Escape"),
);
S(
  "O on a cross-posted row inherits Recipes; ⇧Tab steps out to plain Groceries; empty ↵ exits",
  k("O", "Shift+Tab", "Enter"),
);
S("Tab on garlic under Recipes: Recipes GroupLine stays visible while garlic nests under olive oil", k("Tab"));
S("⇧Tab on nested garlic: steps back out into the Recipes GroupLine", k("Shift+Tab"));
S("k up to Recipes GroupLine and zc: folds the entire Recipes run with its count", k("k", "k", "k", "z", "c"));
S("zo on folded Recipes GroupLine: reopens the entire Recipes run", k("z", "o"));
S(
  "V on olive oil..garlic, Tab: batch nests both under yeast in one undo while keeping VISUAL active",
  row("olive oil"),
  k("V", "j", "Tab"),
);
S("⇧Tab in VISUAL: steps both back into Recipes; o swaps ends; Esc exits VISUAL", k("Shift+Tab", "o", "Escape"));
S("⌘. zooms into a bullet as the new parent", k("Meta+."));
S("⌘, zooms back out to the parent thread", k("Meta+,"));
S("↵ on a parent bullet enters edit mode (uniform with leaf bullets)", row("olive oil"), k("Tab", "k", "Enter"));
S("Esc Esc exits edit mode back to normal mode", k("Escape", "Escape"));
S(
  "o, ⌘B, words, Esc Esc: wraps in **bold** and renders bold in the outline",
  k("o", "Meta+b"),
  t("important"),
  k("Escape", "Escape"),
);
// ---- Outline-path targeting (outlinepath.ts): #parent/child and Space parent/child.
S("q, n, #groc/yeas: path picker finds local child Groceries / yeast", k("q", "n", "Meta+a"), t("check #groc/yeas"));
S("↵: inserts parent-qualified link chip Groceries / yeast", k("Enter"));
S(
  "Esc Esc, Space groc/yeas ↵: navigates straight into Groceries / yeast",
  k("Escape", "Escape", "Space"),
  t("groc/yeas"),
  k("Enter"),
);
// ---- In-text `# Title` naming (titles.ts): promote, rename, and demote without :rename.
S(
  "o, # Pantry, Esc Esc: `# Title` on line 1 creates a named thread in place",
  k("o"),
  t("# Pantry"),
  k("Escape", "Escape"),
);
S("a, ' list', Esc Esc: editing `# Pantry` in place renames the thread", k("a"), t(" list"), k("Escape", "Escape"));
S(
  "I, Delete Delete, Esc Esc: removing `# ` demotes Pantry list back to a plain bullet",
  k("I", "Delete", "Delete", "Escape", "Escape"),
);
// ---- Multi-segment missing path creation + formal filing (`a / b / c`).
S(
  "f, Groceries / bulk / spices: Switcher offers creating missing path `bulk / spices` in Groceries",
  k("f"),
  t("Groceries / bulk / spices"),
);
S("⇧↵: creates named `# bulk` and `# spices` under Groceries and formally files the row into spices", k("Shift+Enter"));
S(
  "o, cardamon #groc / cold / dairy ⇧↵, Esc Esc: `#a / b / c` + ⇧↵ creates named path and formally files",
  k("o"),
  t("cardamom #groc / cold / dairy"),
  k("Shift+Enter", "Escape", "Escape"),
);
