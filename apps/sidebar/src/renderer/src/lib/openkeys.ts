// + (and :open): whether a thread is for planning (the user's: not everything is a pursuit, and
// what isn't shouldn't be suggested to plan). Threads are for planning unless you say; + keeps one
// out (C's finder and the choosing line leave it out; it says "not for planning"), and + again puts
// it back, no outcome said (:finish and :letgo end a thread with one). In C's finder, ⌘⌫ on a
// suggestion keeps it out too. On a thread row, that thread; else the thread you're in. Undoable.
import { isThread, titleOf, type Entry, type Id } from "$shared/model";
import * as act from "./actions";
import { keepSelected, outline } from "./selection.svelte";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

/** Which way a thread stands: "for" planning (it can be suggested), "out" of it (+), or neither
 *  (finished, a habit, or not a thread). */
export function planningOf(e: Entry): "for" | "out" | undefined {
  if (!isThread(e) || e.habit || e.state === "resolved") return undefined;
  return e.state === "closed" ? "out" : "for";
}

/** The thread + acts on: the selected row if it's a thread, else the thread you're in. */
function threadHere(): Entry | undefined {
  const r = outline.selected;
  if (r && isThread(r)) return r;
  return view.current;
}

/** Out of planning, or back in it: what the message says. */
const said = (t: Entry, on: boolean): string =>
  `${titleOf(t)} ${on ? "is for planning again" : "is kept out of planning: C won't suggest it"}, u to undo`;

/** +: out of planning, or back in. */
export async function toggleOpen(): Promise<void> {
  const t = threadHere();
  if (!t) {
    flash("+ keeps a thread out of planning: select one, or go into it", "warn");
    return;
  }
  if (t.state === "resolved") {
    flash("That's finished: :open takes it up again", "warn");
    return;
  }
  const on = t.state === "closed";
  await keepSelected(() => act.setOpen(t.id, on));
  flash(said(t, on));
}

/** C's ⌘⌫: this one out of planning, from where it was suggested. */
export async function keepOut(id: Id): Promise<void> {
  const t = store.model.get(id);
  if (!t || !isThread(t)) {
    flash("Only a thread can be kept out of planning", "warn");
    return;
  }
  await act.setOpen(id, false);
  flash(said(t, false));
}

/** :open: open, whatever it was (a finished thread too). */
export async function openCommand(): Promise<void> {
  const t = threadHere();
  if (!t) return;
  await act.setOpen(t.id, true);
  flash(`${titleOf(t)} is open, for planning`);
}
