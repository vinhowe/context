// The pedals, as facts (main tells what a press means: main/pedals.ts). F13: a new task, current
// from now, its color apart from the last few, with focus tracking on (the pedals assume it), and
// the box to name it, or to go back to an earlier task instead, the new one dropped (pressed
// again while it's open, it closes, in main). F16: the box to pick an earlier task to go back to,
// the last one first and chosen; pressed again while it's open, out of tasks altogether
// ("untasked"). Either box drops a task that was a mistake (⌘⌫). A named task is a thread
// (taskthreads.ts): the boxes list each thread once, by its latest time, then threads never yet
// a task. The tasks are shown at the bottom of the screen (main/border.ts), what they're called
// by taskwords.ts; short ones left unnamed aren't listed.
import type { BoxAnswer, PedalAct } from "$shared/ipc";
import { titleOf, type Draft, type Entry, type Id } from "$shared/model";
import { freshColor } from "$shared/tasks";
import { store } from "./store.svelte";
import { taskColor } from "./taskcolors";
import { callOf, called } from "./taskwords";
import { asThread, latestIn, naming, threadOf } from "./taskthreads";
import { pickable } from "./taskpicker";
import { flash } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

/** Chance from the moment of the press, well mixed: as good as random to the eye, and the same
 *  again under the behavior record's clock. */
const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

async function newTask(): Promise<void> {
  const m = store.model;
  const drafts: Draft[] = m.tracking ? [] : [{ type: "track", data: { on: true } }];
  drafts.push({ type: "task", data: { color: freshColor(m.tasks, pressChance), from: view.current?.id ?? null } });
  await store.append(drafts);
  flash("New task");
  const t = store.model.tasks.current;
  if (!t) return;
  const items = await pickable(store.model);
  window.sidebar.openBox({ kind: "name", task: t.id, color: taskColor(t.color), items });
}

async function untask(): Promise<void> {
  if (!store.model.tasks.current) {
    flash("Not in a task");
    return;
  }
  await store.append([{ type: "back", data: {} }]);
  flash("Out of tasks");
}

export function onPedal(act: PedalAct): void {
  if (act === "new") void newTask();
  else if (act === "pick") void pickable(store.model).then((items) => window.sidebar.openBox({ kind: "pick", items }));
  else if (act === "untask") void untask();
}

/** A new task, named as typed in the picker (nothing there was called that): in the thread
 *  called that, or a new one. A task's id is its fact's, so the name follows once it's
 *  recorded. */
async function newNamedTask(text: string): Promise<void> {
  const m = store.model;
  const drafts: Draft[] = m.tracking ? [] : [{ type: "track", data: { on: true } }];
  drafts.push({ type: "task", data: { color: freshColor(m.tasks, pressChance), from: view.current?.id ?? null } });
  const task = (await store.append(drafts)).at(-1);
  if (!task) return;
  await nameTask(task, text);
  flash(`New task: ${text}`);
}

const nameTask = (task: string, text: string): Promise<string[]> =>
  store.append(naming(store.model, task, text).drafts);

/** A thread picked that's never been a task: the task just begun is named by it, or (from the
 *  picker) a task begins in it. */
async function intoThread(thread: Entry, instead?: string): Promise<void> {
  if (!instead) return newNamedTask(titleOf(thread));
  await store.append([{ type: "name", data: { task: instead, entry: thread.id } }]);
  flash(`New task: ${titleOf(thread)}`);
}

/** Back to the task picked (a thread: back to its latest task, or one begun in it); from the box
 *  naming a task just begun, that one goes. A task named before names were threads becomes one. */
async function goBack(task: string, instead?: string): Promise<void> {
  const m = store.model;
  const t = m.tasks.get(task);
  if (instead) used("pedal.instead", "box");
  const thread = t ? undefined : m.get(task);
  const latest = thread && latestIn(m, thread.id);
  if (latest) return goBack(latest.id, instead);
  if (thread) return intoThread(thread, instead);
  if (!t) return;
  await store.append([
    { type: "back", data: { task: t.id } },
    ...(instead ? [{ type: "drop" as const, data: { task: instead } }] : []),
    ...asThread(m, t),
  ]);
  flash(`Back to ${callOf(m, t, await called(m, [t]))}`);
}

/** i on a task's line in the log: the box to name it, or name it again (another thread). It lists
 *  nothing, so nothing is gone back to instead (that would drop the task). */
export function nameLater(task: Id): void {
  const t = store.model.tasks.get(task);
  if (t) window.sidebar.openBox({ kind: "name", task, color: taskColor(t.color), items: [] });
}

/** Being in a thread (the sidebar going into one with focus tracking on, Claude's hook, ⌥Tab):
 *  starting there, as a pedal and a pick would: back to the thread's latest task, or a task begun
 *  in it and named by it. `from`: the thread you were in before. Nothing, if it's the task's own. */
export async function taskFor(thread: Id, from: Id | null): Promise<void> {
  const m = store.model;
  const current = m.tasks.current;
  if (current && threadOf(m, current)?.id === thread) return;
  const latest = latestIn(m, thread);
  if (latest) {
    await store.append([{ type: "back", data: { task: latest.id } }, ...asThread(m, latest)]);
    return;
  }
  const task = (await store.append([{ type: "task", data: { color: freshColor(m.tasks, pressChance), from } }])).at(-1);
  if (task) await store.append([{ type: "name", data: { task, entry: thread } }]);
}

async function dropTask(task: string): Promise<void> {
  const m = store.model;
  const t = m.tasks.get(task);
  if (!t) return;
  used("pedal.drop", "box");
  const was = callOf(m, t, await called(m, [t]));
  await store.append([{ type: "drop", data: { task } }]);
  flash(`Dropped ${was}`);
}

/** What came of the box: a name, as an entry linked to its task; a new task, named; back to the
 *  task picked; or a task dropped. */
export async function onBoxAnswer(a: BoxAnswer): Promise<void> {
  if (a.kind === "create") {
    used("pedal.create", "box");
    await newNamedTask(a.text);
  } else if (a.kind === "name") {
    used("pedal.name", "box");
    await nameTask(a.task, a.text);
  } else if (a.kind === "drop") await dropTask(a.task);
  else await goBack(a.task, a.instead);
}
