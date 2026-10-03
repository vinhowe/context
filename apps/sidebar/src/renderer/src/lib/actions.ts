// Intent → facts. Each action is a small batch of drafts appended atomically.
import { newId } from "$shared/ids";
import type { Draft, Id, Outcome, Stance } from "$shared/model";
import { store } from "./store.svelte";
import { perform } from "./history";

/** A new thread you're going to; `focus: false` (tracking off) creates it without recording that
 *  you're in it. */
export async function newThread(name: string, focus = true): Promise<Id> {
  const id = newId();
  await perform(`new thread “${name}”`, [
    { type: "create", data: { entry: id, text: name } },
    { type: "open", data: { entry: id } },
    ...(focus ? [{ type: "focus", data: { thread: id } } as Draft] : []),
  ]);
  return id;
}

/** A thread you're not switching to (e.g. an extra destination): created and opened. */
export async function createThread(name: string): Promise<Id> {
  const id = newId();
  await perform(`new thread “${name}”`, [
    { type: "create", data: { entry: id, text: name } },
    { type: "open", data: { entry: id } },
  ]);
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

/** A new entry filed into each destination; stance applies to the first (the thread you're in). */
export async function addEntry(text: string, dests: Id[], stance: Stance | null): Promise<Id> {
  const entry = newId();
  const drafts: Draft[] = [{ type: "create", data: { entry, text } }];
  dests.forEach((thread, i) =>
    drafts.push({ type: "file", data: { entry, thread, ...(i === 0 && stance ? { stance } : {}) } }),
  );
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

export function restance(entry: Id, thread: Id, stance: Stance | null): Promise<string[]> {
  return perform("stance", [{ type: "restance", data: { entry, thread, stance } }]);
}

/** Take an entry (or a whole thread) out of every view. Undoable; the facts stay in the log. */
export function deleteEntry(entry: Id, label: string): Promise<string[]> {
  return perform(label, [{ type: "delete", data: { entry } }]);
}

export function openPursuit(entry: Id): Promise<string[]> {
  return perform("open", [{ type: "open", data: { entry } }]);
}

export function resolve(entry: Id, outcome: Outcome): Promise<string[]> {
  return perform(outcome === "done" ? "done" : "let go", [{ type: "resolve", data: { entry, outcome } }]);
}

/** A thread inside another (filed into it), opened and switched to. */
export async function newChild(name: string, parent: Id, focus = true): Promise<Id> {
  const id = newId();
  await perform(`new thread “${name}”`, [
    { type: "create", data: { entry: id, text: name } },
    { type: "file", data: { entry: id, thread: parent } },
    { type: "open", data: { entry: id } },
    ...(focus ? [{ type: "focus", data: { thread: id } } as Draft] : []),
  ]);
  return id;
}
