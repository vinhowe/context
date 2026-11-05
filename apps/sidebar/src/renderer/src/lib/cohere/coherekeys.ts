// :cohere, on the selected entry (or the one it was opened for): cohered today, or, if it is, not
// any more (cohere.ts), with its reminder (report.ts). The phone's deck is the usual way to cohere;
// this is the desktop's.
import type { Id } from "$shared/model";
import { dayOf } from "$shared/plan";
import { cohereDrafts } from "$shared/report";
import { perform } from "../history";
import { outline } from "../selection.svelte";
import { store } from "../store.svelte";
import { flash } from "../ui.svelte";

export async function cohereCommand(opened?: Id): Promise<void> {
  const entry = opened ?? outline.selected?.id;
  if (!entry) {
    flash("Select an entry to cohere", "warn");
    return;
  }
  const day = dayOf(Date.now());
  const on = !store.model.coheres.has(day, entry);
  await perform(on ? "cohere" : "uncohere", cohereDrafts(store.model, { entry, day, on }));
  flash(on ? "Cohered for today: u to undo" : "Not cohered today any more: u to undo");
}
