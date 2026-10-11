// More of the script, after areas.ts: editing in live preview. Markup hides except on the lines
// the cursor is on, and :plain (in the entry box, or the : line) shows it all as typed.
import { cmd, k, rowBelow, S, t } from "./script.ts";

S(
  "o, cleared; a heading, bold, a link and a list (↵ carries the list on): the cursor's line as typed",
  k("o", "Meta+a", "Backspace"),
  t("# Plan for the week\nSome **bold** words and a [link](https://example.com)\n- one\ntwo"),
);
S("Esc: normal mode, the list's last line as typed, the rest as it will show", k("Escape"));
S("k k: onto the bold line: its ** and the link's url show, the bullets drawn", k("k", "k"));
S("gg: onto the heading: its # shows, the bold hidden again", k("g", "g"));
S(":plain while writing: everything as typed, the mode line says plain", k(":"), t("plain"), k("Enter"));
S(":plain again: live preview", k(":"), t("plain"), k("Enter"));
S("Esc: out of the entry box, every line as it will show", k("Escape"));
S("o, ⌘↵: sent, its row shows it as the editor did", k("o", "Meta+Enter", "Escape"));
S("i on its row: edited in place, the heading's line as typed", rowBelow("Plan for the week"), k("i"));
S("Esc Esc; :plain at the : line: every editor plain", k("Escape", "Escape"), cmd("plain"));
S("i: the row edited as typed", k("i"));
S("Esc Esc; :plain: live preview again", k("Escape", "Escape"), cmd("plain"));

// Lists, as in Obsidian: ⇥ and ⇧⇥ move an item in and out; a bullet stays drawn on the line being
// edited unless the caret is at it.
S(
  "o, cleared; a list of two, the caret at the end of the second: both bullets drawn",
  k("o", "Meta+a", "Backspace"),
  t("- one\ntwo"),
);
S("⇥: the second item moves in, under the first", k("Tab"));
S("⇧⇥: out again", k("Shift+Tab"));
S("Esc, 0: the caret at the bullet: the - as written", k("Escape", "0"));
S("Esc Esc: out, cleared for what follows", k("Escape"), k("o", "Meta+a", "Backspace", "Escape", "Escape"));
