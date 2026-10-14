// Where a pane is held (?hold=): a thread by its name, or every pin; and whether that thread is
// there yet (Stash is made on its first stash: keep.ts).
import { titleOf, type Entry } from "$shared/model";
import { store } from "$lib/store.svelte";
import { track } from "$lib/track";

export const hold = decodeURIComponent(/[?&]hold=([^&]+)/.exec(location.search)?.[1] ?? "scrolling");

/** A thread by its name (the one most lately active, if names repeat). */
export function threadNamed(name: string): Entry | undefined {
  return store.model.threads().find((e) => !e.deleted && titleOf(e).trim().toLowerCase() === name);
}

export const place = $state({ missing: false });

$effect.root(() => {
  $effect.pre(() => {
    track(store.rev, store.ready);
    place.missing = store.ready && hold !== "pins" && !threadNamed(hold);
  });
});
