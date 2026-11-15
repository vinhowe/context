// The day's thread, the week's and the month's (docs/day-threads.md): lines filed in today's thread
// from another device (a second thread for the day made there at once, and both are the day's), put
// in order and done; an older build's line, committed, filed into it; time for an app never on it.
// Then each thread's own draft in the entry box, the sidebar following the task, F putting threads
// in another after the fact; :today and #today; the month's and the week's threads in glance, and a
// row moved between them; a challenge answered; and #thread mid-edit.
import { cmd, emit, js, k, row, S, t } from "./script.ts";

/** Lines on today from another device: its own thread for the day, three lines filed in it. */
const planned = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("dp0", "create", { entry: "dayt", text: "today, from the phone" }),
    f("dp0b", "buffer", { thread: "dayt", span: "day", of: day }),
    f("dp1", "create", { entry: "run", text: "Morning run" }),
    f("dp2", "create", { entry: "report", text: "Write the report" }),
    f("dp3", "create", { entry: "ana", text: "Lunch with Ana" }),
    f("dp4", "file", { entry: "run", thread: "dayt" }),
    f("dp5", "file", { entry: "report", thread: "dayt" }),
    f("dp6", "file", { entry: "ana", thread: "dayt" }),
  ]);
})()`);

S(
  "Esc Esc, q, and lines on today from another device, in a thread of its own for the day: both threads are the day's",
  k("Escape", "Escape", "q"),
  planned,
);
S("K on Write the report: up, the day in your order", row("Write the report"), k("K"));
S("J: down again", k("J"));
S("x on Morning run: done today, under closed", row("Morning run"), k("x"));
S("u: not done", k("u"));

/** A line on today from an older build, as a commit: filed into today's thread once it's seen. */
const older = js(`(() => {
  const d = new Date(Date.now() - 4 * 3600e3);
  const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "old", data });
  window.__test.emit("store:events", [
    f("ob1", "create", { entry: "parcel", text: "Pick up the parcel" }),
    f("ob2", "commit", { entry: "parcel", day }),
  ]);
})()`);

S("An older build commits a line to today: filed into today's thread", older);

/** Time for an app, as earlier logs said it (an entry committed with an `app`): history now, as
 *  only the phone's unlock sheet opens an app (the user, 2026-11-05). */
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

S("Time for an app, as an earlier log said it: not on the day, nor in the log", aBreak);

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

/** Two more lines on today from another device: Blog post, Read the paper. */
const twoMore = js(`(() => {
  const at = new Date().toISOString();
  const f = (id, type, data) => ({ id, type, v: 1, at, actor: "you", device: "other", data });
  window.__test.emit("store:events", [
    f("w10a", "create", { entry: "blogpost", text: "Blog post" }),
    f("w10b", "create", { entry: "paper", text: "Read the paper" }),
    f("w10c", "file", { entry: "blogpost", thread: "dayt" }),
    f("w10d", "file", { entry: "paper", thread: "dayt" }),
  ]);
})()`);

S("q, and two more lines on today from another device: Blog post, Read the paper", k("q"), twoMore);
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
S(":today make partner breakfast: on today's thread, in one go", k("Escape", "q"), cmd("today make partner breakfast"));
S("u: gone again, one undo", k("u"));
S("into Home; p: the entry box, saying on today", k("Space"), t("home"), k("Enter", "p", "Meta+a"));
S("a line and ⌘↵: written in Home, and on today", t("call the plumber"), k("Meta+Enter"));
S("Esc, q: on today's thread", k("Escape", "q"));
S("o, words and #tod: On today offered first", k("o"), t("book the dentist #tod"));
S("↵ then ⌘↵: sent, and on today's thread", k("Enter", "Meta+Enter"));
S(
  "Esc, gl, ⌃w h ⌃w h: glance, in the month's pane, its thread not made yet",
  k("Escape", "g", "l", "Control+w", "h", "Control+w", "h"),
);
S(
  "o, blog posts, ⌘↵: the month's thread made, with it in",
  k("o", "Meta+a"),
  t("blog posts"),
  k("Meta+Enter", "Escape", "Escape"),
);
S("ww on it: moved to the week's thread, off the month's", row("blog posts"), k("w", "w"));
S(
  "⌃w l, wd on it: in the week's pane; moved to today's thread, off the week's",
  k("Control+w", "l"),
  row("blog posts"),
  k("w", "d"),
);
S(
  "⌃w l, wm on it: in today's pane; back on the month's, off the day",
  k("Control+w", "l"),
  row("blog posts"),
  k("w", "m"),
);
S("u u u: the moves undone, on the month again", k("u", "u", "u"));
S("gl, q: one pane again, today's thread", k("g", "l", "q"));
S(":predict on a line of the day: a challenge", row("Write the report"), cmd("predict lighter once it's sent"));
S("X: its answer line, under it", k("X"));
S("how it went, ↵: as predicted?", t("lighter, and quick"), k("Enter"));
S("y: answered, yes, and done today", k("y"));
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
  "back, Space into Groceries, then away: the sidebar stays in Groceries, where you left it",
  back,
  k("Space"),
  t("groceries"),
  k("Enter"),
  away,
);
S("back, q to Today, then away: it stays at Today", back, k("q"), away);
