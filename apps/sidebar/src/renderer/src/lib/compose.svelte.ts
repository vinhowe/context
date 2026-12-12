// The entry box's draft, beyond its text: more threads to file into, a stance, and a pin. Where
// an entry goes is exactly the threads you chose (the one on screen, plus these). A filing is a
// claim you make; nothing is added or dropped for you. Writing at a stance into a thread, the
// stance preview shows what the other self said there. Each place (a thread, or no thread) has
// a draft of its own: going to another thread puts this one aside, and coming back brings it
// back (drafts.ts).
import { bufferFor, bufferName, bufferOf, type Span } from "$shared/buffers";
import { glanceSpot } from "./outline-commands";
import { titleOf, type Draft, type Id, type Stance } from "$shared/model";
import type { EditorView } from "@codemirror/view";
import { dayName, parseTerm } from "$shared/when";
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
  /** #today: on today's plan once sent (the day it is when it's sent). */
  today = $state(false);
  /** Whose draft the box holds: a thread's id, or NOWHERE. */
  place = NOWHERE;
  dests = $derived.by(() => {
    const c = view.current;
    return c ? [c.id, ...this.extra.filter((d) => d !== c.id)] : this.extra;
  });
  /** At the top, the day's, week's or month's thread what's written goes into, by name. */
  into = $derived.by(() => {
    track(store.rev);
    const spot = intoSpot();
    const made = spot && bufferOf(store.model, spot.span, spot.day);
    return made ? titleOf(made) : spot ? bufferName(spot.span, spot.day) : null;
  });
  chips = $derived.by(() => {
    track(store.rev);
    return this.dests.map((id) => ({ id, title: titleOf(store.model.get(id)), extra: this.extra.includes(id) }));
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
export const choicesOf = (): ComposeDraft => ({
  extra: [...compose.extra],
  stance: compose.stance,
  pin: compose.pin,
  ...(compose.today ? { today: true } : {}),
});

/** The box holds `place`'s draft: its choices now, and its text (returned, for the box). */
export function openBox(place: string): string {
  const d = boxOf(place);
  compose.place = place;
  compose.extra = d?.compose.extra ?? [];
  compose.stance = isStance(d?.compose.stance) ? d.compose.stance : null;
  compose.pin = d?.compose.pin ?? null;
  compose.today = d?.compose.today === true;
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

/** At the top, the day's (or week's, month's) thread what's written goes into: at glance, the one
 *  of the section you're in (glancekeys.ts); made first if it isn't yet (docs/day-threads.md).
 *  Anywhere else, none (it goes where you are, compose.dests); with p, today's (onDay files it). */
function partOf(): { to: Id[]; before: Draft[] } {
  const spot = intoSpot();
  if (!spot) return { to: [], before: [] };
  const { thread, drafts } = bufferFor(store.model, spot.span, spot.day);
  return { to: [thread], before: drafts };
}

/** The day's, week's or month's thread at the top that what's written goes into, if any. */
function intoSpot(): { span: Span; day: string } | undefined {
  if (view.current || view.id || view.over || (compose.today && view.atGlance)) return undefined;
  return glanceSpot() ?? { span: view.span, day: view.date };
}

/** Where an entry goes, the day it's on, and the facts that come first (a buffer). */
function whereTo(): { to: Id[]; before: Draft[]; day?: string } {
  const part = partOf();
  const to = [...part.to, ...$state.snapshot(compose.dests)];
  const day = compose.today ? view.today : undefined;
  return { to, before: part.before, ...(day ? { day } : {}) };
}

/** Sent: the box empty, its choices gone. */
function cleared(editor: EditorView): void {
  setDoc(editor, "");
  compose.stance = null;
  compose.pin = null;
  compose.today = false;
  compose.extra = [];
}

/** What's in the box (`text`), sent as an entry: filed, felt, pinned and on today as the box says,
 *  and the box emptied. Both ways of sending go through
 *  here: ⌘↵, and ⌘⇧↵ into a writing window (writewindow.ts). */
export async function sendBox(text: string): Promise<{ id: Id; to: Id[]; pinned: boolean; day?: string }> {
  const { to, before, day } = whereTo();
  const pin = pinToMake();
  const id = await act.addEntry(text, to, { stance: compose.stance, ...(pin ? { pin } : {}), today: day, before });
  if (ui.composer) cleared(ui.composer);
  return { id, to, pinned: !!pin, day };
}

/** ⌘↵ or :w in the entry box: a new entry, filed into each destination (and pinned, with #pin). */
export async function submitComposer(): Promise<void> {
  const text = ui.composer?.state.doc.toString().trim();
  if (!text) return;
  used("write.send");
  const seen = { text: text.toLowerCase(), stance: compose.stance ?? undefined, pinned: compose.pin !== null };
  const { to, pinned, day } = await sendBox(text);
  const hidden = hiddenHere(seen, to.length > 0);
  const said = [
    ...(pinned ? ["pinned"] : []),
    ...(day ? [`on ${dayName(day, view.today)}`] : []),
    ...(hidden ? ["hidden by the filter"] : []),
  ];
  flash([addedTo(to), ...said].join(", "));
}
