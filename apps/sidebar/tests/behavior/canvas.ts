// Canvas (docs/canvas.md, docs/due.md). The Canvas sync says what's due. Today is the day's own
// thread (2026-11-10), so Canvas's items aren't offered there any more: what's due is in the log,
// for whatever comes next.
import { js, k, S } from "./script.ts";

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
  "Esc Esc, q, and Canvas says what's due: nothing of it at Today, the day's own thread",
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
