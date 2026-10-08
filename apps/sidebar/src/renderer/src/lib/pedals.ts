// The pedals, as facts (main tells one press from two: main/pedals.ts). F13: a new task on top of
// the one you're in, its color apart from the last few, with focus tracking on (the pedals assume
// it), and the box to name it (a second press closes it, in main). F16: the box to pick which task
// to go back to, the one before first and chosen; twice, straight back to it: the thread you were
// in when you left it back on screen, and its cue said. The current task is shown around the
// screen (main/border.ts).
import type { BoxAnswer, BoxItem, PedalAct, TaskShown } from "$shared/ipc";
import { newId } from "$shared/ids";
import { titleOf, type Draft, type Model } from "$shared/model";
import { windowWords } from "$shared/attention";
import { freshColor, timeIn, type Task } from "$shared/tasks";
import { store } from "./store.svelte";
import { taskColor } from "./taskcolors";
import { duration, stamp } from "./time";
import { flash } from "./ui.svelte";
import { used } from "./usage";
import { switchTo, view } from "./view.svelte";

/** Chance from the moment of the press, well mixed: as good as random to the eye, and the same
 *  again under the behavior record's clock. */
const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

/** How many tasks the picker lists, newest first. */
const PICKABLE = 30;

async function newTask(): Promise<void> {
  const m = store.model;
  const drafts: Draft[] = m.tracking ? [] : [{ type: "track", data: { on: true } }];
  drafts.push({ type: "task", data: { color: freshColor(m.tasks, pressChance), from: view.current?.id ?? null } });
  await store.append(drafts);
  flash("New task");
}

const nameOf = (m: Model, t: Task): string | null => {
  const e = t.name ? m.get(t.name) : undefined;
  return e && !e.deleted ? titleOf(e) : null;
};

/** What you're back to: the task's name if it has one, and the thread and its last line. */
function cueOf(m: Model, thread: string | null): string {
  const t = thread ? m.get(thread) : undefined;
  const last = t ? m.members(t.id).at(-1) : undefined;
  const where = t ? `${titleOf(t)}${last ? `: ${titleOf(last)}` : ""}` : "";
  const now = m.tasks.current;
  const named = now ? nameOf(m, now) : null;
  return `Back to ${[named, where].filter(Boolean).join(", ") || "what you were doing"}`;
}

async function backTask(): Promise<void> {
  const m = store.model;
  const leaving = m.tasks.current;
  if (!leaving) {
    flash("No task to go back to");
    return;
  }
  await store.append([{ type: "back", data: {} }]);
  const to = leaving.from;
  if (to && m.get(to) && to !== view.current?.id) switchTo(to);
  flash(cueOf(m, to));
}

/** An unnamed task, by when it started and how long it was current: "10:40, 7m". */
const whenOf = (t: Task): string => [stamp(t.at), timeIn(t) ? duration(timeIn(t)) : null].filter(Boolean).join(", ");

/** What unnamed tasks are called: the window most in front while each was current (the window
 *  history, main/attention.ts), else when it started and how long it was. */
async function unnamedNames(tasks: readonly Task[]): Promise<Map<string, string>> {
  const unnamed = tasks.filter((t) => !t.name);
  const tops = await window.sidebar.topWindows(unnamed.map((t) => t.spans));
  return new Map(
    unnamed.map((t, i) => {
      const top = tops[i]?.[0];
      return [t.id, top ? windowWords(top) : whenOf(t)];
    }),
  );
}

/** Picking this goes back one, as F16 twice does. */
const BACK = "back";
/** The color of "what you were doing" before any task. */
const NO_TASK = "#a3a3a3";

/** Going back to what you were doing before any task: the thread you were in, if any. */
function beforeTasks(m: Model, from: string | null): BoxItem {
  const thread = from ? m.get(from) : undefined;
  return { id: BACK, title: thread ? titleOf(thread) : "What you were doing", detail: "", color: NO_TASK };
}

/** A task in the picker: its name, else the window most in front then (`called`), else when it
 *  was; and, after, when it was (unless that's its title) and the thread you were in. */
function described(m: Model, t: Task, called: ReadonlyMap<string, string>): { title: string; detail: string } {
  const name = nameOf(m, t);
  const title = name ?? called.get(t.id) ?? whenOf(t);
  const when = name ? stamp(t.at) : title === whenOf(t) ? null : whenOf(t);
  const from = t.from ? m.get(t.from) : undefined;
  return { title, detail: [when, from ? titleOf(from) : null].filter(Boolean).join(", ") };
}

/** The step back, first: to the task under the current one, or what you were doing before. */
function backItem(m: Model, called: ReadonlyMap<string, string>): BoxItem | null {
  const { stack } = m.tasks;
  const leaving = m.tasks.current;
  if (!leaving) return null;
  const under = stack.length > 1 ? m.tasks.get(stack.at(-2) ?? "") : undefined;
  if (!under) return beforeTasks(m, leaving.from);
  return { id: BACK, ...described(m, under, called), color: taskColor(under.color) };
}

/** The tasks to pick from: the step back first, then the rest newest first. */
async function pickable(m: Model): Promise<BoxItem[]> {
  const skip = new Set(m.tasks.stack.slice(-2));
  const rest = m.tasks
    .list()
    .filter((t) => !skip.has(t.id))
    .reverse()
    .slice(0, PICKABLE);
  const under = m.tasks.get(m.tasks.stack.at(-2) ?? "");
  const called = await unnamedNames(under ? [under, ...rest] : rest);
  const items = rest.map((t) => ({ id: t.id, ...described(m, t, called), color: taskColor(t.color) }));
  const back = backItem(m, called);
  return back ? [back, ...items] : items;
}

function nameBox(): void {
  const t = store.model.tasks.current;
  if (t) window.sidebar.openBox({ kind: "name", task: t.id, color: taskColor(t.color) });
}

export function onPedal(act: PedalAct): void {
  if (act === "new") void newTask().then(nameBox);
  else if (act === "pick") void pickable(store.model).then((items) => window.sidebar.openBox({ kind: "pick", items }));
  else if (act === "back") void backTask();
}

/** What came of the box: a name, as an entry linked to its task; or back to the task picked. */
export async function onBoxAnswer(a: BoxAnswer): Promise<void> {
  const m = store.model;
  if (a.kind === "name") {
    used("pedal.name", "box");
    const entry = newId();
    await store.append([
      { type: "create", data: { entry, text: a.text } },
      { type: "name", data: { task: a.task, entry } },
    ]);
    return;
  }
  if (a.task === BACK) {
    await backTask();
    return;
  }
  const t = m.tasks.get(a.task);
  if (!t) return;
  await store.append([{ type: "back", data: { task: t.id } }]);
  const called = await unnamedNames([t]);
  flash(`Back to ${described(m, t, called).title}`);
}

/** The current task as the border shows it (null: none under way). */
export function shownTask(m: Model): TaskShown | null {
  const t = m.tasks.current;
  return t ? { id: t.id, color: taskColor(t.color), name: nameOf(m, t) } : null;
}
