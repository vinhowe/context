// Last, the week's and the day's threads (docs/day-threads.md), reached by glance (gl: the month,
// the week, today, tomorrow and the day after, as panes): notes written with b (making the thread
// if it isn't made yet), lines written with o, in your order with J and K; one undo each. Then panes
// as vim's windows.
import { k, row, S, t } from "./script.ts";

S("Esc, q, gl, ⌃w h: glance, in the week's pane", k("Escape", "q", "g", "l", "Control+w", "h"));
S("b: the week's thread made, its notes open to write", k("b"));
S("words, Esc Esc: the week's notes, at its top", t("blog first, the course when stuck"), k("Escape", "Escape"));
S("o, a line, ⌘↵: in the week's thread", k("o", "Meta+a"), t("draft the intro"), k("Meta+Enter", "Escape", "Escape"));
S("o, another, ⌘↵", k("o", "Meta+a"), t("call mom"), k("Meta+Enter", "Escape", "Escape"));
S("K on call mom: up a row, the week in your order", row("call mom"), k("K"));
S("u four times: the order and both lines gone, the notes kept", k("u", "u", "u", "u"));
S(
  "⌃w l, b, words, Esc Esc: in today's pane, the day's notes",
  k("Control+w", "l", "b"),
  t("slow morning"),
  k("Escape", "Escape"),
);
S("u: the day's notes as they were", k("u"));

// ---- Panes (panes.svelte.ts): side by side, as vim's windows; one has the keyboard.
S(
  "⌃w l: tomorrow's pane; o, a line, ⌘↵: in tomorrow's thread",
  k("Control+w", "l", "o", "Meta+a"),
  t("pack for the trip"),
  k("Meta+Enter", "Escape", "Escape"),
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
