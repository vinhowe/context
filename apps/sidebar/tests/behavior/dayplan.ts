// The last of the script: the Plan in time, as the phone lays it out (lib/dayplan.ts). Three things
// planned today from another device (one at a time of day), then J and K move rows, and c says a
// part of the day; then time for an app, said here (:break), moved and taken off. Last, each
// thread's own draft in the entry box, the sidebar following the task, and F putting threads in
// another after the fact; an unnamed task left so, and named later from its line in the log; and
// rows planned alongside (W10).
import { cmd, emit, js, k, row, rowBelow, S, t } from "./script.ts";

/** Facts from another device, planned for today (a day starts at 4am). */
const planned = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("dp1", "create", { entry: "run", text: "Morning run" }),
    f("dp2", "create", { entry: "report", text: "Write the report" }),
    f("dp3", "create", { entry: "ana", text: "Lunch with Ana" }),
    f("dp4", "commit", { entry: "run", day, limit: 30 }),
    f("dp5", "commit", { entry: "report", day, limit: 60 }),
    f("dp6", "commit", { entry: "ana", day, limit: 45, at: "12:30" }),
  ]);
})()`);

S(
  "Esc Esc, q, and today's plan from another device: in time: each row's length, a fixed time too, now above what's next",
  k("Escape", "Escape", "q"),
  planned,
);
S("K on Write the report: up, above Morning run", row("Write the report"), k("K"));
S("J: down again", k("J"));
S("K on Lunch with Ana: up, and no longer at 12:30", row("Lunch with Ana"), k("K"));
S("u: at 12:30 again", k("u"));
S(
  ":commit 30m afternoon on Morning run: the afternoon, waiting for it",
  row("Morning run"),
  cmd("commit 30m afternoon"),
);
S(
  ":commit 14h on Write the report: more planned than the day has left, so the Plan's heading says so, in amber",
  row("Write the report"),
  cmd("commit 14h"),
);

/** What's left of Morning run, said from another device (the phone, after a stop). */
const estimated = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  window.__test.emit("store:events", [
    { id: "dp7", type: "estimate", v: 1, at, actor: "you", device: "other", data: { entry: "run", day, left: 10, at: "00:00" } },
  ]);
})()`);

S("What's left of Morning run said elsewhere: 10m left (of 30m)", estimated);

/** Time for an app, planned on the phone (a break: its own entry, its why or the app's name). */
const aBreak = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("dp8", "create", { entry: "use-1", text: "Instagram" }),
    f("dp9", "commit", { entry: "use-1", day, limit: 15, app: "instagram" }),
  ]);
})()`);

S("Time for an app planned on the phone: no circle, and not counted among what's to get done", aBreak);
S("gg: in the Plan, the break is one slim line, called by its app, with how long", k("g", "g"));
S(
  "x on it: time for an app, nothing to do or plan, and says so",
  js(`document.querySelector('[data-entry="break"] button').click()`),
  k("x"),
);

S("r on Morning run: running, in the strip under the header, until when it would end", row("Morning run"), k("r"));
S("R on Write the report: running alongside, both in the strip", row("Write the report"), k("R"));
S("r on Morning run again: stopped, and what's left of it said", row("Morning run"), k("r"));
S("c on Morning run, worked on: :left, with what's left of it", row("Morning run"), k("c"));
S("Esc Esc: the line goes, nothing said", k("Escape", "Escape"));
S(":left 5m on Morning run: what's left, said", row("Morning run"), cmd("left 5m"));
S("x on Write the report: done, and stopped: out of the strip", row("Write the report"), k("x"));

/** The break line whose app is `app`, clicked. */
const breakLine = (app: string) =>
  js(
    `[...document.querySelectorAll('[data-entry="break"] button')].find((b) => b.textContent.includes(${JSON.stringify(app)})).click()`,
  );

S(
  ":break 20m inst: the name an earlier break used is offered beside the line, and ⇥ takes it",
  k(":"),
  t("break 20m inst"),
  k("Tab"),
);
S("↵: 20m for instagram, a break of its own, a slim line in the Plan", k("Enter"));
S(
  ":break 30m youtube 15m in a breather on Morning run: right after it, 15m into it",
  row("Morning run"),
  cmd("break 30m youtube 15m in a breather"),
);
S(":break 10m tiktok: less than Screen Time can time, and says so", cmd("break 10m tiktok"));
S("J on the youtube break: moved, nothing committed", breakLine("youtube"), k("J"));
S("dd on it: off the plan", breakLine("youtube"), k("d", "d"));
S("u: back, as it was", k("u"));

const toBox = emit("win:summon", { kind: "composer" });
const toOutline = emit("win:summon", { kind: "outline" });

S("A draft at Today, in no thread", toBox, t("half a thought"), toOutline);
S("Space, Groceries: the box is empty there, Today's draft put aside", k("Space"), t("groceries"), k("Enter"));
S("A draft in Groceries", toBox, t("oat milk"), toOutline);
S("q: Today's draft is back", k("q"));
S("Groceries again: its own draft is back", k("Space"), t("groceries"), k("Enter"));

const away = js(`window.dispatchEvent(new Event("blur"))`);
const back = js(`window.dispatchEvent(new Event("focus"))`);

S(
  "Away from the sidebar, F13: a new task, unnamed; the sidebar stays in Groceries, where it was",
  toOutline,
  away,
  emit("pedal", "new"),
  { clock: 600 },
);
S("q: at Today, the box makes the unnamed task's thread", back, k("q"));
S(
  "Writing there, ⌘↵: the task is named by its first words, its thread made with the entry in it; the sidebar stays at Today",
  toBox,
  k("Meta+a"),
  t("sketch the onboarding flow, rough"),
  k("Meta+Enter"),
);
S(
  "F16, Recipes (never yet a task): a task in it; the sidebar stays where it is",
  away,
  emit("box:answer", { kind: "pick", task: "reci" }),
);
S("Into Groceries: only looking; the task is still Recipes'", toOutline, k("Space"), t("groceries"), k("Enter"));
S(
  "Using the sidebar, F16, Home: the task changes, the sidebar stays",
  back,
  emit("box:answer", { kind: "pick", task: "home" }),
);
S("Leaving it: the sidebar stays in Groceries, as you left it", away);

S(
  "In the onboarding thread, F: where its latest task began is offered first",
  back,
  k("Space"),
  t("sketch the onboarding"),
  k("Enter"),
  k("F"),
);
S("↵: it's in that thread now", k("Enter"));
S(
  "gt, Reading in By area, V and j: a run of two threads, Reading and Old hobby",
  k("g", "t"),
  js(`document.querySelector('[data-row="areas/read"] [data-entry]').click()`),
  k("V", "j"),
);
S("F: the finder, to put both in another", k("F"));
S("groc, ↵: both in Groceries, in one undo", t("groc"), k("Enter"));
S("u: out again, both", k("u"));

S("q q, to Today; away, F13: another unnamed task", k("q", "q"), away, emit("pedal", "new"), { clock: 600 });
S(
  "× on “a new thread for this task”, then writing: into no thread, the task left unnamed",
  { click: 'button[title^="The task has no name yet"]' },
  toBox,
  k("Meta+a"),
  t("a loose thought"),
  k("Meta+Enter"),
  toOutline,
);
S(
  "i on a task's line in Today's log: the box to name it, nothing listed to pick instead",
  back,
  k("z", "R", "G"),
  // Up to the nearest task's line.
  Array.from({ length: 40 }, () => ({
    keysIf: ["k"],
    when: `!document.querySelector('[data-entry="task"] > div.absolute')`,
  })),
  k("i"),
);
S(
  "Named in the box: the thread called that, the task in it",
  js(`(() => {
    const open = window.__test.calls.filter((c) => c.startsWith("openBox")).at(-1);
    const { task } = JSON.parse(open.slice("openBox ".length));
    window.__test.emit("box:answer", { kind: "name", task, text: "Recipes" });
  })()`),
);

/** Two more rows on today's plan, from another device: Blog post 2h, Read the paper 1h. */
const twoMore = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("w10a", "create", { entry: "blogpost", text: "Blog post" }),
    f("w10b", "create", { entry: "paper", text: "Read the paper" }),
    f("w10c", "commit", { entry: "blogpost", day, limit: 120 }),
    f("w10d", "commit", { entry: "paper", day, limit: 60 }),
  ]);
})()`);

S("q, and two more rows on today's plan from another device: Blog post 2h, Read the paper 1h", k("q"), twoMore);
S(
  ":with on Read the paper, typing blo: Blog post offered beside the line",
  k("g", "g"),
  row("Read the paper"),
  k(":"),
  t("with blo"),
);
S("⇥, ↵: Read the paper is with Blog post, indented under it, saying so", k("Tab", "Enter"));
S("K on Blog post: up, Read the paper with it", k("g", "g"), row("Blog post"), k("K"));
S("J on Read the paper: out of the group, on its own after it", k("g", "g"), row("Read the paper"), k("J"));
S(":with blog post on it again, then r: both started together", cmd("with Blog post"), k("r"));
S("u, u: not started, and on its own again", k("u", "u"));
S("R on Read the paper, with Blog post again: both started together, alongside", cmd("with Blog post"), k("R"));
S("u, u: not started, and on its own again", k("u", "u"));
S(
  "gg, Blog post, V and j: a run of it and Read the paper; :with, ↵: Read the paper with Blog post",
  k("g", "g"),
  row("Blog post"),
  k("V", "j"),
  cmd("with"),
);
S("u: on its own again", k("u"));
S("gg, Blog post, V and j, r: both started together", k("g", "g"), row("Blog post"), k("V", "j", "r"));
S(
  "Into Groceries; o, words and #pin 1w, then ⌘⇧↵: an entry now, pinned for the week, open in a window",
  k("Escape"),
  k("Space"),
  t("groceries"),
  k("Enter", "o", "Meta+a"),
  t("check the pantry first #pin"),
  t(" 1w"),
  k("Enter", "Meta+Shift+Enter"),
);
S(
  ":today make partner breakfast 20m 8am: on today's plan at 8, in one go",
  k("Escape", "q"),
  cmd("today make partner breakfast 20m 8am"),
);
S("u: gone again, one undo", k("u"));
S(":today Notes 30m with blog post: on the plan, alongside Blog post", cmd("today Notes 30m with blog post"));
S("p: the Plan's add line takes the keyboard", k("p"));
S(
  "a line typed and ↵: on the plan, the add line still there for the next",
  t("email Sam about the framing"),
  k("Enter"),
);
S("another line, 30m: on the plan too", t("rough out the intro 30m"), k("Enter"));
S("↵ on an empty line: the keyboard back to the outline", k("Enter"));
S("u: the last line gone, one undo", k("u"));
S("into Home; p: the entry box, saying on today", k("Space"), t("home"), k("Enter", "p", "Meta+a"));
S("a line and ⌘↵: written in Home, and on today", t("call the plumber"), k("Meta+Enter"));
S("Esc, q: on the Plan", k("Escape", "q"));
S("o, words and #tod: On today offered first", k("o"), t("book the dentist #tod"));
S("↵ then ⌘↵: sent, and on today's plan", k("Enter", "Meta+Enter"));
S(
  "Esc, gg, p on This week: its add line; blog posts 8h ↵: an aim for this week, a new thread",
  k("Escape", "g", "g", "p"),
  t("blog posts 8h"),
  k("Enter"),
);
S("Recipes ↵: the thread of that name, on the week too", t("Recipes"), k("Enter"));
S("↵ on an empty line: the keyboard back", k("Enter"));
S("x on the aim: not something to tick, saying so", k("x"));
S("dd: Recipes off the week", k("d", "d"));
S("u: on the week again", k("u"));
S("u u: both aims undone, the new thread gone (the rest go on as before)", k("u", "u"));
S(
  ":predict on a line of the day: a challenge, what you predicted under it",
  rowBelow("email Sam about the framing"),
  cmd("predict lighter once it's sent"),
);
S("X: its answer line, under it", k("X"));
S("how it went, ↵: as predicted?", t("lighter, and quick"), k("Enter"));
S("y: answered, yes, and the line done", k("y"));
S("u: not answered, not done", k("u"));
S(":predict alone: not a challenge any more", cmd("predict"));
S(
  "Into Home; a on an entry, #recip: the threads offered over the editor",
  k("Escape", "Space"),
  t("home"),
  k("Enter"),
  row("first note again"),
  k("a"),
  t(" #recip"),
);
S("↵: filed in Recipes there and then, the #recip gone from its words", k("Enter"));
S("Esc Esc: saved; u: out of Recipes again", k("Escape", "Escape", "u"));
S(
  "q; r on Blog post, R on Read the paper: both running, Read the paper alongside",
  k("q", "g", "g"),
  row("Blog post"),
  k("r", "g", "g"),
  row("Read the paper"),
  k("R"),
);
S(
  "x on Read the paper: done, and its task leaves, as it ran alongside; Blog post runs on",
  k("g", "g"),
  row("Read the paper"),
  k("x"),
);
S(
  ":today with a long name, then r on it: a thread named by its first words, its words whole inside",
  cmd("today write the intro and fix the examples in the second section 30m"),
  k("g", "g"),
  rowBelow("write the intro and fix the examples in the second section"),
  k("r"),
);
S(
  "back, Space into Groceries, then away: the sidebar stays in Groceries, where you left it",
  back,
  k("Space"),
  t("groceries"),
  k("Enter"),
  away,
);
S("back, q to Today, then away: it stays at Today", back, k("q"), away);
