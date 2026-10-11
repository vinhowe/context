// The entry box's draft, beyond its text: more threads to file into, a stance, and a pin. Where
// an entry goes is exactly the threads you chose (the one on screen, plus these). A filing is a
// claim you make; nothing is added or dropped for you. Writing at a stance into a thread, the
// stance preview shows what the other self said there.
import { titleOf, type Id, type Stance } from "$shared/model";
import { parseTerm } from "$shared/when";
import * as act from "./actions";
import { leftOver } from "./drafts";
import { setDoc } from "./editor";
import { otherSide } from "./filter";
import { hiddenHere } from "./filters.svelte";
import { store } from "./store.svelte";
import { track } from "./track";
import { flash, ui } from "./ui.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

/** What the entry box held last time (drafts.ts): its choices come back with its text. */
const last = leftOver().compose;
const isStance = (n: number | null | undefined): n is Stance => n === 1 || n === 2 || n === 3 || n === 4 || n === 5;

class Compose {
  /** Threads added with # or ⌘T, in the order added. */
  extra = $state<Id[]>(last?.extra ?? []);
  stance = $state<Stance | null>(isStance(last?.stance) ? last.stance : null);
  /** #pin: pinned in the first thread once sent (none: overall), for this term (as typed: 1w,
   *  oct 31, always). */
  pin = $state<string | null>(last?.pin ?? null);
  dests = $derived.by(() => {
    const c = view.current;
    return c ? [c.id, ...this.extra.filter((d) => d !== c.id)] : this.extra;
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

/** ⌘↵ or :w in the entry box: a new entry, filed into each destination (and pinned, with #pin). */
export async function submitComposer(): Promise<void> {
  const editor = ui.composer;
  if (!editor) return;
  const text = editor.state.doc.toString().trim();
  if (!text) return;
  used("write.send");
  const to = $state.snapshot(compose.dests);
  const pin = pinToMake();
  const seen = { text: text.toLowerCase(), stance: compose.stance ?? undefined, pinned: !!pin };
  const hidden = hiddenHere(seen, to.length > 0);
  await act.addEntry(text, to, compose.stance, pin);
  setDoc(editor, "");
  compose.stance = null;
  compose.pin = null;
  compose.extra = [];
  flash([addedTo(to), ...(pin ? ["pinned"] : []), ...(hidden ? ["hidden by the filter"] : [])].join(", "));
}
