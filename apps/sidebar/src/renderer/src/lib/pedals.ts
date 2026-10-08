// The pedals, as facts (main tells one press from two: main/pedals.ts). F13: a new task on top of
// the one you're in, its color apart from the last few, with focus tracking on (the pedals assume
// it), and the box to name it (a second press closes it, in main). F16: the box to pick which task
// to go back to, the one before first and chosen; twice, straight back to it: the thread you were
// in when you left it back on screen, and its cue said. The current task is shown around the
// screen (main/border.ts).
import type { BoxAnswer, BoxItem, PedalAct, TaskShown } from "$shared/ipc";
import { newId } from "$shared/ids";
import { titleOf, type Draft, type Model } from "$shared/model";
import { freshColor, type Task } from "$shared/tasks";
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
const unnamed = (t: Task): string => [stamp(t.at), t.ms ? duration(t.ms) : null].filter(Boolean).join(", ");

/** Picking this goes back one, as F16 twice does. */
const BACK = "back";
/** The color of "what you were doing" before any task. */
const NO_TASK = "#a3a3a3";

/** Going back to what you were doing before any task: the thread you were in, if any. */
function beforeTasks(m: Model, from: string | null): BoxItem {
  const thread = from ? m.get(from) : undefined;
  return { id: BACK, title: thread ? titleOf(thread) : "What you were doing", detail: "", color: NO_TASK };
}

/** The step back, first: to the task under the current one, or what you were doing before. */
function backItem(m: Model): BoxItem | null {
  const { stack } = m.tasks;
  const leaving = m.tasks.current;
  if (!leaving) return null;
  const under = stack.length > 1 ? m.tasks.get(stack.at(-2) ?? "") : undefined;
  if (!under) return beforeTasks(m, leaving.from);
  const thread = leaving.from ? m.get(leaving.from) : undefined;
  const title = nameOf(m, under) ?? unnamed(under);
  return { id: BACK, title, detail: thread ? titleOf(thread) : "", color: taskColor(under.color) };
}

/** The tasks to pick from: the step back first, then the rest newest first. */
function pickable(m: Model): BoxItem[] {
  const skip = new Set(m.tasks.stack.slice(-2));
  const rest = m.tasks
    .list()
    .filter((t) => !skip.has(t.id))
    .reverse()
    .slice(0, PICKABLE)
    .map((t) => {
      const from = t.from ? m.get(t.from) : undefined;
      const name = nameOf(m, t);
      // A named task says when it started here; an unnamed one already says it in its title.
      const detail = [name ? stamp(t.at) : null, from ? titleOf(from) : null].filter(Boolean).join(", ");
      return { id: t.id, title: name ?? unnamed(t), detail, color: taskColor(t.color) };
    });
  const back = backItem(m);
  return back ? [back, ...rest] : rest;
}

function nameBox(): void {
  const t = store.model.tasks.current;
  if (t) window.sidebar.openBox({ kind: "name", task: t.id, color: taskColor(t.color) });
}

export function onPedal(act: PedalAct): void {
  if (act === "new") void newTask().then(nameBox);
  else if (act === "pick") window.sidebar.openBox({ kind: "pick", items: pickable(store.model) });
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
  flash(`Back to ${nameOf(m, t) ?? `the task from ${stamp(t.at)}`}`);
}

/** The current task as the border shows it (null: none under way). */
export function shownTask(m: Model): TaskShown | null {
  const t = m.tasks.current;
  return t ? { color: taskColor(t.color), name: nameOf(m, t) } : null;
}
