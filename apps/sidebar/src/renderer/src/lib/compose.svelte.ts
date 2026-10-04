// The entry box's draft, beyond its text: more threads to file into, and a stance. Where an
// entry goes is exactly the threads you chose (the one on screen, plus these). A filing is a
// claim you make; nothing is added or dropped for you. Writing at a stance into a thread, the
// stance preview shows what the other self said there.
import { titleOf, type Id, type Stance } from "$shared/model";
import * as act from "./actions";
import { setDoc } from "./editor";
import { otherSide } from "./filter";
import { hiddenHere } from "./filters.svelte";
import { store } from "./store.svelte";
import { track } from "./track";
import { flash, ui } from "./ui.svelte";
import { view } from "./view.svelte";

class Compose {
  /** Threads added with # or ⌘T, in the order added. */
  extra = $state<Id[]>([]);
  stance = $state<Stance | null>(null);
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

/** ⌘↵ or :w in the entry box: a new entry, filed into each destination. */
export async function submitComposer(): Promise<void> {
  const editor = ui.composer;
  if (!editor) return;
  const text = editor.state.doc.toString().trim();
  if (!text) return;
  const to = $state.snapshot(compose.dests);
  const hidden = hiddenHere(text, compose.stance);
  await act.addEntry(text, to, compose.stance);
  setDoc(editor, "");
  compose.stance = null;
  compose.extra = [];
  flash(hidden ? `${addedTo(to)}, hidden by the filter` : addedTo(to));
}
