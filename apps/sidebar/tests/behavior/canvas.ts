// The end of the script: Canvas (docs/canvas.md). The Canvas sync says what's due; Today's Coming
// up shows a line per course that opens onto its items. They're Canvas's until acted on: c takes
// one up and plans it, > puts another off, dd mutes a course; and a due date moved before the day
// something was put off until shows in amber.
import { js, k, row, S, t } from "./script.ts";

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
  "Esc Esc, q, and Canvas says what's due: Coming up, a line per course, how much and when next",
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
/** Coming up's chip under the title: a click goes there. */
const toComing = js(
  `[...document.querySelectorAll("button")].find((b) => b.innerText.startsWith("Coming up")).click()`,
);

S("Coming up's chip: there", toComing);
S("l on CS 401: its items, each with when it's due", row("CS 401"), k("l"));
S("i on Assignment 08: Canvas's, not yours to write in yet, so a hint", row("Assignment 08"), k("i"));
S("↵: opens it on Canvas", k("Enter"));
S("c: taken up, in a thread for its course, and :commit opens", k("c"));
S("45m ↵: on today's plan, saying when it's due; and planned today in Coming up", t("45m"), k("Enter"));
S(
  "> on Learning log, then mon ↵: taken up and put off until Monday",
  row("Learning log"),
  k(">"),
  t("mon"),
  k("Enter"),
);
S(
  "Canvas moves Learning log's due date to tomorrow: before Monday, so it's due in amber",
  canvas(`[{ ...item("cv3", 1, "Learning log"), id: "cv3b" }]`),
);
S(
  "x on Review the projects: taken up and done, so out of Coming up and done on the plan",
  row("Review the projects"),
  k("x"),
);
S("dd on CS 502: the course muted, out of Coming up", toComing, row("CS 502"), k("d", "d"));
S("u: back", k("u"));
