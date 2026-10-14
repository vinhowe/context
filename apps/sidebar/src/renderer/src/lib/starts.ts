// Starting and stopping rows of the day's plan (W11–W14, docs/working-on-the-plan.md): tasks are
// the only tracking, and a row runs while a task named by it is current. r starts a row: its
// latest task back, or a task begun and named by it (the row made a thread if it isn't one), the
// only current one; R, alongside those current. r on a running row: its tasks leave. Each is one
// batch with when it was said, and undoable (unlike a pedal or a focus, which are moving around).
import { freshColor } from "$shared/tasks";
import { newId } from "$shared/ids";
import { isThread, titleOf, type Draft, type Entry, type Id } from "$shared/model";
import { perform } from "./history";
import { pressChance } from "$shared/taskthreads";
import { store } from "./store.svelte";
import { firstWords } from "./threadname";

/** The fact that makes `entry`'s task current at `at`, alongside those current or not. */
function startOf(entry: Id, alongside: boolean, at: string): Draft {
  const m = store.model;
  const with_ = alongside ? { alongside: true } : {};
  const latest = m.tasks.namedBy(entry).at(-1);
  if (latest) return { type: "back", data: { task: latest.id, at, ...with_ } };
  const color = freshColor(m.tasks, pressChance);
  return { type: "task", data: { color, from: m.current?.id ?? null, at, name: entry, ...with_ } };
}

/** A row started that isn't a thread yet becomes one (a named task is a thread), named by its
 *  first words; what it says, if that's more than the name, stays whole as the thread's first entry
 *  (words and pictures), never cut down to a name and notes. Said on its own, before: there's no
 *  fact for "not a thread again", so undoing the start leaves it one. */
function asThread(e: Entry): Draft[] {
  const name = firstWords(titleOf(e)) || titleOf(e);
  const opened: Draft = { type: "open", data: { entry: e.id } };
  if (e.text.trim() === name && !e.attachments.length) return [opened];
  const note = newId();
  const pictures = e.attachments.length ? { attachments: [...e.attachments] } : {};
  return [
    { type: "create", data: { entry: note, text: e.text, ...pictures } },
    { type: "file", data: { entry: note, thread: e.id } },
    { type: "edit", data: { entry: e.id, text: name } },
    opened,
  ];
}

async function asThreads(entries: readonly Id[]): Promise<void> {
  const plain = entries.flatMap((id) => {
    const e = store.model.get(id);
    return e && !isThread(e) ? [e] : [];
  });
  if (plain.length) await store.append(plain.flatMap(asThread));
}

/** r: these rows started now, the first a switch (none: alongside), the rest alongside it (a group
 *  started together, W10). */
export async function start(entries: readonly Id[], alongside = false, before: Draft[] = []): Promise<string[]> {
  await asThreads(entries);
  const at = new Date().toISOString();
  const drafts = entries.map((e, i) => startOf(e, alongside || i > 0, at));
  return perform(before.length ? "keep going" : "start", [...before, ...drafts], { tasks: true });
}

/** r on a running row: its tasks aren't current any more. */
export function stop(entry: Id): Promise<string[]> {
  const at = new Date().toISOString();
  const drafts = store.model.tasks.currents
    .filter((t) => t.name === entry)
    .map((t): Draft => ({ type: "leave", data: { task: t.id, at } }));
  return perform("stop", drafts, { tasks: true });
}
