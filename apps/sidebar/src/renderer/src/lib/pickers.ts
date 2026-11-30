// The thread finder, per purpose: what it lists, what its prompt and create row say, and what
// picking or creating does. Switcher.svelte shows a picker without knowing what it's for.
import type { FinderPurpose } from "$shared/features";
import { titleOf, type Entry, type Id } from "$shared/model";
import * as act from "./actions";
import { moveEntryTo } from "./changes";
import { addDest, compose } from "./compose.svelte";
import { copyPlain, copyRef, type CopyRef } from "./copy";
import { into } from "./goto";
import { outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { closeOverlay, flash, ui, type Switch } from "./ui.svelte";
import { used } from "./usage";
import { createAndGo, switchTo, view } from "./view.svelte";
import { inAll, inItemsFor, threadsForIn, toggleInAll } from "./parents";

export interface Picker {
  items: readonly Entry[];
  /** What's typed in it to begin with. */
  query?: string;
  prompt: CopyRef | null;
  /** The create row's text; without one, there's no create row. */
  createLabel?: (name: string) => CopyRef;
  /** Offer creating first, on plain ↵ (a sub-thread is usually new). */
  createFirst?: boolean;
  /** Threads that picking would remove rather than add (shown with "remove"). */
  marked?: Set<Id>;
  /** A first row for entries in no thread: picking it goes to Today. */
  noThread?: { count: number; choose: () => void };
  /** Shown only to their whole name typed (private threads, privacy.ts). */
  exactOnly?: readonly Entry[];
  /** Empty query: like ⌘Tab, start on the thread behind the current one. */
  startBehind?: boolean;
  /** What some rows say in place of their entries and age (C's: how each was planned lately). */
  detail?: Map<Id, string>;
  /** ⌥↵ on a row: something else to do with it (C's: set the start of something due). */
  alt?: { hint: CopyRef; run: (id: Id) => Promise<void> };
  choose: (id: Id) => Promise<void> | void;
  create: (name: string) => Promise<void>;
}

/** Open the finder (⌘T from the entry box returns there when it closes). */
export function openSwitcher(sw: Switch): void {
  if (sw.purpose === "child" && !view.current) {
    flash(copyPlain("sidebar.picker.open_thread_first"), "warn");
    return;
  }
  ui.overlay = { kind: "switcher", ...sw, back: sw.purpose === "dest" ? "composer" : "root" };
}

/** F (and :in with no name): the finder, to put the threads F acts on in another (parents.ts). */
export function openIn(): void {
  const threads = threadsForIn();
  if (threads.length) openSwitcher({ purpose: "in", threads });
  else flash(copyPlain("sidebar.picker.in_need_thread"), "warn");
}

/** f: also file the selected entry into another thread. */
export function fileSelected(): void {
  const r = outline.selRow;
  if (r?.section === "links" && view.current) void fileHere(r.entry.id, view.current.id);
  else if (outline.selected) openSwitcher({ purpose: "file", entry: outline.selected.id });
}

/** f on a backlink (backlinks.ts): filed in the thread on screen, its last child. */
async function fileHere(entry: Id, thread: Id): Promise<void> {
  await act.fileInto(entry, thread);
  flash(copyPlain("sidebar.picker.filed_here", { title: titleOf(store.model.get(thread)) }));
}

/** m: move the selected entry out of the thread it's shown under and into another. An entry in
 *  no thread has nothing to move out of, so there it's the same as f. */
export function moveSelected(): void {
  const r = outline.selRow;
  if (!r) return;
  if (r.context) openSwitcher({ purpose: "move", entry: r.entry.id, from: r.context });
  else openSwitcher({ purpose: "file", entry: r.entry.id });
}

/** The finder's purposes are the ones features.ts counts (each way an opening ends, per purpose). */
const _samePurposes: [FinderPurpose, Switch["purpose"]] extends [Switch["purpose"], FinderPurpose] ? true : never =
  true;

/** The finder for what it was opened for; picking or creating closes it. How it ended counts as
 *  used (usage.ts), by purpose; closing it without either is cancelFinder. */
export function pickerFor(sw: Switch): Picker {
  const p = basePicker(sw);
  const none = p.noThread;
  return {
    ...p,
    ...(sw.query ? { query: sw.query } : {}),
    choose: async (id) => {
      used(`finder.${sw.purpose}.pick`);
      await p.choose(id);
      closeOverlay();
    },
    ...(p.alt && {
      alt: {
        hint: p.alt.hint,
        // (It may open the : line in the finder's place; if it didn't, the finder closes.)
        run: async (id: Id) => {
          await p.alt?.run(id);
          if (ui.overlay?.kind === "switcher") closeOverlay();
        },
      },
    }),
    create: async (name) => {
      used(`finder.${sw.purpose}.create`);
      await p.create(name);
      closeOverlay();
    },
    noThread: none && {
      count: none.count,
      choose: () => {
        used("finder.go.none");
        none.choose();
        closeOverlay();
      },
    },
  };
}

/** Esc (or ⌃c) in the finder: closed without picking. */
export function cancelFinder(): void {
  const o = ui.overlay;
  if (o?.kind === "switcher") used(`finder.${o.purpose}.cancel`);
  closeOverlay();
}

/** ⌥Tab: the focus stack, walked from main. Releasing ⌥ switches; clicks and typing don't. */
export function cyclePicker(): Picker {
  return { items: view.stack, prompt: null, choose: () => undefined, create: () => Promise.resolve() };
}

function basePicker(sw: Switch): Picker {
  switch (sw.purpose) {
    case "go":
      return goPicker();
    case "dest":
      return destPicker();
    case "file":
      return filePicker(sw.entry);
    case "move":
      return movePicker(sw.entry, sw.from);
    case "child":
      return childPicker();
    case "in":
      return inPicker(sw.threads);
    case "up":
      return upPicker();
    case "parent":
      return parentPicker(sw.entry, sw.parents);
  }
}

const created = (name: string): void => flash(copyPlain("sidebar.picker.created", { name }));
const newThreadLabel = (name: string): CopyRef => copyRef("sidebar.picker.new_thread", { name });

function goPicker(): Picker {
  const count = view.unfiledCount;
  return {
    items: view.threads,
    exactOnly: view.hiddenThreads,
    prompt: copyRef("sidebar.picker.go_prompt"),
    createLabel: newThreadLabel,
    noThread: count && !view.threadsView ? { count, choose: () => (view.over = "threads") } : undefined,
    startBehind: true,
    choose: switchTo,
    create: async (name) => {
      await createAndGo(name);
      created(name);
    },
  };
}

/** ⌘T in the entry box: another thread to file the new entry into. */
function destPicker(): Picker {
  return {
    items: view.threads.filter((t) => !compose.dests.includes(t.id)),
    prompt: copyRef("sidebar.picker.dest_prompt"),
    createLabel: newThreadLabel,
    choose: addDest,
    create: async (name) => {
      addDest(await act.newThread(name));
      created(name);
    },
  };
}

/** Where f / m can put an entry: any thread it isn't already in (and not itself). */
function placesFor(entry: Id): Entry[] {
  const e = store.model.get(entry);
  return e ? view.threads.filter((t) => t.id !== e.id && !e.filings.has(t.id)) : view.threads;
}

function filePicker(entry: Id): Picker {
  return {
    items: placesFor(entry),
    prompt: copyRef("sidebar.picker.file_prompt"),
    createLabel: newThreadLabel,
    choose: async (id) => {
      await act.fileInto(entry, id);
      flash(copyPlain("sidebar.picker.also_in", { title: titleOf(store.model.get(id)) }));
    },
    create: async (name) => {
      await act.fileInto(entry, await act.newThread(name));
      created(name);
    },
  };
}

function movePicker(entry: Id, from: Id): Picker {
  return {
    items: placesFor(entry),
    prompt: copyRef("sidebar.picker.move_prompt"),
    createLabel: (name) => copyRef("sidebar.picker.move_create", { name }),
    choose: (id) => moveEntryTo(entry, from, id),
    // "Moved to …" says it was created.
    create: async (name) => moveEntryTo(entry, from, await act.newThread(name)),
  };
}

/** N: a new thread inside the one on screen (or an existing one put there, and gone to). */
function childPicker(): Picker {
  const parent = view.current;
  const title = parent ? titleOf(parent) : undefined;
  return {
    items: view.threads,
    prompt: title
      ? copyRef("sidebar.picker.child_prompt", { title }, "here")
      : copyRef("sidebar.picker.child_prompt", undefined, "fallback"),
    createLabel: (name) =>
      title
        ? copyRef("sidebar.picker.child_create", { name, title }, "here")
        : copyRef("sidebar.picker.child_create", { name }, "fallback"),
    createFirst: true,
    choose: async (id) => {
      if (!parent || id === parent.id) return;
      await act.fileInto(id, parent.id);
      switchTo(id);
    },
    create: async (name) => {
      await (parent ? createAndGo(name, parent.id) : act.newThread(name));
      created(name);
    },
  };
}

/** F: put threads into another (parents.ts; picking one they're all in takes them out). */
function inPicker(threads: Id[]): Picker {
  const m = store.model;
  const single = threads.length === 1;
  return {
    items: inItemsFor(m, threads),
    prompt: single
      ? copyRef("sidebar.picker.in_prompt", { title: titleOf(m.get(threads[0] ?? "")) }, "one")
      : copyRef("sidebar.picker.in_prompt", { count: threads.length }, "many"),
    createLabel: (name) => copyRef("sidebar.picker.in_create", { name }, single ? "one" : "many"),
    marked: inAll(m, threads),
    choose: (id) => toggleInAll(threads, id),
    create: async (name) => {
      await toggleInAll(threads, await act.newThread(name));
      created(name);
    },
  };
}

function upPicker(): Picker {
  return {
    items: view.upItems,
    prompt: copyRef("sidebar.picker.up_prompt"),
    choose: switchTo,
    // No create row, but ⇧↵ (or ↵ with nothing listed) still makes a thread, filed nowhere.
    create: async (name) => {
      await act.newThread(name);
      created(name);
    },
  };
}

/** gf (2+ other parents): pick another thread `entry` is filed in, and land with it selected. */
function parentPicker(entry: Id, parents: Id[]): Picker {
  const allowed = new Set(parents);
  return {
    items: view.threads.filter((t) => allowed.has(t.id)),
    prompt: copyRef("sidebar.picker.parent_prompt"),
    choose: (id) => into(id, entry),
    create: async (name) => {
      await act.newThread(name);
      created(name);
    },
  };
}
