// Last, the day's, the week's and the month's buffers (buffers.ts in shared): notes under each
// heading, free text, written with b and made by the first thing kept; the week's rows in your
// order with J and K; a day's line plain until C makes it a to-do (todos.ts); new lines where o and O
// open them, as vim does (NewLine.svelte); one undo each. The week is a part of the day of its own,
// reached here by glance (gl: the month, the week, today, tomorrow and the day after, as panes).
import { k, row, S, t } from "./script.ts";

S(
  "Esc, q, gl, ⌃w h, gg: glance, in the week's pane, on This week's heading",
  k("Escape", "q", "g", "l", "Control+w", "h", "g", "g"),
);
S("b: the week's notes, open to write", k("b"));
S(
  "words, Esc Esc: kept under the heading, the week's buffer made",
  t("blog first, the course when stuck"),
  k("Escape", "Escape"),
);
S("p on This week: two lines, ↵ each", k("p"), t("draft the intro"), k("Enter"), t("call mom"), k("Enter", "Enter"));
S("K on call mom: up a row, the week in your order", row("call mom"), k("K"));
S("b on a week's row, more words, Esc Esc: the notes again, longer", k("b"), t(". Gym twice"), k("Escape", "Escape"));
S("u five times: as it was, nothing on the week", k("u", "u", "u", "u", "u"));
S(
  "⌃w l, gg, b on the Plan, words, Esc Esc: in today's pane, the day's notes, above its lines",
  k("Control+w", "l", "g", "g", "b"),
  t("slow morning"),
  k("Escape", "Escape"),
);
S("u: the day's notes gone", k("u"));
S("x on a plain line of the day: not a to-do, saying so", row("email Sam about the framing"), k("x"));
S("C: a to-do, its circle shows; x: done", k("C", "x"));
S("u u: plain again, as it was", k("u", "u"));
S("O on a line of the day: a line of vim above it, in insert mode", row("email Sam about the framing"), k("O"));
S("words, ⌃w: the last word gone, as in vim", t("phone the bank tomorrow"), k("Control+w"));
S("↵: on the plan above that line, and the next line under the new row", k("Enter"));
S("Esc, ↵ in normal mode: nothing; Esc: the keyboard back", k("Escape", "Enter", "Escape"));
S(
  "⌃w h, o on This week's heading: a line first in the week; words, Esc Esc: on the week",
  k("Control+w", "h", "g", "g", "o"),
  t("gym twice"),
  k("Escape", "Escape"),
);
S("u u: both gone", k("u", "u"));
S(
  "o on This week's heading, two lines with ⇧↵ between, ↵: one row, its list on a line of its own",
  k("Escape", "g", "g", "o"),
  t("working on:"),
  k("Shift+Enter"),
  t("- results for Q2"),
  k("Enter", "Escape", "Escape"),
);
S("u: gone", k("u"));

// ---- Panes (panes.svelte.ts): side by side, as vim's windows; one has the keyboard.
S(
  "⌃w l ⌃w l: from the week's pane past today's to tomorrow's; p, a line, ↵ ↵: on tomorrow",
  k("Control+w", "l", "Control+w", "l", "p"),
  t("pack for the trip"),
  k("Enter", "Enter"),
);
S("⌃w o: only tomorrow's pane, the window a strip again", k("Control+w", "o"));
S("q, ⌃w v: today split in two, in the new one", k("q", "Control+w", "v"));
S("Space, blog, ↵: a thread in the new pane, today in the other", k("Space"), t("blog renamed"), k("Enter"));
S("⌃w h: back in today's pane; ⌃h does nothing more", k("Control+w", "h", "Control+h"));
S("⌃w w: round to the thread's pane", k("Control+w", "w"));
S(
  "⌃w p: back to today's, the one before; ⌃w ⌃p, ⌃ held: the thread's again",
  k("Control+w", "p"),
  k("Control+w", "Control+p"),
);
S("⌃w c: the thread's pane closed, today's alone", k("Control+w", "c"));
S("gl, gl: glance, then back to the one pane", k("g", "l"), k("g", "l"));
