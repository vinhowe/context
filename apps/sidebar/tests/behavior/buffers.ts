// Last, the week's and the day's threads (docs/day-threads.md). First collapsed glance, the strip's
// top: each a fold, the week and today open on arriving, ↵ on a heading into that thread. Then
// glance wide (gl: the month, the week, today, tomorrow and the day after, as panes): notes written
// with b (making the thread if it isn't made yet), lines written with o, in your order with J and K;
// one undo each. Then panes as vim's windows.
import { k, row, S, t } from "./script.ts";

S("Esc, q: glance, the week and today open, the month, yesterday and the next two days folded", k("Escape", "q"));
S("gg, l: the month opens", k("g", "g", "l"));
S("h: the month folded again", k("h"));
S("j, ↵: into the week's thread on its own, not made yet", k("j", "Enter"));
S("q: glance again", k("q"));
S(
  "n, a line, ⌘↵: written in today's thread, the section you're in",
  k("n", "Meta+a"),
  t("water the plants"),
  k("Meta+Enter", "Escape", "Escape"),
);
S("u: gone again", k("u"));
S("gl: glance wide; gl again: collapsed glance back, as it was", k("g", "l"), k("g", "l"));

S(
  "Esc, q, gl, ⌃w k twice: glance, past yesterday into the week's pane",
  k("Escape", "q", "g", "l", "Control+w", "k", "Control+w", "k"),
);
S("b: the week's thread made, its notes open to write", k("b"));
S("words, Esc Esc: the week's notes, at its top", t("blog first, the course when stuck"), k("Escape", "Escape"));
S("n, a line, ⌘↵: in the week's thread", k("n", "Meta+a"), t("draft the intro"), k("Meta+Enter", "Escape", "Escape"));
S("n, another, ⌘↵", k("n", "Meta+a"), t("call mom"), k("Meta+Enter", "Escape", "Escape"));
S("K on call mom: up a row, the week in your order", row("call mom"), k("K"));
S("u four times: the order and both lines gone, the notes kept", k("u", "u", "u", "u"));
S(
  "⌃w j twice, b, words, Esc Esc: past yesterday into today's pane, the day's notes",
  k("Control+w", "j", "Control+w", "j", "b"),
  t("slow morning"),
  k("Escape", "Escape"),
);
S("u: the day's notes as they were", k("u"));

// ---- Panes (panes.svelte.ts): stacked, as vim's windows, each live; one has the keyboard.
S(
  "⌃w j: tomorrow's pane; n, a line, ⌘↵: in tomorrow's thread",
  k("Control+w", "j", "n", "Meta+a"),
  t("pack for the trip"),
  k("Meta+Enter", "Escape", "Escape"),
);
S("⌃w o: only tomorrow's pane", k("Control+w", "o"));
S("q, ⌃w s: today split in two, in the new one, below", k("q", "Control+w", "s"));
S("Space, blog, ↵: a thread in the new pane, today in the other", k("Space"), t("blog renamed"), k("Enter"));
S("⌃w k: back in today's pane; ⌃k does nothing more", k("Control+w", "k", "Control+k"));
S("⌃w w: round to the thread's pane", k("Control+w", "w"));
S(
  "⌃w p: back to today's, the one before; ⌃w ⌃p, ⌃ held: the thread's again",
  k("Control+w", "p"),
  k("Control+w", "Control+p"),
);
S("⌃w c: the thread's pane closed, today's alone", k("Control+w", "c"));
S("gl, gl: glance, then back to the one pane", k("g", "l"), k("g", "l"));
