// The entry box's draft, beyond its text: more threads to file into, a stance, and a pin. Where
// an entry goes is exactly the threads you chose (the one on screen, plus these). A filing is a
// claim you make; nothing is added or dropped for you. Writing at a stance into a thread, the
// stance preview shows what the other self said there. Each place (a thread, or no thread) has
// a draft of its own: going to another thread puts this one aside, and coming back brings it
// back (drafts.ts). With a task current and no thread on screen, an entry goes into the task's
// thread; an unnamed task's first entry names it by its first words, and makes its thread
// (taskthreads.ts). In another thread, the task's thread is offered.
import { titleOf, type Draft, type Id, type Stance } from "$shared/model";
import type { EditorView } from "@codemirror/view";
import { parseTerm } from "$shared/when";
import * as act from "./actions";
import { boxOf, keepBoxText, type ComposeDraft } from "./drafts";
import { setDoc } from "./editor";
import { otherSide } from "./filter";
import { hiddenHere } from "./filters.svelte";
import { store } from "./store.svelte";
import { track } from "./track";
import { flash, ui } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";
import { naming, threadOf } from "./taskthreads";
import { firstWords } from "./threadname";

/** The place of the entry box's draft in no thread (at Today, or another day). */
const NOWHERE = "none";
const isStance = (n: number | null | undefined): n is Stance => n === 1 || n === 2 || n === 3 || n === 4 || n === 5;

class Compose {
  /** Threads added with # or ⌘T, in the order added. */
  extra = $state<Id[]>([]);
  stance = $state<Stance | null>(null);
  /** #pin: pinned in the first thread once sent (none: overall), for this term (as typed: 1w,
   *  oct 31, always). */
  pin = $state<string | null>(null);
  /** Whose draft the box holds: a thread's id, or NOWHERE. */
  place = NOWHERE;
  /** Not into the current task's thread this time (its chip taken off). */
  offTask = $state(false);
  /** The current task: its thread, or null while it's unnamed (none: no task). */
  task = $derived.by((): { thread: Id | null } | undefined => {
    track(store.rev);
    const t = store.model.tasks.current;
    return t ? { thread: threadOf(store.model, t)?.id ?? null } : undefined;
  });
  /** The task's thread, where an entry goes when no thread is on screen. */
  private taskThread = $derived(!view.current && !this.offTask ? (this.task?.thread ?? null) : null);
  dests = $derived.by(() => {
    const c = view.current;
    if (c) return [c.id, ...this.extra.filter((d) => d !== c.id)];
    const t = this.taskThread;
    return t ? [t, ...this.extra.filter((d) => d !== t)] : this.extra;
  });
  /** An unnamed task, no thread on screen: what's sent names it, by its first words. */
  naming = $derived(!view.current && !this.offTask && this.task?.thread === null);
  /** In another thread: the task's, offered (a click adds it). */
  offer = $derived.by(() => {
    const t = this.task?.thread;
    return t && view.current && t !== view.current.id && !this.extra.includes(t) ? t : null;
  });
  chips = $derived.by(() => {
    track(store.rev);
    const off = (id: Id): boolean => this.extra.includes(id) || id === this.taskThread;
    return this.dests.map((id) => ({ id, title: titleOf(store.model.get(id)), extra: off(id) }));
  });
  /** The stance preview's thread (the one written into) and the stances it shows from there. */
  other = $derived.by(() => {
    const thread = this.dests[0];
    return this.stance && thread ? { thread, stances: otherSide(this.stance) } : null;
  });
}

export const compose = new Compose();

/** Where the entry box's draft belongs: the thread on screen, else no thread. */
export const placeOf = (): string => view.current?.id ?? NOWHERE;

/** The box's choices, as drafts.ts keeps them. */
export const choicesOf = (): ComposeDraft => ({ extra: [...compose.extra], stance: compose.stance, pin: compose.pin });

/** The box holds `place`'s draft: its choices now, and its text (returned, for the box). */
export function openBox(place: string): string {
  const d = boxOf(place);
  compose.place = place;
  compose.extra = d?.compose.extra ?? [];
  compose.stance = isStance(d?.compose.stance) ? d.compose.stance : null;
  compose.pin = d?.compose.pin ?? null;
  return d?.text ?? "";
}

/** Going to `place`: the draft here is put aside as it is, and the one there comes back. */
export function switchBox(place: string): void {
  const editor = ui.composer;
  if (!editor || place === compose.place) return;
  const here = editor.state.doc.toString();
  keepBoxText(compose.place, here, true);
  const there = openBox(place);
  if (there !== here) setDoc(editor, there);
}

export function addDest(id: Id): void {
  if (!compose.extra.includes(id) && id !== view.current?.id) compose.extra = [...compose.extra, id];
}

export function removeDest(id: Id): void {
  if (id === compose.task?.thread && !view.current) compose.offTask = true;
  compose.extra = compose.extra.filter((d) => d !== id);
}

/** Picking one already added takes it back out. */
export function toggleDest(id: Id): void {
  if (compose.extra.includes(id)) removeDest(id);
  else compose.extra = [...compose.extra, id];
}

function addedTo(to: Id[]): string {
  if (!to.length) return "Added (no thread)";
  const more = to.length > 1 ? ` +${to.length - 1}` : "";
  return `Added to ${titleOf(store.model.get(to[0]))}${more}`;
}

/** The #pin to make on sending, its term read as of now. */
function pinToMake(): { until: string | null } | undefined {
  const term = compose.pin !== null ? parseTerm(compose.pin, view.today) : undefined;
  return term && !("error" in term) ? term : undefined;
}

/** The current task, unnamed, named by an entry's first words: the facts, and its thread. */
function namedBy(text: string): ReturnType<typeof naming> | undefined {
  const task = store.model.tasks.current;
  const name = firstWords(text.split("\n")[0] ?? "") || text.slice(0, 40).trim();
  return task && name ? naming(store.model, task.id, name) : undefined;
}

/** Where an entry of `text` goes, and the facts that come first (an unnamed task's thread). */
function whereTo(text: string): { to: Id[]; before: Draft[] } {
  const named = compose.naming ? namedBy(text) : undefined;
  return { to: [...(named ? [named.thread] : []), ...$state.snapshot(compose.dests)], before: named?.drafts ?? [] };
}

/** Sent: the box empty, its choices gone. */
function cleared(editor: EditorView): void {
  setDoc(editor, "");
  compose.stance = null;
  compose.pin = null;
  compose.extra = [];
  compose.offTask = false;
}

/** What's in the box (`text`), sent as an entry: filed, felt and pinned as the box says (an
 *  unnamed task's first entry naming it), and the box emptied. Both ways of sending go through
 *  here: ⌘↵, and ⌘⇧↵ into a writing window (writewindow.ts). */
export async function sendBox(text: string): Promise<{ id: Id; to: Id[]; pinned: boolean }> {
  const { to, before } = whereTo(text);
  const pin = pinToMake();
  const id = await act.addEntry(text, to, { stance: compose.stance, ...(pin ? { pin } : {}), before });
  if (ui.composer) cleared(ui.composer);
  return { id, to, pinned: !!pin };
}

/** ⌘↵ or :w in the entry box: a new entry, filed into each destination (and pinned, with #pin). */
export async function submitComposer(): Promise<void> {
  const text = ui.composer?.state.doc.toString().trim();
  if (!text) return;
  used("write.send");
  const seen = { text: text.toLowerCase(), stance: compose.stance ?? undefined, pinned: compose.pin !== null };
  const { to, pinned } = await sendBox(text);
  const hidden = hiddenHere(seen, to.length > 0);
  flash([addedTo(to), ...(pinned ? ["pinned"] : []), ...(hidden ? ["hidden by the filter"] : [])].join(", "));
}
