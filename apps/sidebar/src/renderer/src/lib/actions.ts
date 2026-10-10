// Intent → facts. Each action is a small batch of drafts appended atomically.
import { newId } from "$shared/ids";
import type { Draft, Id, Outcome, Stance } from "$shared/model";
import { store } from "./store.svelte";
import { perform } from "./history";
import { pinOnSend } from "./pinning";

/** A new thread, opened as a pursuit. `parent`: filed inside that thread. `focus`: you're going
 *  there, so it records that you're in it (with tracking off, nothing is recorded). */
export async function newThread(
  name: string,
  { parent, focus = false }: { parent?: Id; focus?: boolean } = {},
): Promise<Id> {
  const id = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry: id, text: name } }];
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  if (focus) drafts.push({ type: "focus", data: { thread: id } });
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

export function focusThread(thread: Id): Promise<string[]> {
  return store.append([{ type: "focus", data: { thread } }]);
}

/** A new entry filed into each destination; stance applies to the first (the thread you're in),
 *  and so does a pin (#pin), in the same batch. */
export async function addEntry(
  text: string,
  dests: Id[],
  stance: Stance | null,
  pin?: { until: string | null },
): Promise<Id> {
  const entry = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry, text } }];
  dests.forEach((thread, i) =>
    drafts.push({ type: "file", data: { entry, thread, ...(i === 0 && stance ? { stance } : {}) } }),
  );
  if (pin) drafts.push(pinOnSend(entry, dests[0] ?? null, pin.until)); // no thread: overall
  await perform("new entry", drafts);
  return entry;
}

export function editText(entry: Id, text: string): Promise<string[]> {
  return perform("edit", [{ type: "edit", data: { entry, text } }]);
}

export function fileInto(entry: Id, thread: Id): Promise<string[]> {
  return perform("file", [{ type: "file", data: { entry, thread } }]);
}

export function unfile(entry: Id, thread: Id): Promise<string[]> {
  return perform("remove from thread", [{ type: "unfile", data: { entry, thread } }]);
}

/** m: out of one thread and into another in one step (one undo). The stance comes along. */
export function moveEntry(entry: Id, from: Id, to: Id, stance: Stance | null): Promise<string[]> {
  return perform("move", [
    { type: "file", data: { entry, thread: to, ...(stance ? { stance } : {}) } },
    { type: "unfile", data: { entry, thread: from } },
  ]);
}

/** S: a new thread of these entries (named, by the first's first words), filed in `parent` if
 *  any, and they move into it from there (their stances with them). One undo. */
export async function splitOff(
  name: string,
  entries: readonly { id: Id; stance: Stance | null }[],
  parent: Id | null,
): Promise<Id> {
  const id = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry: id, text: name } }];
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  for (const e of entries) {
    drafts.push({ type: "file", data: { entry: e.id, thread: id, ...(e.stance ? { stance: e.stance } : {}) } });
    if (parent) drafts.push({ type: "unfile", data: { entry: e.id, thread: parent } });
  }
  await perform(`new thread “${name}”`, drafts);
  return id;
}

/** A thread private, or not any more (privacy.ts). Undoable. */
export function setPrivate(thread: Id, on: boolean): Promise<string[]> {
  return perform(on ? "private" : "not private", [{ type: "private", data: { thread, on } }]);
}

/** A stance toward each of `homes` at once (a thread, or null: overall), one undo. */
export function restanceAll(entry: Id, homes: readonly (Id | null)[], stance: Stance | null): Promise<string[]> {
  return perform(
    "stance",
    homes.map((thread): Draft =>
      thread ? { type: "restance", data: { entry, thread, stance } } : { type: "feel", data: { entry, stance } },
    ),
  );
}

/** Take an entry (or a whole thread) out of every view. Undoable; the facts stay in the log. */
export function deleteEntry(entry: Id, label: string): Promise<string[]> {
  return perform(label, [{ type: "delete", data: { entry } }]);
}

export function openPursuit(entry: Id): Promise<string[]> {
  return perform("open", [{ type: "open", data: { entry } }]);
}

export function resolve(entry: Id, outcome: Outcome): Promise<string[]> {
  return perform(outcome === "done" ? "finish" : "let go", [{ type: "resolve", data: { entry, outcome } }]);
}
