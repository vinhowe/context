// :open: the thread (the selected row if it's a thread, else the one you're in) open, whatever it
// was: a finished one taken up again. Undoable.
import { isThread, titleOf, type Entry } from "$shared/model";
import * as act from "./actions";
import { outline } from "./selection.svelte";
import { flash } from "./ui.svelte";
import { view } from "./view.svelte";

function threadHere(): Entry | undefined {
  const r = outline.selected;
  if (r && isThread(r)) return r;
  return view.current;
}

export async function openCommand(): Promise<void> {
  const t = threadHere();
  if (!t) return;
  await act.reopen(t.id);
  flash(`${titleOf(t)} is open`);
}
