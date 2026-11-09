// More of the script, after steps.ts (drive.ts loads this second, then pins.ts): a commitment's
// aim and what was written, Also, moving between days, :finish, and the / filter with the stance
// preview. New steps go at the end of filter.ts; how actions are written is in script.ts.
import { cmd, k, remote, row, S, t } from "./script.ts";

// ---- Aims: what done means that day, and what was written
S(
  "c with words: a limit and an aim",
  row("Fresh"),
  k("c"),
  k("Escape", "c", "c"),
  t("commit 45m outline the first three sections"),
  k("Enter"),
);
S("c again: the aim prefilled", k("c"));
S("an edited aim", k("Escape", "c", "c"), t("commit 45m outline the first two sections"), k("Enter"));
S("inside the thread: the aim is an entry, edited", k("Enter"));
// (⌘A first: the entry box keeps whatever an earlier step left in it.)
S("write in it", k("o", "Meta+a"), t("drafted section one"), k("Meta+Enter"), k("Escape", "Escape"));
S("q: the aim and what was written, on the plan row", k("q"));

// ---- Also: what you actually did
S("an unplanned thread gets eleven minutes", row("Newthing"), k("Enter"), { wait: 660000 });
S("q: Also, with its minutes", k("q"));
S("dd on Also: that's time you spent", row("Newthing"), k("d", "d"));
S("C, x on Also: a to-do, into the plan, done", k("C", "x"));

// ---- Any day
S(
  "another device: yesterday's plan, not done: offered from yesterday",
  remote("R4", "commit", "2026-10-02T23:00:00.000Z", { entry: "blog", day: "2026-10-02" }),
);
S("c on it: on today's plan", row("Blog renamed"), k("c"), k("Enter"));
S("[: yesterday, moved to today (and not done)", k("["));
S("[ again: a day with nothing", k("["));
S("] ]: back to today", k("]", "]"));
S("]: tomorrow", k("]"));
S("dd on Suggested: not tomorrow", row("cap loose note two, with a link"), k("d", "d"));
S("c there (in the threads view, over tomorrow): on tomorrow's plan", row("kid"), k("c"), k("Enter"));
S("q: out of the threads view, still tomorrow; q again: back to today", k("q", "q"));
S("[ and c: that day's over", k("["), row("Groceries"), k("c"));
S(":finish in a thread", k("Space"), t("fresh"), k("Enter"), cmd("finish"));
// (Job apps, put off until Fri earlier, got time today, so Also shows it: this one has none.)
S("> on a thread with no time today: waiting for later days", k("q"), row("Sub one"), k(">"), t("fri"), k("Enter"));
S("q, ] and x on tomorrow: that day hasn't come", k("q", "]"), row("kid"), k("x"));
S("q: back to today", k("q"));

// ---- The command line is vim too
S("c on a planned row: the line, in insert mode", row("Fresh"), k("c"));
S("Esc: normal mode, still open", k("Escape"));
S("b cw: change a word of the aim", k("b", "c", "w"), t("parts"));
S("Enter from insert: run", k("Enter"));
S("c, Esc, Enter from normal: run as is", k("c", "Escape", "Enter"));

// ---- Saying what happened
S("X on a plan row: the line on done", row("Fresh"), k("X"));
S("what happened: done, and it's what was written", t("got two sections, intro still weak"), k("Enter"));
S("u: neither", k("u"));
S(":done in a thread, with words", k("Space"), t("kid"), k("Enter"), cmd("done asked about the lease"));
S("q: on the plan, done, with what happened", k("q"));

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
S("#2 in the entry box: the preview, what the 4–5 self said here", k("o", "Meta+a"), t("#2"), k("Enter"));
S("⌘3: both ends", k("Meta+3"));
S("⌘2: the other side again", k("Meta+2"));
S("#: the picker, and the preview gives way", t("#"));
S("⌫: the preview again", k("Backspace"));
S("⇥: the thread filtered to them", k("Tab"));
S("a #2 entry: the preview goes, hidden by the filter, still filtered", t("framing first"), k("Meta+Enter"));
S("Esc: the outline, filtered", k("Escape"));
S("clicking the filter in the bar at the top: the / line", { click: "button[title^='Change it']" });
S("⌘a ⌫ ↵: everything again", k("Meta+a", "Backspace"), k("Enter"));
