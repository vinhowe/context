// More of the script, after steps.ts (drive.ts loads this second, so these steps come last): a
// commitment's aim and what was written, Also, moving between days, and :finish. New steps go at
// the end of this file; how actions are written is in script.ts.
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
S("x on Also: into the plan, done", k("x"));

// ---- Any day
S(
  "another device: yesterday's plan, unsettled",
  remote("R4", "commit", "2026-10-02T23:00:00.000Z", { entry: "blog", day: "2026-10-02" }),
);
S("c on it: on today's plan", row("Blog renamed"), k("c"), k("Enter"));
S("[: yesterday, moved to today (and not done)", k("["));
S("[ again: a day with nothing", k("["));
S("] ]: back to today", k("]", "]"));
S("]: tomorrow", k("]"));
S("dd on Suggested: not tomorrow", row("cap loose note two, with a link"), k("d", "d"));
S("c there: on tomorrow's plan", row("kid"), k("c"), k("Enter"));
S("q: back to today", k("q"));
S("[ and c: that day's over", k("["), k("c"));
S(":finish in a thread", k("Space"), t("fresh"), k("Enter"), cmd("finish"));
// (Job apps, put off until Fri earlier, got time today, so Also shows it: this one has none.)
S("> on a thread with no time today: waiting for later days", k("q"), row("Sub one"), k(">"), t("fri"), k("Enter"));
S("] and x on tomorrow: that day hasn't come", k("]"), row("kid"), k("x"));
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
