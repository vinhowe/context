// The thread finder, per purpose: what it lists, what its prompt and create row say, and what
// picking or creating does. Switcher.svelte shows a picker without knowing what it's for.
import type { FinderPurpose } from "$shared/features";
import { titleOf, type Draft, type Entry, type Id } from "$shared/model";
import * as act from "./actions";
import { moveEntriesTo } from "./changes";
import { addDest, compose } from "./compose.svelte";
import { copyPlain, copyRef, type CopyRef } from "./copy";
import { into } from "./goto";
import { perform } from "./history";
import { canMergeThread, mergeThreadInto } from "./merge";
import type { OutlinerAction } from "./outliner-actions";
import type { Row } from "./outline";
import { outline, selectEntry } from "./selection.svelte";
import { store } from "./store.svelte";
import { canModifyThread, renameThreadEntry } from "./thread-ops";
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
  /** Contextual command rows shown alongside/above thread rows (⌘T / ⌘K palette). */
  commands?: readonly OutlinerAction[];
  /** Inline single-field text prompt (e.g. thread rename) rendered inside Switcher.svelte. */
  textPrompt?: { hint: CopyRef; submit: (value: string) => Promise<void> | void };
  /** Show Raycast-style row actions (⇥ / ⌘K) and ⌘⌫ delete on highlighted thread rows. */
  rowActions?: boolean;
  /** Keep local (non-addressable) items visible in bare search (used by _, gf, ⌥Tab). */
  keepLocal?: boolean;
  choose: (id: Id) => Promise<void> | void;
  create: (names: readonly string[], parent?: Id) => Promise<void>;
}

type BasePicker = Omit<Picker, "create"> & { create: (name: string) => Promise<void> };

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

const allLinks = (rows: readonly Row[]): boolean => rows.length > 0 && rows.every((r) => r.section === "links");

function landOnMoved(first: Id | undefined): void {
  outline.anchor = null;
  outline.toggledKeys = [];
  if (first) selectEntry(first);
}

/** File backlink(s) into the current thread and drop selection on the first at its new position. */
async function fileFromLinks(entries: readonly Id[], thread: Id): Promise<void> {
  await fileAllInto(
    entries,
    thread,
    copyPlain("sidebar.picker.filed_here", { title: titleOf(store.model.get(thread)) }),
  );
  landOnMoved(entries[0]);
}

/** Move backlink(s) out of their origin day/threads into the current thread and follow selection. */
async function moveFromLinks(entries: readonly Id[], thread: Id): Promise<void> {
  const unique = [...new Set(entries)];
  const drafts: Draft[] = [];
  for (const id of unique) {
    if (id === thread) continue;
    const e = store.model.get(id);
    if (!e) continue;
    if (!e.filings.has(thread)) drafts.push({ type: "file", data: { entry: id, thread } });
    for (const from of e.filings.keys()) {
      if (from !== thread && store.model.get(from)?.deleted !== true)
        drafts.push({ type: "unfile", data: { entry: id, thread: from } });
    }
  }
  if (drafts.length) await perform("move", drafts);
  landOnMoved(unique[0]);
  flash(copyPlain("sidebar.picker.moved_here", { title: titleOf(store.model.get(thread)) }), {
    toast: true,
    undo: true,
  });
}

/** f: also file the selected row(s) into another thread. One atomic undo. */
export function fileSelected(target?: readonly Row[]): void {
  const rows = target ?? outline.selectedRoots;
  if (!rows.length) return;
  if (view.current && allLinks(rows)) {
    void fileFromLinks(
      rows.map((r) => r.entry.id),
      view.current.id,
    );
    return;
  }
  const entries = [...new Set(rows.map((r) => r.entry.id))];
  openSwitcher({ purpose: "file", entries });
}

async function fileAllInto(entries: readonly Id[], thread: Id, message?: string): Promise<void> {
  const drafts: Draft[] = entries
    .filter((id) => id !== thread && !store.model.get(id)?.filings.has(thread))
    .map((entry) => ({ type: "file", data: { entry, thread } }));
  if (drafts.length) await perform("file", drafts);
  flash(message ?? copyPlain("sidebar.picker.also_in", { title: titleOf(store.model.get(thread)) }));
}

/** m: move the selected row(s) out of the thread(s) they're shown under and into another. */
export function moveSelected(target?: readonly Row[]): void {
  const rows = target ?? outline.selectedRoots;
  if (!rows.length) return;
  if (view.current && allLinks(rows)) {
    void moveFromLinks(
      rows.map((r) => r.entry.id),
      view.current.id,
    );
    return;
  }
  const movable = rows
    .filter((r): r is Row & { context: Id } => !!r.context)
    .map((r) => ({ id: r.entry.id, from: r.context }));
  if (movable.length) openSwitcher({ purpose: "move", entries: movable });
  else openSwitcher({ purpose: "file", entries: [...new Set(rows.map((r) => r.entry.id))] });
}

/** The finder's purposes are the ones features.ts counts (each way an opening ends, per purpose). */
const _samePurposes: [FinderPurpose, Switch["purpose"]] extends [Switch["purpose"], FinderPurpose] ? true : never =
  true;

/** The finder for what it was opened for; picking or creating closes it. How it ended counts as
 *  used (usage.ts), by purpose; closing it without either is cancelFinder. */
export function pickerFor(sw: Switch, commands?: readonly OutlinerAction[]): Picker {
  const p = basePicker(sw, commands);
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
    create: async (names, parent) => {
      used(`finder.${sw.purpose}.create`);
      if (parent || names.length > 1) {
        const leaf = await act.newPath(names, parent);
        if (sw.purpose === "child") switchTo(leaf);
        else await p.choose(leaf);
      } else if (names[0]) {
        await p.create(names[0]);
      }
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
  return {
    items: view.stack,
    prompt: null,
    keepLocal: true,
    choose: () => undefined,
    create: () => Promise.resolve(),
  };
}

const PICKER_BUILDERS: {
  [K in Switch["purpose"]]: (sw: Extract<Switch, { purpose: K }>, commands?: readonly OutlinerAction[]) => BasePicker;
} = {
  go: () => goPicker(),
  command: (_sw, commands) => commandPicker(commands ?? []),
  dest: () => destPicker(),
  file: (sw) => filePicker(sw.entries),
  move: (sw) => movePicker(sw.entries),
  merge: (sw) => mergePicker(sw.source),
  rename: (sw) => renamePicker(sw.thread),
  child: () => childPicker(),
  in: (sw) => inPicker(sw.threads),
  up: () => upPicker(),
  parent: (sw) => parentPicker(sw.entry, sw.parents),
};

function basePicker(sw: Switch, commands?: readonly OutlinerAction[]): BasePicker {
  const build = PICKER_BUILDERS[sw.purpose] as (arg: Switch, cmds?: readonly OutlinerAction[]) => BasePicker;
  return build(sw, commands);
}

const created = (name: string): void => flash(copyPlain("sidebar.picker.created", { name }));
const newThreadLabel = (name: string): CopyRef => copyRef("sidebar.picker.new_thread", { name });

function goPicker(): BasePicker {
  const count = view.unfiledCount;
  return {
    items: view.threads,
    exactOnly: view.hiddenThreads,
    prompt: copyRef("sidebar.picker.go_prompt"),
    createLabel: newThreadLabel,
    noThread: count && !view.threadsView ? { count, choose: () => (view.over = "threads") } : undefined,
    startBehind: true,
    rowActions: true,
    choose: switchTo,
    create: async (name) => {
      await createAndGo(name);
      created(name);
    },
  };
}

/** ⌘T in the entry box: another thread to file the new entry into. */
function destPicker(): BasePicker {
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

/** Where f / m can put `entries`: any thread not already holding every one of them (nor in `entries`). */
function placesFor(entries: readonly Id[]): Entry[] {
  const own = new Set(entries);
  const models = entries.map((id) => store.model.get(id)).filter((e): e is Entry => !!e);
  if (!models.length) return view.threads;
  return view.threads.filter((t) => !own.has(t.id) && models.some((e) => !e.filings.has(t.id)));
}

function filePicker(entries: readonly Id[]): BasePicker {
  return {
    items: placesFor(entries),
    prompt: copyRef("sidebar.picker.file_prompt"),
    createLabel: newThreadLabel,
    choose: (id) => fileAllInto(entries, id),
    create: async (name) => {
      await fileAllInto(entries, await act.newThread(name));
      created(name);
    },
  };
}

function movePicker(entries: readonly { id: Id; from: Id }[]): BasePicker {
  return {
    items: placesFor(entries.map((e) => e.id)),
    prompt: copyRef("sidebar.picker.move_prompt"),
    createLabel: (name) => copyRef("sidebar.picker.move_create", { name }),
    choose: (id) => moveEntriesTo(entries, id),
    // "Moved to …" says it was created.
    create: async (name) => moveEntriesTo(entries, await act.newThread(name)),
  };
}

/** ⌘T / ⌘K unified Command Bar inside the standalone sidebar: contextual Outliner commands + threads. */
function commandPicker(commands: readonly OutlinerAction[]): BasePicker {
  return {
    items: view.threads,
    exactOnly: view.hiddenThreads,
    commands,
    prompt: copyRef("sidebar.palette.placeholder"),
    rowActions: true,
    choose: switchTo,
    create: () => Promise.resolve(),
  };
}

function renamePicker(threadId: Id): BasePicker {
  const entry = store.model.get(threadId);
  const title = entry ? titleOf(entry) : "";
  return {
    items: [],
    query: title,
    prompt: copyRef("sidebar.palette.rename_placeholder"),
    textPrompt: {
      hint: copyRef("sidebar.palette.rename_hint", { title }),
      submit: async (value) => {
        const current = store.model.get(threadId);
        if (current && (await renameThreadEntry(current, value))) used("thread.rename", "palette");
        closeOverlay();
      },
    },
    choose: () => undefined,
    create: () => Promise.resolve(),
  };
}

/** Open the inline rename prompt for `thread` inside Switcher.svelte. */
export function openRename(thread: Entry | undefined): void {
  if (!canModifyThread(thread)) {
    flash(copyPlain("sidebar.picker.open_thread_first"), "warn");
    return;
  }
  openSwitcher({ purpose: "rename", thread: thread.id });
}

function mergePicker(source: Id): BasePicker {
  const entry = store.model.get(source);
  const title = entry ? titleOf(entry) : "";
  return {
    items: view.threads.filter((t) => t.id !== source),
    exactOnly: view.hiddenThreads.filter((t) => t.id !== source),
    prompt: copyRef("sidebar.picker.merge_prompt", { title }),
    choose: async (targetId) => {
      if (await mergeThreadInto(source, targetId)) used("thread.merge");
    },
    create: () => Promise.resolve(),
  };
}

/** Open the merge picker for `thread` (if mergeable). */
export function openMerge(thread: Entry | undefined): void {
  if (!canMergeThread(store.model, thread)) {
    flash(copyPlain("sidebar.picker.open_thread_first"), "warn");
    return;
  }
  openSwitcher({ purpose: "merge", source: thread.id });
}

/** N: a new thread inside the one on screen (or an existing one put there, and gone to). */
function childPicker(): BasePicker {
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
function inPicker(threads: Id[]): BasePicker {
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

function upPicker(): BasePicker {
  return {
    items: view.upItems,
    prompt: copyRef("sidebar.picker.up_prompt"),
    keepLocal: true,
    choose: switchTo,
    // No create row, but ⇧↵ (or ↵ with nothing listed) still makes a thread, filed nowhere.
    create: async (name) => {
      await act.newThread(name);
      created(name);
    },
  };
}

/** gf / gr (2+ targets): pick a thread to jump into, landing with `entry` selected. */
function parentPicker(entry: Id, parents: Id[]): BasePicker {
  const allowed = new Set(parents);
  const fromThreads = view.threads.filter((t) => allowed.has(t.id));
  const listed = new Set(fromThreads.map((t) => t.id));
  const extra = parents
    .filter((id) => !listed.has(id))
    .map((id) => store.model.get(id))
    .filter((e): e is Entry => !!e && e.deleted !== true);
  return {
    items: [...fromThreads, ...extra],
    prompt: copyRef("sidebar.picker.parent_prompt"),
    keepLocal: true,
    choose: (id) => into(id, entry),
    create: async (name) => {
      await act.newThread(name);
      created(name);
    },
  };
}
