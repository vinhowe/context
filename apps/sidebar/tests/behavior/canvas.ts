// Canvas (docs/canvas.md, docs/due.md). The Canvas sync says what's due. What's within three days
// is under Time to start; what's due within the week needs a start, in C's finder (⌥↵ sets it with
// :lead). They're Canvas's until acted on: c takes one up and plans it, > puts another off, x says
// it's done; :mute mutes a course.
import { cmd, js, k, row, S, t } from "./script.ts";

/** What the Canvas sync would write: `canvas` facts, due `n` days from today at 11:59pm. */
const canvas = (facts: string): ReturnType<typeof js> =>
  js(`(() => {
  const due = (n) => { const d = new Date(Date.now() - 4 * 3600e3); d.setDate(d.getDate() + n); d.setHours(23, 59, 0, 0); return d.toISOString(); };
  const at = new Date().toISOString();
  const item = (id, n, title, more) => ({ id, type: "canvas", v: 1, at, actor: "canvas", device: "canvas", data: {
    item: "assignment-" + title.toLowerCase().replaceAll(" ", "-"), course: "452", courseName: "CS 401: Database Systems", title,
    due: due(n), url: "https://canvas.test/courses/452/assignments/" + id, submitted: false, ...more } });
  window.__test.emit("store:events", ${facts});
})()`);

S(
  "Esc Esc, q, and Canvas says what's due: within three days, under Time to start; Learning log needs a start",
  k("Escape", "Escape", "q"),
  canvas(`[
    item("cv1", 2, "Assignment 08"),
    item("cv2", 2, "Review the projects"),
    item("cv3", 5, "Learning log"),
    item("cv4", 20, "Far off"),
    item("cv5", 1, "Handed in", { submitted: true }),
    item("cv6", 3, "Problem set 4", { course: "522", courseName: "CS 502: Machine Learning" }),
  ]`),
);
S("C: the finder, Learning log first: needs a start, when it's due, its course", k("C"));
S(
  "⌥↵ on it: :lead 3d; 5d ↵: taken up, a start five days before it's due, so it's time to start",
  k("Alt+Enter"),
  k("Backspace", "Backspace"),
  t("5d"),
  k("Enter"),
);
S("i on Assignment 08: Canvas's, not yours to write in yet, so a hint", row("Assignment 08"), k("i"));
S("↵: opens it on Canvas", k("Enter"));
S("c: taken up, in a thread for its course, and :commit opens", k("c"));
S("45m ↵: on today's plan, saying when it's due", t("45m"), k("Enter"));
S(
  "> on Review the projects, then mon ↵: taken up and put off until Monday, out of Time to start",
  row("Review the projects"),
  k(">"),
  t("mon"),
  k("Enter"),
);
S(
  "Canvas moves Review the projects' due date to tomorrow; C: due soon, starting Monday",
  canvas(`[{ ...item("cv2", 1, "Review the projects"), id: "cv2b" }]`),
  k("C"),
);
S("Esc; x on Problem set 4: taken up and done, under Done", k("Escape", "g", "g"), row("Problem set 4"), k("x"));
S(":mute on it: CS 502 muted", cmd("mute"));
S("u: back", k("u"));
