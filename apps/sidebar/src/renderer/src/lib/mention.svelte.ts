// # in the entry box, in a row being written (its choices, as the box's: rowchoices.ts), or in an
// entry edited in place (where picking files it at once, or takes it out, and #1–#5 set its
// stance; :pin pins there): pick threads to file into, inline. "#" (not "# ", a heading) opens a
// picker on the text after it. Picking adds the thread as a destination and removes the
// "#query" text; picking one already added removes it. "#1"–"#5" set the entry's stance, and
// "#pin" (or "#pin 2w", "#pin always") pins it in the thread it's written into, once it's sent.
// No word is reserved: an action is offered on its whole word only, ahead of the threads that
// match it, and '#"…"' (spaces allowed) offers threads alone, so a thread named "pin" or "3" is
// never out of reach. A name with spaces can be typed without quotes too, word by word ("#skill
// pr"): each word starts the name's next word, so prose after a # stops matching and the picker
// goes.
import type { EditorView } from "@codemirror/view";
import { CHILD_BIAS, childrenFirst } from "./kin";
import { stanceOf, titleOf, type Entry, type Id, type Stance } from "$shared/model";
import { fuzzyFilter, listStep } from "@context/ui/keys";
import { exactMatch, startsWords } from "$shared/fuzzy";
import { named } from "$shared/names";
import { refTo } from "$shared/refs";
import { parseTerm, termLine } from "$shared/when";
import * as act from "./actions";
import { addDest, compose, toggleDest } from "./compose.svelte";
import { ancestorTrail, isAddressable, resolvePath } from "./outlinepath";
import { chosen, onRow, rowThread } from "./rowchoices";
import { pinOffer } from "./pinview";
import { store } from "./store.svelte";
import { track } from "./track";
import { flash, ui } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

export type MentionItem =
  | { kind: "thread"; entry: Entry; added: boolean; trail?: readonly Entry[] }
  | { kind: "create"; names: readonly string[]; parent?: Entry; trail?: readonly Entry[] }
  | { kind: "stance"; value: Stance; current: boolean }
  /** The term as typed (a week if none is). */
  | { kind: "pin"; term: string; label: string }
  /** #today: on today's plan once sent (again: not after all). */
  | { kind: "today"; on: boolean };

/** No query: threads you've already added come first, newest first, so "# ↵" takes the last one
 *  back; then recent threads, then by activity. */
function addedFirst(pool: Entry[], added: Id[]): Entry[] {
  const mine = [...added]
    .reverse()
    .map((id) => pool.find((t) => t.id === id))
    .filter((t): t is Entry => !!t);
  return [...mine, ...pool.filter((t) => !added.includes(t.id))];
}

/** Where the # is typed: an entry edited in place, or a row being written (entry: null; its
 *  choices: rowchoices.ts), in its editor; or the entry box (null). */
type Target = { entry: Id | null; editor: EditorView } | null;

/** The entry edited in place the # is in, if it's one. */
const editedEntry = (): Entry | undefined =>
  mention.target?.entry ? store.model.get(mention.target.entry) : undefined;

/** The threads it's going into already: the entry's own, the row's choices, or the box's. */
function addedNow(): Id[] {
  const e = editedEntry();
  return e ? [...e.filings.keys()] : mention.target ? (chosen()?.extra ?? []) : compose.extra;
}

/** Its stance now. */
const stanceNow = (): Stance | null => {
  const e = editedEntry();
  return e ? (stanceOf(e) ?? null) : mention.target ? (chosen()?.stance ?? null) : compose.stance;
};

/** Nothing to write into but # threads (a row's or the box's): a pin is overall. */
const nowhere = (): boolean => (mention.target ? !rowThread() && !chosen()?.extra.length : !compose.dests.length);

/** "#pin [term]": offered when the term reads as one; in the thread written into, or overall. */
function pinItem(query: string): MentionItem | undefined {
  if (mention.target?.entry) return undefined; // (editing in place, :pin pins)
  const typed = /^pin(?:\s+(.*))?$/i.exec(query);
  if (!typed) return undefined;
  const term = (typed[1] ?? "").trim().toLowerCase() || termLine(undefined, view.today);
  const parsed = parseTerm(term, view.today);
  const overall = nowhere();
  return "error" in parsed
    ? undefined
    : { kind: "pin", term, label: pinOffer(term, parsed.until, view.today, overall) };
}

/** "#today" (from "#tod"): on today's plan once sent, as the phone's captures say it. Not editing
 *  in place: an entry written already goes on the day with c. */
const todayItem = (query: string): MentionItem | undefined =>
  !mention.target?.entry && query.trim().length >= 3 && "today".startsWith(query.trim().toLowerCase())
    ? { kind: "today", on: mention.target ? chosen()?.today === true : compose.today }
    : undefined;

/** '#"name"' (the closing quote optional): the name, for threads alone. */
const quotedName = (query: string): string | undefined =>
  query.startsWith('"') ? query.slice(1).replace(/"$/, "").trim() : undefined;

/** What # offers: "#pin" or "#today" first (and "#pin 2w" only that), then threads and
 *  stances; '#"…"' only threads. */
function itemsFor(query: string): MentionItem[] {
  const quoted = quotedName(query);
  if (quoted !== undefined) return threadsFor(quoted, true);
  const pin = pinItem(query);
  if (/^pin\s/i.test(query)) return pin ? [pin] : [];
  const q = query.trim();
  const stance = /^[1-5]$/.test(q) ? (Number(q) as Stance) : null;
  // "#3": stance for this entry, offered first (and nothing to create).
  if (stance) return [{ kind: "stance", value: stance, current: stanceNow() === stance }, ...ranked(q)];
  const first = pin ?? todayItem(q);
  const rest = threadsFor(q);
  return first ? [first, ...rest] : rest;
}

function addressablePool(): Entry[] {
  const self = mention.target?.entry ?? rowThread();
  return view.threads.filter(
    (t) => t.id !== view.current?.id && t.id !== self && t.state !== "resolved" && isAddressable(store.model, t),
  );
}

function pathItems(q: string, root?: Entry): MentionItem[] {
  const self = mention.target?.entry ?? rowThread();
  const roots = root ? [] : view.threads.filter((t) => t.state !== "resolved" && isAddressable(store.model, t));
  const res = resolvePath(store.model, root ? `/${q}` : q, {
    roots,
    current: root ?? view.current,
    hidden: view.hidden,
    exclude: self,
    limit: 6,
  });
  if (!res) return [];
  const added = addedNow();
  const out: MentionItem[] = res.matches.map(({ entry, trail }) => ({
    kind: "thread",
    entry,
    added: added.includes(entry.id),
    trail,
  }));
  if (res.create) {
    out.push({ kind: "create", names: res.create.names, parent: res.create.parent, trail: res.create.trail });
  }
  return out;
}

/** Threads for a name (or `parent/child` outline path), exact match first, and a create offer if
 *  none matches (not for bare words typed unquoted: prose isn't a thread). */
function threadsFor(q: string, quoted = false): MentionItem[] {
  if (q.includes("/")) return pathItems(q);
  const words = !quoted && q.includes(" ");
  const out = ranked(q, words);
  const addressable = [...view.threads, ...view.hiddenThreads].filter((t) => isAddressable(store.model, t));
  if (q && !words && !exactMatch(q, addressable, titleOf)) out.push({ kind: "create", names: [q] });
  return out;
}

/** The threads a name matches: fuzzily, or (`words`, typed unquoted with spaces) word by word. */
function ranked(q: string, words = false): MentionItem[] {
  // Never offer the thread you're in: the entry goes there anyway.
  const pool = addressablePool();
  const added = addedNow();
  const self = mention.target?.entry ?? rowThread();
  const hiddenPool = view.hiddenThreads.filter(
    (t) => t.id !== view.current?.id && t.id !== self && t.state !== "resolved" && isAddressable(store.model, t),
  );
  // (Every one called exactly that first, the latest first: two may share a name, names.ts.
  //  Private threads surface ONLY on exact full-name match.)
  const exact = q ? [...named(store.model, q, pool), ...named(store.model, q, hiddenPool)] : [];
  // Threads inside the one you're in first (kin.ts).
  const kids = view.children;
  const matches = !q
    ? addedFirst(childrenFirst(pool, kids), added)
    : words
      ? childrenFirst(
          pool.filter((t) => startsWords(q, titleOf(t))),
          kids,
        )
      : fuzzyFilter(pool, q, titleOf, { bias: (t) => (kids.has(t.id) ? CHILD_BIAS : 0), minScore: 0 }).map(
          (m) => m.item,
        );
  const order = [...exact, ...matches.filter((t) => !exact.includes(t))];
  return order.slice(0, 6).map((entry) => {
    const trail = ancestorTrail(store.model, entry, view.current?.id);
    return { kind: "thread", entry, added: added.includes(entry.id), ...(trail.length ? { trail } : {}) };
  });
}

interface MentionAt {
  from: number;
  to: number;
  query: string;
  root?: Entry;
}

class Mention {
  /** The "#query" or "[[ID]]/query" before the cursor while the picker is open. */
  at = $state<MentionAt | null>(null);
  sel = $state(0);
  /** Where it's typed (the entry box: null). */
  target = $state.raw<Target>(null);
  items = $derived.by((): MentionItem[] => {
    track(store.rev);
    if (!this.at) return [];
    return this.at.root ? pathItems(this.at.query, this.at.root) : itemsFor(this.at.query);
  });
  /** On screen: something to pick, or the bare # (which says how to set a stance). */
  shown = $derived(!!this.at && (this.items.length > 0 || (!this.at.root && !this.at.query)));
}

export const mention = new Mention();

let dismissed = -1; // Esc closes the picker for that "#" until the text changes

/** The "#query" or "[[ID]] /child" drill-down just before the cursor, if there's one. */
function matchAt(editor: EditorView, head: number): MentionAt | null {
  const line = editor.state.doc.lineAt(head);
  const before = line.text.slice(0, head - line.from);
  // Require a non-space after `#` when any text follows so `# Heading` never triggers the tag picker.
  const hash = /(^|\s)#(pin(?: [^\s#]*){1,2}|"[^"]*"?|(?:[^\s#"]+(?: [^\s#"]+)* ?)?)$/i.exec(before);
  if (hash?.[2] !== undefined) {
    const query = hash[2];
    return { from: head - query.length - 1, to: head, query };
  }
  const drill = /\[\[([A-Za-z0-9_-]{1,64})\]\] ?\/([^\s#"]*(?: [^\s#"]+)* ?)$/.exec(before);
  const root = drill?.[1] ? store.model.get(drill[1]) : undefined;
  if (!drill || !root || root.deleted) return null;
  return { from: line.from + drill.index, to: head, query: drill[2] ?? "", root };
}

const isSpacedProse = (at: MentionAt): boolean =>
  !at.root && !at.query.includes("/") && at.query.trim().includes(" ") && !itemsFor(at.query).length;

/** The text or cursor moved in the entry box (or in `entry` edited in place; null: a row being
 *  written): open, follow or close the picker. */
export function watchMention(editor: EditorView, entry?: Id | null): void {
  mention.target = entry === undefined ? null : { entry, editor };
  const { head } = editor.state.selection.main;
  const hit = matchAt(editor, head);
  if (!hit || !editor.hasFocus) {
    mention.at = null;
    if (!editor.hasFocus && mention.target?.editor === editor) mention.target = null;
    if (!hit) dismissed = -1; // that trigger is gone (or you've moved off it): forget the Esc
    return;
  }
  // Words after a # that no thread's name starts with are prose: no picker, open or hidden.
  if (hit.from === dismissed || isSpacedProse(hit)) {
    mention.at = null;
    return;
  }
  dismissed = -1;
  if (mention.at?.from !== hit.from) mention.sel = 0;
  mention.at = hit;
}

/** Each kind of # pick, as the feature it is (usage.ts). */
const PICKED = {
  thread: "mention.thread",
  create: "mention.new-thread",
  stance: "mention.stance",
  pin: "mention.pin",
  today: "mention.today",
} as const;

export type MentionMode = "link" | "file";
type ThreadMention = Extract<MentionItem, { kind: "thread" | "create" }>;
const isThreadMention = (item: MentionItem): item is ThreadMention => item.kind === "thread" || item.kind === "create";

export const createMentionTarget = (item: Extract<MentionItem, { kind: "create" }>): Promise<Id> =>
  item.parent || item.names.length > 1 ? act.newPath(item.names, item.parent?.id) : act.newThread(item.names[0] ?? "");

/** Insert an inline `[[ID]]` link for a thread (creating it first when needed) so it surfaces in
 *  that thread's Linked from section without mutating its curated outline. */
async function linkMention(editor: EditorView, at: { from: number; to: number }, item: ThreadMention): Promise<void> {
  const id = item.kind === "create" ? await createMentionTarget(item) : item.entry.id;
  const to = Math.min(at.to, editor.state.doc.length);
  const from = Math.min(at.from, to);
  const next = editor.state.doc.sliceString(to, Math.min(to + 1, editor.state.doc.length));
  const text = `${refTo(id)}${next === " " || next === "\t" ? "" : " "}`;
  editor.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + text.length } });
  editor.focus();
}

function applyMention(item: MentionItem, target: Target): Promise<void> {
  if (target?.entry) return onEntry(item, target.entry);
  return target ? onRow(item) : onBox(item);
}

/** Pick an item (by ↵/⇥ to link a thread, or ⇧↵ to formally file it; `via` records the trigger). */
export async function acceptMention(
  item: MentionItem | undefined,
  via: string,
  mode: MentionMode = "link",
): Promise<void> {
  const at = mention.at;
  const target = mention.target;
  const editor = target?.editor ?? ui.composer;
  if (!at || !item || !editor) return;
  used(PICKED[item.kind], at.query.startsWith('"') ? '"' : via);
  mention.at = null;
  if (mode === "link" && isThreadMention(item)) return linkMention(editor, at, item);
  editor.dispatch({ changes: { from: spaceBefore(editor, at), to: at.to, insert: "" } });
  await applyMention(item, target);
}

/** Where the "#query" taken out starts: with the space before it too when it ends its line, so
 *  nothing's left trailing ("first note #recip" is "first note" again). */
function spaceBefore(editor: EditorView, at: { from: number; to: number }): number {
  const { doc } = editor.state;
  const last = at.to >= doc.lineAt(at.to).to;
  const spaced = at.from > doc.lineAt(at.from).from && doc.sliceString(at.from - 1, at.from) === " ";
  return last && spaced ? at.from - 1 : at.from;
}

/** Picked in the entry box: its choices for the entry it'll send. */
async function onBox(item: MentionItem): Promise<void> {
  if (item.kind === "stance") compose.stance = item.current ? null : item.value;
  else if (item.kind === "pin") compose.pin = item.term;
  else if (item.kind === "today") compose.today = !item.on;
  else if (item.kind === "create") addDest(await createMentionTarget(item));
  else toggleDest(item.entry.id);
}

/** Picked in an entry edited in place: it's filed (or taken out, or felt) at once. */
async function onEntry(item: MentionItem, entry: Id): Promise<void> {
  if (item.kind === "stance") {
    await act.setStance(entry, item.current ? null : item.value);
    flash(item.current ? "Stance cleared" : `Stance ${String(item.value)}`);
  } else if (item.kind === "create") {
    await act.fileInto(entry, await createMentionTarget(item));
    flash(`Now also in ${item.names.join(" / ")}`);
  } else if (item.kind === "thread") {
    await (item.added ? act.unfile(entry, item.entry.id) : act.fileInto(entry, item.entry.id));
    flash(`${item.added ? "No longer in" : "Now also in"} ${titleOf(item.entry)}`);
  }
}

/** Sending with the picker still open on a stance or a pin ("#3", "#pin 2w"): that's what was
 *  meant, so it's applied first. A thread still needs ↵: filing somewhere is a choice to see. */
export async function settleMention(): Promise<void> {
  const item = mention.at ? mention.items[mention.sel] : undefined;
  if (item?.kind === "stance" || item?.kind === "pin" || item?.kind === "today") await acceptMention(item, "⌘↵");
}

/** :pin [term] in the entry box: the same as picking "#pin [term]". */
export function pinFromEx(term: string): void {
  const item = pinItem(term ? `pin ${term}` : "pin");
  if (item?.kind !== "pin") {
    flash("How long? 1w, 10d, oct 31, or always", "warn");
    return;
  }
  used("mention.pin", ":pin");
  compose.pin = item.term;
}

function pickMode(e: KeyboardEvent): MentionMode | null {
  if (e.ctrlKey) return null;
  if (e.key === "Enter" && e.shiftKey) return "file";
  return (e.key === "Enter" || e.key === "Tab") && !e.shiftKey ? "link" : null;
}
const pickedBy = (e: KeyboardEvent): string => (e.key === "Tab" ? "⇥" : e.shiftKey ? "⇧↵" : "↵");

/** The picker's keys, ahead of vim and CodeMirror while it's open. True if it took the key. */
/** The picker takes keys while it's on screen, and not chords with ⌘ or ⌥. */
const listening = (e: KeyboardEvent): boolean => mention.shown && !e.metaKey && !e.altKey;

export function mentionKey(e: KeyboardEvent): boolean {
  const at = mention.at;
  if (!at || !listening(e)) return false;
  const n = mention.items.length;
  const step = listStep(e);
  const mode = pickMode(e);
  if (step) {
    if (n) mention.sel = (mention.sel + step + n) % n;
  } else if (mode) {
    if (!n) return false;
    void acceptMention(mention.items[mention.sel], pickedBy(e), mode);
  } else if (e.key === "Escape" && !e.shiftKey) {
    used("mention.dismiss", "Esc");
    dismissed = at.from;
    mention.at = null;
  } else return false;
  return true;
}
