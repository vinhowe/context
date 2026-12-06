// More of the script, after steps.ts (drive.ts loads this second, then pins.ts): the day's own
// thread, moving between days, :finish, and the / filter with the stance preview. New steps go at the end of filter.ts; how actions are written is in script.ts.
import { cmd, k, row, S, t } from "./script.ts";

// ---- The day's own thread (docs/day-threads.md): what's on the day is filed in it
S("c on Fresh: on today's thread", row("Fresh"), k("c"));
S("q: Today, the day's thread, Fresh in it", k("q"));
S("x on Fresh: done today, gathered under closed", row("Fresh"), k("x"));
S("u: not done", k("u"));
// (⌘A first: the entry box keeps whatever an earlier step left in it.)
S(
  "n, a line, ⌘↵: written in the day's thread",
  k("n", "Meta+a"),
  t("email Sam about the framing"),
  k("Meta+Enter"),
  k("Escape", "Escape"),
);
S("K on it: up a row, the day in your order", row("email Sam about the framing"), k("K"));
S("dd on Fresh: off the day", row("Fresh"), k("d", "d"));
S("u: on it again", k("u"));

// ---- Time in a thread not on the day: nothing at Today (the day's thread is what's on it)
S("an unplanned thread gets eleven minutes", row("Newthing"), k("Enter"), { wait: 660000 });
S("q: Today, the day's own thread", k("q"));

// ---- Any day: each its own thread
S("[: yesterday's thread, not made, so its name and nothing in it", k("["));
S("] ]: tomorrow's", k("]", "]"));
S("gt, wd on kid (over tomorrow): on tomorrow's thread", k("g", "t"), row("kid"), k("w", "d"));
S("q: out of the threads view, tomorrow's thread with kid", k("q"));
S("x on kid: that day hasn't come", row("kid"), k("x"));
S("q: back to today", k("q"));
S(
  "into Fresh, n, words, ⌘↵: written in it",
  k("Space"),
  t("fresh"),
  k("Enter", "n", "Meta+a"),
  t("drafted section one"),
  k("Meta+Enter", "Escape", "Escape"),
);
S(":finish in it", cmd("finish"));
S(":defer on a thread: waiting for later days", k("q"), row("Sub one"), k(":"), t("defer fri"), k("Enter"));

// ---- The command line is vim too
S("q, : on a row of today's thread, defer: the line", k("q"), row("email Sam about the framing"), k(":"), t("defer "));
S("Esc: normal mode, still open", k("Escape"));
S("a and a day: typed after it", k("a"), t("fri"));
S("Enter from insert: run", k("Enter"));
S("u: not put off", k("u"));

// ---- The / filter, and the stance preview
S("/ at Today: the line, on everything", k("/"));
S("Esc: not now, the bar closed; into Blog renamed", k("Escape"), k("Space"), t("blog renamed"), k("Enter"));
S("/: the line", k("/"));
S("#>=4 ↵: only 4–5, and the bar says how many", t("#>=4"), k("Enter"));
S("q and back: still filtered", k("q"), k("Space"), t("blog renamed"), k("Enter"));
S("/: the line on the filter", k("/"));
S("a second filter, words", k("Meta+a"), t("entry"), k("Enter"));
S("/ ↑: the filter before (not the one it opened on)", k("/"), k("ArrowUp"));
S("↓: back to the line as it opened", k("ArrowDown"));
S("⌘a ⌫, ↵ on the empty line: no filter", k("Meta+a", "Backspace"), k("Enter"));
S("/ ↑ ↑: back through both", k("/"), k("ArrowUp", "ArrowUp"));
S("⌃n: walks forward", k("Control+n"));
S("⌃p: and back", k("Control+p"));
S("⌘a # ⌃p: only filters starting with what's typed", k("Meta+a"), t("#"), k("Control+p"));
S("Esc: no filter, the bar closed", k("Escape"));
S("/#6: not a stance, and nothing changes", k("/"), t("#6"), k("Enter"));
S("#2 in the entry box: the preview, what the 4–5 self said here", k("n", "Meta+a"), t("#2"), k("Enter"));
S("⌘3: both ends", k("Meta+3"));
S("⌘2: the other side again", k("Meta+2"));
S("#: the picker, and the preview gives way", t("#"));
S("⌫: the preview again", k("Backspace"));
S("⇥: the thread filtered to them", k("Tab"));
S("a #2 entry: the preview goes, hidden by the filter, still filtered", t("framing first"), k("Meta+Enter"));
S("Esc: the outline, filtered", k("Escape"));
S("clicking the filter in the bar at the top: the / line", { click: "button[aria-label^='Change it']" });
S("⌘a ⌫ ↵: everything again", k("Meta+a", "Backspace"), k("Enter"));
