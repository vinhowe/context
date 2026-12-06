// Intent → facts. Each action is a small batch of drafts appended atomically.
import { onDay } from "$shared/daythreads";
import { newId } from "$shared/ids";
import { titleOf, type AgentSessionRef, type Draft, type Id, type Outcome, type Stance } from "$shared/model";
import { store } from "./store.svelte";
import { perform } from "./history";
import { pinOnSend } from "./pinning";
import { headingTitle, namedEntry, textEditDrafts } from "$shared/titles";

/** A new thread, so named (docs/outliner.md), open. `parent`: filed inside that thread. */
export async function newThread(name: string, { parent }: { parent?: Id } = {}): Promise<Id> {
  const id = newId();
  const drafts: Draft[] = namedEntry(id, name);
  if (parent) drafts.push({ type: "file", data: { entry: id, thread: parent } });
  drafts.push({ type: "open", data: { entry: id } });
  await perform(`new thread “${name}”`, drafts);
  return id;
}

/** Create a nested sequence of named `# Title` entries (`a / b / c`), optionally filed under an
 *  existing `parent`, in one atomic undoable batch. Returns the leaf entry's id. */
export async function newPath(names: readonly string[], parent?: Id): Promise<Id> {
  const drafts: Draft[] = [];
  let cur = parent;
  let leaf: Id = parent ?? "";
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const id = newId();
    drafts.push(
      { type: "create", data: { entry: id, text: `# ${name}` } },
      { type: "title", data: { entry: id, title: name } },
    );
    if (cur) drafts.push({ type: "file", data: { entry: id, thread: cur } });
    cur = id;
    leaf = id;
  }
  if (!drafts.length) return leaf;
  const label = names.join(" / ");
  const where = parent ? ` in ${titleOf(store.model.get(parent))}` : "";
  await perform(`new “${label}”${where}`, drafts);
  return leaf;
}

/** What a new entry is said with, beyond its text and threads: #1–#5, #pin, #today. */
export interface EntryChoices {
  stance?: Stance | null;
  pin?: { until: string | null };
  today?: string;
  before?: Draft[];
}

/** The facts of a new entry filed into each destination, with its stance (the entry's, wherever
 *  it's filed), a pin (#pin) in the first (the thread you're in), and on `today`'s thread
 *  (#today), after `before` (a thread it's the first thing in). The entry box's and a new row's
 *  (newrow.ts) alike. */
export function newEntryFacts(entry: Id, text: string, dests: Id[], choices: EntryChoices = {}): Draft[] {
  const { stance = null, pin, today, before = [] } = choices;
  const drafts: Draft[] = [...before, { type: "create", data: { entry, text } }];
  const title = headingTitle(text);
  if (title) drafts.push({ type: "title", data: { entry, title } });
  for (const thread of dests) drafts.push({ type: "file", data: { entry, thread } });
  if (stance) drafts.push({ type: "feel", data: { entry, stance } });
  if (pin) drafts.push(pinOnSend(entry, dests[0] ?? null, pin.until)); // no thread: overall
  if (today)
    drafts.push(...onDay(store.model, entry, today).filter((d) => d.type !== "file" || !dests.includes(d.data.thread)));
  return drafts;
}

/** A new entry, in one batch (one undo): newEntryFacts. */
export async function addEntry(text: string, dests: Id[], choices: EntryChoices = {}): Promise<Id> {
  const entry = newId();
  await perform("new entry", newEntryFacts(entry, text, dests, choices));
  return entry;
}

export function editText(entry: Id, text: string, opts: { syncTitle?: boolean } = {}): Promise<string[]> {
  const existing = store.model.get(entry);
  if (!existing) return perform("edit", [{ type: "edit", data: { entry, text } }]);
  const drafts = textEditDrafts(existing, text, {
    syncTitle: opts.syncTitle,
    isBuffer: store.model.buffers.has(entry),
  });
  return drafts.length ? perform("edit", drafts) : Promise.resolve([]);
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
  const drafts: Draft[] = namedEntry(id, name);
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

/** Open (a finished thread taken up again). Undoable. */
export function reopen(entry: Id): Promise<string[]> {
  return perform("open", [{ type: "open", data: { entry } }]);
}

export function resolve(entry: Id, outcome: Outcome): Promise<string[]> {
  return perform(outcome === "done" ? "finish" : "let go", [{ type: "resolve", data: { entry, outcome } }]);
}

/** Link an outliner entry to an agent session, or clear it with null (agents.ts). Undoable. */
export function linkAgent(entry: Id, session: AgentSessionRef | null): Promise<string[]> {
  return perform(session ? "link agent" : "unlink agent", [{ type: "agent", data: { entry, session } }]);
}
