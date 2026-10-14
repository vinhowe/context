// More of the script, after mention.ts (drive.ts loads this last): Today's threads. Recent, by
// attention, each row naming the areas it's in (two at most, the biggest first); By area, by structure: an area's fold
// holds the threads inside it, one in two places says where else (a mirror), a loop has no top
// so each of its threads is one, and quiet areas sit behind one line; an area that's recent shows
// in both. Then an area name's click, gd from a mirror, zR and zM, and weeks later, Recent topped up to
// five, a thread in four areas, j and k in a long entry, an open editor keeping the keyboard, a link dropped on the window, a spaced name after #, links pasted, and the pedals. New steps go at the end of this file; how actions are written is in script.ts.
import { emit, js, k, remote, row, rowBelow, S, scrollFor, t } from "./script.ts";

const MONTH_AGO = Date.parse("2026-09-05T16:00:00.000Z");
const SUMMER = Date.parse("2026-06-01T16:00:00.000Z");
const YESTERDAY = Date.parse("2026-10-02T16:00:00.000Z");
let n = 0;
/** A fact from another device, a minute after the one before it from the same start. */
const ev = (from: number, type: string, data: unknown) => ({
  id: `A${String(n).padStart(2, "0")}`,
  type,
  v: 1,
  at: new Date(from + n++ * 60_000).toISOString(),
  actor: "you",
  device: "other",
  data,
});
/** A thread made on another device, inside `parents`. */
const thread = (from: number, entry: string, text: string, ...parents: string[]) => [
  ev(from, "create", { entry, text }),
  ev(from, "open", { entry }),
  ...parents.map((p) => ev(from, "file", { entry, thread: p })),
];

/** A month ago: Home and Work; Garden in Home; Taxes in both; Receipts in Taxes; Chicken and Egg
 *  holding each other, and nothing else holding them. Two threads untouched since the summer, and
 *  three of yesterday's, in no other. */
const world = [
  ...thread(MONTH_AGO, "home", "Home"),
  ...thread(MONTH_AGO, "work", "Work"),
  ...thread(MONTH_AGO, "gard", "Garden", "home"),
  ...thread(MONTH_AGO, "taxs", "Taxes", "home", "work"),
  ...thread(MONTH_AGO, "rcpt", "Receipts", "taxs"),
  ...thread(MONTH_AGO, "chik", "Chicken"),
  ...thread(MONTH_AGO, "eggs", "Egg", "chik"),
  ev(MONTH_AGO, "file", { entry: "chik", thread: "eggs" }),
  ...thread(SUMMER, "hobb", "Old hobby"),
  ...thread(SUMMER, "trip", "Old trip"),
  ...thread(YESTERDAY, "read", "Reading"),
  ...thread(YESTERDAY, "letr", "Letters"),
  ...thread(YESTERDAY, "cook", "Cooking"),
];

// ---- By area: what's left once Recent has the last week's threads
S(
  "q; another device: threads from yesterday in Recent; from a month ago, By area; the summer's, quiet",
  k("q"),
  emit("store:events", world),
);

// ---- Recent: a thread in two areas names both
S(
  "another device: a receipt written in Receipts; into Recent, naming Home and Work",
  remote("A90", "create", "2026-10-03T14:50:00.000Z", { entry: "plmb", text: "plumber's receipt" }),
  remote("A91", "file", "2026-10-03T14:50:00.000Z", { entry: "plmb", thread: "rcpt" }),
);

// ---- An area's fold: the threads inside it; one in two places says where else
S("l on Home: Garden, and Taxes, also in Work", rowBelow("Home"), k("l"));
S("l on Work: Taxes again, also in Home", rowBelow("Work"), k("l"));
S("j, l: Receipts inside Taxes", k("j", "l"));
S("gd on Taxes (a mirror): into Work, the thread it's shown under", k("g", "d"));

// ---- An area that's recent too: in Recent, and still in By area (the structure stays whole)
S(
  "q: Work, just been in, in Recent (folded); and in By area as it was, its fold still open",
  k("q"),
  ...scrollFor(`document.querySelector('[data-row="areas/work"]')`),
);

// ---- A loop: each of its threads is at the top, and never opens inside itself
S(
  "Chicken and Egg both areas, each also in the other; l on Chicken: Egg; j l: Chicken, which stays folded",
  rowBelow("Chicken"),
  k("l", "j", "l", "j", "l"),
);
S("zM: every fold closed", k("z", "M"));

// ---- Quiet areas: one line, opened like a fold
S("clicking the quiet line: it opens", ...scrollFor(`document.querySelector("[data-entry='quiet']")`), {
  click: "[data-entry='quiet'] button",
});
S("l: steps in, onto the first", k("l"));
S("h: back to the line; h again: folded", k("h"), k("h"));
S("↵ on it: open again", k("Enter"));
S("zR: every fold at Today open; zM: all closed", k("z", "R"));
S("zM", k("z", "M"));

// ---- An area's name, clicked: into it
S(
  "clicking Work on Receipts' row: into Work",
  ...scrollFor(`document.querySelector("button[aria-label='Into Work']")`),
  {
    click: "button[aria-label='Into Work']",
  },
);

/** The clock `n` weeks on, a week at a time (one jump much past three weeks falls short). */
const weeks = (n: number) => Array.from({ length: n }, () => ({ clock: 7 * 24 * 60 * 60_000 }));

// ---- Ten weeks on: nothing in the last week, so Recent keeps the five most recently active, and
// every area is quiet.
S("q, and ten weeks later: Recent topped up to five, every area quiet", k("q"), ...weeks(10));

// ---- A thread in four areas: the two biggest named, and how many more
const busy = Date.parse("2026-12-11T16:00:00.000Z");
S(
  "another device: Errands, in Home, Work, Old hobby and Reading; in Recent: Home, Work +2",
  emit("store:events", [...thread(busy, "errd", "Errands", "hobb", "read", "work", "home")]),
);

// ---- j and k in an editor: by the line as shown, so a long entry's wrapped rows are steps
S(
  "o, a long entry that wraps (in place of Today's draft); Esc, k, then i and a mark: the mark is one shown row up, mid-line",
  k("o", "Meta+a"),
  t("a long entry that goes on and on, well past the width of the sidebar, so that it wraps onto rows"),
  k("Escape", "k", "i"),
  t("^"),
);

// ---- An open editor keeps the keyboard: a click in it stays in it, a click elsewhere saves it
S(
  "⌘↵ that entry; Esc Esc, into Home, and two notes written there",
  k("Meta+Enter", "Escape", "Escape"),
  row("Home"),
  k("Enter", "o"),
  t("first note"),
  k("Meta+Enter"),
  t("second note"),
  k("Meta+Enter", "Escape", "Escape"),
);
S(
  "↵ on the newest, a click in its text, typing: it goes in",
  k("Enter"),
  { click: "main .cm-content" },
  t(" and more"),
);
S("a click on the other note: the edit saved, that one selected", row("first note"));
S(
  "↵ to edit it; the keyboard taken off it some other way: the next key gives it back, then typing goes in",
  k("Enter"),
  js("document.getElementById('app').firstElementChild.focus()"),
  k("x"),
  t(" again"),
);

// ---- A link dropped anywhere: into the entry box, which takes the keyboard
const drop = (where: string, uri: string) =>
  js(`(() => { const dt = new DataTransfer(); dt.setData("text/uri-list", ${JSON.stringify(uri)});
    document.querySelector(${JSON.stringify(where)}).dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true })); })()`);
S(
  "Esc Esc; a link dropped on the outline: at the end of the entry box, which takes the keyboard",
  k("Escape", "Escape"),
  drop("main", "https://example.com/an-article"),
);
S("another dropped on the header: after it, a space between", drop("header", "https://example.com/another"));

// ---- # and a name with spaces, typed word by word without quotes; prose after a # isn't one
S("typing #old ho: the picker finds Old hobby, word by word", t(" #old ho"));
S("↵ picks it: a chip, and what was typed after # gone", k("Enter"));
S("#old hobby is: prose, no thread's next word, so the picker goes", t(" #old hobby is"));

// ---- ⌘V of a link: in it goes, its page's title following; over selected text, it wraps it
const paste = (text: string) =>
  js(`(() => { const dt = new DataTransfer(); dt.setData("text/plain", ${JSON.stringify(text)});
    document.querySelector("footer .cm-content").dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true })); })()`);
S("a link pasted: in it goes, then its page's title: [title](link)", t(" "), paste("https://example.com/an-article"));
S("one with no title to be had: it stays a bare link", t(" "), paste("https://example.com/untitled"));
S(
  "a word selected (⇧← four times), a link pasted: the word becomes the link",
  t(" here"),
  k("Shift+ArrowLeft", "Shift+ArrowLeft", "Shift+ArrowLeft", "Shift+ArrowLeft"),
  paste("https://example.com/x"),
);

// ---- The pedals (main says what a press means): F13 a new task, its name box open; F16 the box to
// pick an earlier one, the last first; F16 with its box open, out of tasks. The tasks are shown at
// the bottom of the screen: the current one's color around it, the last few in a row before it.
// One left unnamed within ten seconds isn't listed.
/** Answer the pedal box as if typed or picked: the task is the newest (or, `first`, the oldest). */
const answer = (kind: "name" | "pick", first: boolean, text = "") =>
  js(`(() => { const tasks = window.__test.log.filter((e) => e.type === "task");
    const t = ${first ? "tasks[0]" : "tasks.at(-1)"};
    window.__test.emit("box:answer", { kind: ${JSON.stringify(kind)}, task: t.id, text: ${JSON.stringify(text)} }); })()`);
S(
  "Esc Esc; F13: a new task (tracking on with it), its color around the screen, its name box open",
  k("Escape", "Escape"),
  emit("pedal", "new"),
);
S(
  "a minute on, F13 again: another, a color apart; the first in the row before it",
  { clock: 60_000 },
  emit("pedal", "new"),
);
S("a minute on, F16: the box lists the earlier tasks, the last one first", { clock: 60_000 }, emit("pedal", "pick"));
S("↵ on it: back to the first task, the second in the row before it now", answer("pick", true));
S("F16 with its box open: out of tasks; the border goes, the row stays", emit("pedal", "untask"));
S("again, out of tasks already: says so", emit("pedal", "untask"));
S("F13: a new task, and its box to name it, the earlier tasks listed too", emit("pedal", "new"));
S("typed into it, ↵: the task is named, in its bubble too", answer("name", false, "check on l"));
S(
  "F16, typed a name nothing's called, ↵ on New task: a new task, so named",
  emit("pedal", "pick"),
  js(`window.__test.emit("box:answer", { kind: "create", text: "make tea" })`),
);
/** The id of a task: the newest, or so many before it. */
const taskBack = (back: number) => `window.__test.log.filter((e) => e.type === "task").at(${String(-1 - back)}).id`;
S(
  "F13, and at once F13 again: the first, left unnamed so soon, isn't in the row",
  emit("pedal", "new"),
  emit("pedal", "new"),
);
S(
  "in its box, back to an earlier task instead: back to it, and the new task is gone",
  js(`window.__test.emit("box:answer", { kind: "pick", task: ${taskBack(3)}, instead: ${taskBack(0)} })`),
);
S(
  "F16, ⌘⌫ on a task: it's dropped, gone from the row",
  emit("pedal", "pick"),
  js(`window.__test.emit("box:answer", { kind: "drop", task: ${taskBack(2)} })`),
);
S("q: Today's log has the day's tasks where they began, several together folded, saying what got the time", k("q"));
S("zR: the tasks' fold opens too, a task's stretches one after another one line", k("z", "R"));
S("zM, G: the last line, the tasks' fold (j and k stop on task lines)", k("z", "M"), k("G"));
S("l opens it; j onto its first task: it replays over the screen", k("l"), k("j"));
S("h: back to the fold, the replay stopped", k("h"));

// ---- Splitting entries off into a thread (S), one or a run (V): named by the first one's first
// words, filed where they were, and you go in.
S(
  "Esc; into Home, G, S: its newest entry split off into a thread named by its first words, and in",
  k("Escape"),
  k("Space"),
  t("home"),
  k("Enter"),
  k("G"),
  k("S"),
);
S("u: undone, the entry back in Home", k("u"));
S("-: back in Home; V k: a run of two, the mode line says VISUAL", k("-"), k("G"), k("V"), k("k"));
S("S: both split off together, named by the first, and in", k("S"));
S("-, V, Esc: the run let go", k("-"), k("V"), k("Escape"));

// ---- Private threads: out of sight from everywhere but themselves, and nothing of the screen
// kept while you're in one.
S(
  "into Home, :private: it says so in the header, and nothing of the screen is kept",
  k("Space"),
  t("home"),
  k("Enter"),
  k(":"),
  t("private"),
  k("Enter"),
);
S("q: Today without Home, nor what's in it in the log", k("q"));
S("gt: the threads without Home", k("g", "t"));
S("q; Space, hom: not found", k("q"), k("Space"), t("hom"));
S("its whole name: there it is", t("e"));
S("↵: in it, everything as before", k("Enter"));
S(":private again: not private any more", k(":"), t("private"), k("Enter"));

// ---- Choosing what to plan: no Suggested at Today, a line under the Plan that opens C's finder.
S("q: no Suggested at Today; the choosing line under the Plan says what there is to plan", k("q"));
S(
  "a click on it: C's finder, up today, planned lately, unsorted, then the threads",
  js(`document.querySelector('button[title="Choose what to plan (C)"]').click()`),
);
S("Esc: closed; C: the same finder", k("Escape"), k("C"));
S("Esc: closed again", k("Escape"));
S("zM: every fold at Today closed", k("z", "M"));

// ---- Stance at Today: the entry's, as anywhere (a 4 or 5 in no thread is hot: first of what's
// unsorted, in C's finder).
S("on second note and more, 4: its stance, the row tinted", row("second note and more"), k("4"));
S("0: cleared", k("0"));
S(
  "on a long entry in no thread, 4: its stance, so it's hot",
  row("a long entry that goes on and on, wel^l past the width of the sidebar, so that it wraps onto rows"),
  k("4"),
);

// ---- Today's sections: a summary line of them, } and { between them, and folding them.
S("q, gg: Today's summary line names each section and how much is in it", k("q"), k("g", "g"));
S("}: the next section's heading", k("}"));
S("} again, then {: back to the heading of the section before", k("}"), k("{"));
S("zf: the section folded to its heading and count, the selection on its heading", k("z", "f"));
S(
  "its chip in the summary line: open again, and on its heading",
  js(`[...document.querySelectorAll("header button")].find((b) => b.title.startsWith("Folded"))?.click()`),
);
S(
  "a click on the Log's heading: folded; zR: every section open again",
  js(
    `[...document.querySelectorAll("main button")].find((b) => b.title === "Fold it (zf)" && b.textContent.startsWith("Log"))?.click()`,
  ),
  k("z", "R"),
);
S("on the next heading, h: folded; l: open again; j: into it", k("}", "h"), k("l"), k("j"));
S(
  "i, typing, then right ⌘⌘ (from another app): back in the edit, not the entry box",
  k("i"),
  t("x"),
  emit("win:summon", { kind: "outline" }),
);
S(
  "Esc Esc, then right ⌘⌘: the outline takes the keyboard (o writes)",
  k("Escape", "Escape"),
  emit("win:summon", { kind: "outline" }),
);

// ---- Writing windows (main/writing.ts): gw opens an entry in one, ⌘⇧↵ makes one of the entry
// box; while one is open, its row says so and isn't edited here.
S("on second note and more, gw: it opens in a writing window", row("second note and more"), k("g", "w"));
S(
  "its window open (main says so): the row says writing; i brings the window up instead",
  js(
    `window.__test.emit("write:open", [window.__test.log.find((e) => e.type === "edit" && e.data.text === "second note and more").data.entry])`,
  ),
  k("Escape", "i"),
);
S(
  "o, a few words, ⌘⇧↵: they're an entry now, open in a window; the box is empty",
  k("o", "Meta+a", "Backspace"),
  t("A longer thought"),
  k("Meta+Shift+Enter"),
);
