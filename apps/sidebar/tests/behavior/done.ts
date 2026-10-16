// More of the script, after canvas.ts: what's done today, folded under Done, out of the Plan; r on
// it keeps it going (not done after all, and running again).
import { cmd, js, k, row, S, t } from "./script.ts";

S("q, gg, on Write the report under Done: done today, out of the Plan", k("q", "g", "g"), row("Write the report"));
S("r: going again, back in the Plan and running", k("r"));
S("u: done again, under Done", k("u"));
S("Into Recipes, :due 2d: due in two days, so it's time to start", k("Space"), t("recipes"), k("Enter"), cmd("due 2d"));
S("q: Recipes under Time to start, saying when it's due", k("q", "g", "g"), row("Recipes"));
S("dd on it: not today, so quiet till tomorrow", k("d", "d"));
S("u; :due none on it: not due any more", k("u"), row("Recipes"), cmd("due none"));
S(
  "gg, L on Learning log (from Canvas): :lead on what it is now, 5d",
  k("Escape", "g", "g"),
  row("Learning log"),
  k("L"),
);
S("2d ↵: two days before it's due, so not yet: out of Time to start", k("Backspace", "Backspace"), t("2d"), k("Enter"));
S("Into Brand new; +: kept out of planning, the header says so", k("Space"), t("brand new"), k("Enter"), k("+"));
S("+ again: for planning again", k("+"));
S("q, C, home; ⌘⌫ on Home: kept out of planning, gone from the finder", k("q", "C"), t("home"), k("Meta+Backspace"));
S("Esc: closed", k("Escape"));
S(
  "Into Groceries, G, x: the newest crossed off, under “1 closed” at the top",
  k("Space"),
  t("groceries"),
  k("Enter"),
  k("G"),
  k("x"),
);
S("gg, l on “1 closed”: open, it struck through inside", k("g", "g"), k("l"));
S("j, x: not crossed off any more, back among the rest", k("j"), k("x"));
S("In Groceries: no notes yet, so a quiet line says b writes its plan; b: the notes in the editor", k("b"));
S("words, then a list", t("\nPlan: one shop on Saturday.\n- oat milk\n- the pantry, first"));
S("Esc Esc: saved, the notes whole at the thread's top", k("Escape", "Escape"));
S(
  "b: back where you were, at the end, in normal mode; o, a line with HTML in it: as written while the cursor's on it",
  k("b"),
  k("o"),
  t("Ask at the <b>front desk</b>"),
);
S("Esc k: off it, the line rendered, as Obsidian does", k("Escape", "k"));
S("j: on it again, as written", k("j"));
S("Esc: saved", k("Escape"));
S("o, then [[pantry: entries found by what they say, each with its thread and when", k("o"), t("buy what [[pantry"));
S("↵: a reference to it, its id alone, drawn as a chip with its title", k("Enter"));
S("more words, ⌘↵: sent; its row shows the chip", t(" says"), k("Meta+Enter"));
S(
  "Esc, G, i, Esc 0 w w: editing it, the cursor on the chip, still a chip",
  k("Escape", "G", "i", "Escape", "0", "w", "w"),
);
S("gd on it: saved, and to the pantry entry, selected", k("g", "d"));
S("gg in Groceries: its runs of time folded, each saying how many and how long in all", k("g", "g"));
S(
  "a click on one: each stretch as before",
  js(`[...document.querySelectorAll("main button")].find((b) => /Focused \\d+ times/.test(b.textContent))?.click()`),
);
S("q, :new Groceries: a second thread of that name, made as asked", k("q"), cmd("new Groceries"));
S(":e groceries: two are called that, so none is taken: the finder opens on it to choose", cmd("e groceries"));
S("Esc: closed", k("Escape"));

// A 1×1 PNG, pasted as a picture is (⌘V with a picture on the clipboard).
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const pastePicture = js(`(() => {
  const dt = new DataTransfer();
  const bytes = Uint8Array.from(atob("${PNG}"), (c) => c.charCodeAt(0));
  dt.items.add(new File([bytes], "picture.png", { type: "image/png" }));
  document.activeElement.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
})()`);
S("o, words, ⌘V of a picture: kept, and in it goes where the cursor is", k("o"), t("the shelf: "), pastePicture);
S("⌘↵: sent; its row shows the picture among its words, named by them", k("Meta+Enter"));
S(
  "Esc; right ⌥ tapped with the sidebar's keyboard: the task picker asked for (main shows it)",
  k("Escape", "AltRight"),
);
S(
  "Into Recipes' notes (b, writing at their end), a list and ⇥: an item under it",
  k("Space"),
  t("recipes"),
  k("Enter"),
  k("b"),
  t("- dough\n"),
  k("Tab"),
  t("rest it an hour"),
);
S(
  "Esc k: off the nested line, it's set in a level, as Obsidian sets one in",
  k("Escape", "k"),
  js(
    `(() => { const l = [...document.querySelectorAll(".cm-line.cm-md-nest")]; if (!l.length) throw new Error("no nested line: " + JSON.stringify([...document.querySelectorAll(".cm-line")].map((x) => x.className + "|" + x.textContent))); })()`,
  ),
);
S("Esc: saved; the notes show the item nested under the other", k("Escape"));
