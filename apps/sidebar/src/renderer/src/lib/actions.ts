// Intent → facts. Each action is a small batch of drafts appended atomically.
import { onDay } from "$shared/daythreads";
import { newId } from "$shared/ids";
import type { Draft, Id, Outcome, Stance } from "$shared/model";
import { store } from "./store.svelte";
import { perform } from "./history";
import { pinOnSend } from "./pinning";

/** A new thread, open: for planning, unless you say otherwise (+, openkeys.ts). `parent`: filed
 *  inside that thread. (Going there is a visit of its own: view.svelte.ts.) */
export async function newThread(name: string, { parent }: { parent?: Id } = {}): Promise<Id> {
  const id = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry: id, text: name } }];
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  await perform(`new thread “${name}”`, drafts);
  return id;
}

/** Focus tracking on/off. A fact like any other, so every device follows it. Not undoable. */
export function setTracking(on: boolean): Promise<string[]> {
  return store.append([{ type: "track", data: { on } }]);
}

export function leaveThread(thread: Id): Promise<string[]> {
  return store.append([{ type: "unfocus", data: { thread } }]);
}

/** In a thread: a visit (seen, while the sidebar has the keyboard: docs/the-model.md). */
export function focusThread(thread: Id): Promise<string[]> {
  return store.append([{ type: "focus", data: { thread } }]);
}

/** A new entry filed into each destination, with its stance (the entry's, wherever it's filed),
 *  a pin (#pin) in the first (the thread you're in), and on `today`'s thread (#today), in the same
 *  batch, after `before` (a thread it's the first thing in: one undo). */
export async function addEntry(
  text: string,
  dests: Id[],
  {
    stance = null,
    pin,
    today,
    before = [],
  }: { stance?: Stance | null; pin?: { until: string | null }; today?: string; before?: Draft[] } = {},
): Promise<Id> {
  const entry = newId();
  const drafts: Draft[] = [...before, { type: "create", data: { entry, text } }];
  for (const thread of dests) drafts.push({ type: "file", data: { entry, thread } });
  if (stance) drafts.push({ type: "feel", data: { entry, stance } });
  if (pin) drafts.push(pinOnSend(entry, dests[0] ?? null, pin.until)); // no thread: overall
  if (today)
    drafts.push(...onDay(store.model, entry, today).filter((d) => d.type !== "file" || !dests.includes(d.data.thread)));
  await perform("new entry", drafts);
  return entry;
}

export function editText(entry: Id, text: string): Promise<string[]> {
  return perform("edit", [{ type: "edit", data: { entry, text } }]);
}

/** :rename: its name (and its first line, where that's its name: titles.ts renaming). */
export function rename(drafts: Draft[]): Promise<string[]> {
  return perform("rename", drafts);
}

export function fileInto(entry: Id, thread: Id): Promise<string[]> {
  return perform("file", [{ type: "file", data: { entry, thread } }]);
}

export function unfile(entry: Id, thread: Id): Promise<string[]> {
  return perform("remove from thread", [{ type: "unfile", data: { entry, thread } }]);
}

/** m: out of one thread and into another in one step (one undo). Its stance is its own. */
export function moveEntry(entry: Id, from: Id, to: Id): Promise<string[]> {
  return perform("move", [
    { type: "file", data: { entry, thread: to } },
    { type: "unfile", data: { entry, thread: from } },
  ]);
}

/** S: a new thread of these entries (named, by the first's first words), filed in `parent` if
 *  any, and they move into it from there. One undo. */
export async function splitOff(name: string, entries: readonly Id[], parent: Id | null): Promise<Id> {
  const id = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry: id, text: name } }];
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  for (const e of entries) {
    drafts.push({ type: "file", data: { entry: e, thread: id } });
    if (parent) drafts.push({ type: "unfile", data: { entry: e, thread: parent } });
  }
  await perform(`new thread “${name}”`, drafts);
  return id;
}

/** A thread private, or not any more (privacy.ts). Undoable. */
export function setPrivate(thread: Id, on: boolean): Promise<string[]> {
  return perform(on ? "private" : "not private", [{ type: "private", data: { thread, on } }]);
}

/** An entry's stance (feel.ts: the entry's, wherever it's filed). */
export function setStance(entry: Id, stance: Stance | null): Promise<string[]> {
  return perform("stance", [{ type: "feel", data: { entry, stance } }]);
}

/** Take an entry (or a whole thread) out of every view. Undoable; the facts stay in the log. */
export function deleteEntry(entry: Id, label: string): Promise<string[]> {
  return perform(label, [{ type: "delete", data: { entry } }]);
}

/** A thread for planning (`on`), or kept out of it, with no outcome said. Undoable. */
export function setOpen(entry: Id, on: boolean): Promise<string[]> {
  return perform(on ? "open" : "not open", [{ type: "open", data: { entry, ...(on ? {} : { on: false }) } }]);
}

export function resolve(entry: Id, outcome: Outcome): Promise<string[]> {
  return perform(outcome === "done" ? "finish" : "let go", [{ type: "resolve", data: { entry, outcome } }]);
}
