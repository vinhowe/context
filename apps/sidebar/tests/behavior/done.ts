// More of the script, after canvas.ts: what's done today, folded under Done, out of the Plan; r on
// it keeps it going (not done after all, and running again).
import { cmd, k, row, S, t } from "./script.ts";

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
  "b (back where you were, at the end), o, then [[pantry: entries found by what they say, each with where it lives and when",
  k("b"),
  k("o"),
  t("First: [[pantry"),
);
S("↵: a link to it, by its id, in place of [[pantry", k("Enter"));
S(
  "Esc Esc: the link drawn as the entry is now; it placed first among the rows, the rest captured below a line",
  k("Escape", "Escape"),
);
S("b, gg j: on the notes' “- oat milk” line", k("b"), k("g", "g", "j"));
S(":due sat on it: the line an entry, filed here, due Saturday; the line a link to it", t(":due sat"), k("Enter"));
S("Esc Esc: the notes saved; oat milk placed, first among the rows", k("Escape", "Escape"));
S(
  "b, G o, a line with HTML in it: as written while the cursor's on it",
  k("b"),
  k("G", "o"),
  t("Ask at the <b>front desk</b>"),
);
S("Esc k: off it, the line rendered, as Obsidian does", k("Escape", "k"));
S("j j (the line above wraps): on it again, as written", k("j", "j"));
S("Esc: saved", k("Escape"));
