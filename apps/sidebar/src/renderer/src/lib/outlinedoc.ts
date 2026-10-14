// The outline, as first tried (docs/outline.md: read-only, to see how it feels): a thread as one
// markdown text. On top, what's placed: its notes. A quiet line. Then what's captured: each entry a
// block ("- " and its first line, its other lines under it), a thread inside one level deeper with
// its newest ten; crossed off "[x]", due "@oct20", a lead "~5d". Nothing here is stored.
import { dueOf } from "$shared/due";
import { bodyOf, type Entry, type Model } from "$shared/model";

/** The quiet line between what's placed and what's captured (markdown's rule). */
const CAPTURED = "---";
/** How many of a thread inside's entries show under it. */
const INSIDE = 10;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const dayWords = (day: string): string => {
  const [, mm = "1", dd = "1"] = day.split("-");
  return `${MONTHS[Number(mm) - 1] ?? ""}${String(Number(dd))}`;
};

/** What's said of it, after its first line: when it's due, and the lead if you said one. */
function markers(m: Model, e: Entry): string {
  const d = dueOf(m, e.id);
  if (!d) return "";
  return ` @${dayWords(d.day)}${d.lead === undefined ? "" : ` ~${String(d.lead)}d`}`;
}

function block(m: Model, e: Entry, depth: number): string[] {
  const pad = "  ".repeat(depth);
  const [first = "", ...rest] = e.text.split("\n");
  const head = `${pad}- ${e.crossed ? "[x] " : ""}${first}${markers(m, e)}`;
  const body = rest.map((line) => (line.trim() ? `${pad}  ${line}` : ""));
  const inside = e.members.size > 0 && depth === 0 ? m.members(e.id).slice(-INSIDE) : [];
  return [head, ...body, ...inside.flatMap((k) => block(m, k, depth + 1))];
}

export function outlineDoc(m: Model, thread: Entry): string {
  const placed = bodyOf(thread).trim();
  const captured = m.members(thread.id).flatMap((e) => block(m, e, 0));
  return [placed || "_(nothing placed yet)_", "", CAPTURED, "", ...captured].join("\n");
}
