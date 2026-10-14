// What the pedals' boxes list: the tasks something waits on you in (waits.ts), the longest waiting
// first; then the earlier tasks to go back to, the most recently current first (so, with none
// waiting, the last one is chosen), each thread once (a named task is a thread: taskthreads.ts);
// then every other live thread, the longest held first (held.ts), so typing finds any of them. Picked,
// a thread goes back to its latest task, or begins one in it (pedals.ts).
import type { Bubble, BoxItem } from "$shared/ipc";
import { titleOf, type Entry, type Model } from "$shared/model";
import type { Task } from "$shared/tasks";
import { recentOf } from "./recency";
import { NO_TASK, taskColor } from "./taskcolors";
import { latestIn, threadOf } from "$shared/taskthreads";
import { callOf, called, fleeting, nameOf, replaySpans, waitedOn, whenOf, type Called } from "./taskwords";
import { duration, stamp } from "./time";
import { view } from "./view.svelte";

type Waited = NonNullable<Bubble["waiting"]>;

/** How many tasks the boxes list, the most recent first (every thread follows them). */
const TASKS_LISTED = 30;

/** A task in the picker: what it's called; after it, when it was (unless that's what it's called)
 *  and the thread you were in when it began. */
function itemOf(m: Model, t: Task, names: ReadonlyMap<string, Called>, waiting: string | null): BoxItem {
  const title = callOf(m, t, names);
  const when = whenOf(t, names.get(t.id)?.ms);
  const shown = nameOf(m, t) ? stamp(t.at) : title === when ? null : when;
  const from = t.from ? m.get(t.from) : undefined;
  const detail = [waiting, shown, from ? titleOf(from) : null].filter(Boolean).join(", ");
  return { id: t.id, title, detail, color: taskColor(t.color), spans: replaySpans(m, t), named: !!nameOf(m, t) };
}

/** A thread not among the tasks listed: in its latest task's color, if it's been one. */
function threadItem(m: Model, t: Entry): BoxItem {
  const task = latestIn(m, t.id);
  const color = task ? taskColor(task.color) : NO_TASK;
  return { id: t.id, title: titleOf(t), detail: "", color, spans: [], named: true };
}

/** Of items called the same (say, two stretches in the same window, or two in one thread), the
 *  first only. */
function onceEach<T extends { title: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((it) => !seen.has(it.title.toLowerCase()) && Boolean(seen.add(it.title.toLowerCase())));
}

/** Something waiting on you in its thread: said first in its detail. */
function waitWords(w: Waited | undefined): string | null {
  if (!w) return null;
  if (w.for === "answer") return "asks you";
  return w.says ?? `waiting ${duration(Math.max(60_000, Date.now() - w.since))}`;
}

export async function pickable(m: Model): Promise<BoxItem[]> {
  const current = m.tasks.current;
  const waits = waitedOn(m);
  const waited = [...waits.keys()].flatMap((id) => (id === current?.id ? [] : (m.tasks.get(id) ?? [])));
  const tasks = [
    ...waited,
    ...m.tasks
      .recent()
      .filter((t) => t.id !== current?.id && !waits.has(t.id))
      .slice(0, TASKS_LISTED),
  ];
  const names = await called(m, tasks);
  // (The current task's thread isn't one to go back to: you're in it.)
  const listed = new Set([...tasks, ...(current ? [current] : [])].flatMap((t) => threadOf(m, t)?.id ?? []));
  const others = recentOf(view.areas.threads, view.areas, Date.now(), Infinity).filter((t) => !listed.has(t.id));
  const items = tasks
    .filter((t) => waits.has(t.id) || !fleeting(m, t, names))
    .map((t) => itemOf(m, t, names, waitWords(waits.get(t.id))));
  // A thread waited on that's never been a task comes first, as itself.
  const waitedThreads = others.filter((t) => waits.has(t.id));
  const rest = others.filter((t) => !waits.has(t.id));
  const first = waitedThreads.map((t) => ({ ...threadItem(m, t), detail: waitWords(waits.get(t.id)) ?? "" }));
  return onceEach([...first, ...items, ...rest.map((t) => threadItem(m, t))]);
}
