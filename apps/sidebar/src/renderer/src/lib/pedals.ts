// The pedals, as facts (main tells what a press means: main/pedals.ts). F13: a new task, current
// from now, its color apart from the last few, with focus tracking on (the pedals assume it), and
// the box to name it, or to go back to an earlier task instead, the new one dropped (pressed
// again while it's open, it closes, in main). F16: the box to pick an earlier task to go back to,
// the last one first and chosen; pressed again while it's open, out of tasks altogether
// ("untasked"). Either box drops a task that was a mistake (⌘⌫). A named task is a thread
// (taskthreads.ts): the boxes list each thread once, by its latest time, then threads never yet
// a task. The tasks are shown at the bottom of the screen (main/border.ts), what they're called
// by taskwords.ts; short ones left unnamed aren't listed.
import type { BoxAnswer, BoxItem, PedalAct } from "$shared/ipc";
import { titleOf, type Draft, type Entry, type Model } from "$shared/model";
import { freshColor, type Task } from "$shared/tasks";
import { store } from "./store.svelte";
import { taskColor } from "./taskcolors";
import { callOf, called, fleeting, nameOf, spansOf, whenOf, type Called } from "./taskwords";
import { stamp } from "./time";
import { asThread, naming, threadOf } from "./taskthreads";
import { recentOf } from "./recency";
import { flash } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

/** Chance from the moment of the press, well mixed: as good as random to the eye, and the same
 *  again under the behavior record's clock. */
const pressChance = (): number => (Math.imul(Date.now() % 2 ** 31, 2654435761) >>> 0) / 2 ** 32;

/** How many tasks the picker lists, the most recent first. */
const PICKABLE = 30;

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

/** A task in the picker: what it's called; after it, when it was (unless that's what it's called)
 *  and the thread you were in when it began. */
function itemOf(m: Model, t: Task, names: ReadonlyMap<string, Called>): BoxItem {
  const title = callOf(m, t, names);
  const when = whenOf(t, names.get(t.id)?.ms);
  const shown = nameOf(m, t) ? stamp(t.at) : title === when ? null : when;
  const from = t.from ? m.get(t.from) : undefined;
  const detail = [shown, from ? titleOf(from) : null].filter(Boolean).join(", ");
  return { id: t.id, title, detail, color: taskColor(t.color), spans: spansOf(m, t) };
}

/** Of tasks called the same (say, two stretches in the same window, or two in one thread), the
 *  most recent only. */
function onceEach<T extends { title: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((it) => !seen.has(it.title.toLowerCase()) && Boolean(seen.add(it.title.toLowerCase())));
}

/** A thread that's never been a task, in the picker: picked, a task begins in it. */
const threadItem = (t: Entry): BoxItem => ({ id: t.id, title: titleOf(t), detail: "", color: NO_TASK, spans: [] });
/** A thread's color in the picker before it's been a task (it gets one then). */
const NO_TASK = "#8a8a8a";

/** The earlier tasks to go back to, the most recently current first (so the last one is chosen),
 *  each thread once; then the threads never yet a task, the longest held first. */
async function pickable(m: Model): Promise<BoxItem[]> {
  const current = m.tasks.current;
  const tasks = m.tasks
    .recent()
    .filter((t) => t.id !== current?.id)
    .slice(0, PICKABLE);
  const names = await called(m, tasks);
  const tasked = new Set(m.tasks.list().flatMap((t) => threadOf(m, t)?.id ?? []));
  const others = recentOf(view.areas.threads, view.areas, Date.now(), Infinity).filter((t) => !tasked.has(t.id));
  const items = onceEach(tasks.filter((t) => !fleeting(m, t, names)).map((t) => itemOf(m, t, names)));
  return onceEach([...items, ...others.map(threadItem)]).slice(0, PICKABLE);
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

/** Back to the task picked (a thread that's never been one: a task in it); from the box naming a
 *  task just begun, that one goes. A task named before names were threads becomes one. */
async function goBack(task: string, instead?: string): Promise<void> {
  const m = store.model;
  const t = m.tasks.get(task);
  if (instead) used("pedal.instead", "box");
  const thread = t ? undefined : m.get(task);
  if (thread) return intoThread(thread, instead);
  if (!t) return;
  await store.append([
    { type: "back", data: { task: t.id } },
    ...(instead ? [{ type: "drop" as const, data: { task: instead } }] : []),
    ...asThread(m, t),
  ]);
  flash(`Back to ${callOf(m, t, await called(m, [t]))}`);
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
