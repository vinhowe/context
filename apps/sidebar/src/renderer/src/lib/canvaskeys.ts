// Keys on a row standing in for a Canvas item (docs/canvas.md, docs/due.md: under Time to start,
// and in C's finder). It's Canvas's until you act on it: then it's taken up, one undo: an entry of
// yours named by it (its title, and a link to it on Canvas), in a thread for its course (made the
// first time), and that's said with a `take`. What you pressed then acts on that entry, as on any
// row: c plans it, > puts it off until the day you'll start, r starts it, x says it's done, dd is
// not today, F, f or m files it with others (editing it, a stance or a pin needs it taken up first:
// it isn't yours to write in yet). ↵ opens it on Canvas. :mute mutes its course. Moving about is as
// anywhere; anything else says what does work here.
import { newId } from "$shared/ids";
import type { Feature } from "$shared/features";
import type { Draft, Id } from "$shared/model";
import { courseItem, standingFor } from "./canvasview";
import { perform } from "./history";
import type { Binding, Bindings } from "./keys";
import { isRow } from "./outline";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";

/** What acting on an item means: so it's taken up first. */
const TAKES = new Set<Feature>([
  "plan.commit",
  "plan.defer",
  "plan.run",
  "plan.done",
  "plan.done-saying",
  "plan.todo",
  "row.remove",
  "thread.in",
  "file.also",
  "file.move",
]);
/** What doesn't act on the row at all. */
const FREE = new Set<string>(["move", "fold", "nav", "day", "filter", "finder", "help", "escape", "undo", "redo"]);
const free = (f: Feature): boolean =>
  FREE.has(f.split(".")[0] ?? "") ||
  ["line.command", "threads.view", "pins.view", "write.new", "plan.today", "plan.lead"].includes(f);

/** The selected row, if it stands in for something on Canvas: a course's line, or an item. */
function standing(): string | undefined {
  const r = outline.selLine;
  return isRow(r) ? standingFor(r.entry.id) : undefined;
}

/** Take an item up: your entry for it, in its course's thread (made the first time). */
async function takeUp(item: string): Promise<Id | undefined> {
  const m = store.model;
  const i = m.canvas.items.get(item);
  if (!i) return undefined;
  const drafts: Draft[] = [];
  let course = m.canvas.entryOf(m, courseItem(i.course))?.id;
  if (!course) {
    course = newId();
    drafts.push(
      { type: "create", data: { entry: course, text: i.courseName } },
      { type: "open", data: { entry: course } },
      { type: "take", data: { item: courseItem(i.course), entry: course } },
    );
  }
  const entry = newId();
  drafts.push(
    { type: "create", data: { entry, text: `${i.title}\n\n[On Canvas](${i.url})` } },
    { type: "file", data: { entry, thread: course } },
    { type: "take", data: { item, entry } },
  );
  await perform(`take up “${i.title}”`, drafts);
  return entry;
}

/** The entry a row is: itself, or an item from Canvas taken up first (a course's line: none). */
export async function ownEntry(id: Id): Promise<Id | undefined> {
  const item = standingFor(id);
  if (item === undefined) return id;
  return item.startsWith(COURSE) ? undefined : takeUp(item);
}

/** Taken up, then what was pressed, on the entry, in the same place. */
async function takeThen(item: string, run: () => void): Promise<void> {
  const parent = outline.selLine?.key.split("/").slice(0, -1).join("/");
  const entry = await takeUp(item);
  if (!entry) return;
  outline.selectedKey = `${parent ?? ""}/${entry}`;
  run();
}

const HINT = "From Canvas: c, >, r, x, dd or :due takes it up; :mute mutes its course";
const COURSE = "course-";

/** A key on an item: ↵ opens it on Canvas; acting on it takes it up first. */
function onItem(b: Binding, item: string): void {
  const url = store.model.canvas.items.get(item)?.url;
  if (b.f === "row.enter" && url) window.sidebar.openExternal(url);
  else if (TAKES.has(b.f)) void takeThen(item, b.run);
  else flash(HINT);
}

const onStanding = (b: Binding, item: string): void => {
  if (!item.startsWith(COURSE)) onItem(b, item);
};

/** The keys, as they are on a row that stands in for something on Canvas. */
export function onCanvas(bindings: Bindings): Bindings {
  const item = standing();
  if (item === undefined) return bindings;
  const out: Bindings = {};
  for (const [keys, b] of Object.entries(bindings))
    out[keys] = free(b.f) ? b : { f: b.f, run: () => onStanding(b, item) };
  return out;
}

/** :mute on a row from Canvas (or its course's thread): nothing from its course shows; again, back. */
export async function muteCommand(opened?: Id): Promise<void> {
  const m = store.model;
  const id = opened ?? outline.selected?.id;
  const item = id === undefined ? undefined : standingFor(id);
  const course = item ? m.canvas.items.get(item)?.course : id ? m.canvas.courseOf(id) : undefined;
  if (!course) {
    flash("Only something from Canvas has a course to mute", "warn");
    return;
  }
  const on = !m.canvas.isMuted(course);
  await perform(on ? "mute course" : "unmute course", [{ type: "mute", data: { course, on } }]);
  flash(on ? "Its course is muted: :mute again brings it back, u to undo" : "Its course is back, u to undo");
}
