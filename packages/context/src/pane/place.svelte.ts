// Where a pane is held (?hold=): a thread, or every pin. Names find, ids identify: the thread is
// found by its name once ("reading", "scrolling", "stash"; by the sidebar's rule, names.ts), then
// held by its id, kept on this device (chrome.storage.local), and found by name again only once
// it's gone. One live thread called that is it; with several, the pane offers them to choose from
// (Choose.svelte); with none, it says there's nothing yet (Stash is made with its first stash, and
// held: keep.ts).
import type { Entry, Id } from "$shared/model";
import { byName } from "$shared/names";
import { store } from "$lib/store.svelte";
import { track } from "$lib/track";

export const hold = decodeURIComponent(/[?&]hold=([^&]+)/.exec(location.search)?.[1] ?? "scrolling");
const KEY = `hold:${hold}`;

export const place = $state<{
  /** The thread held (null: none yet, or one to choose). */
  id: Id | null;
  /** Several threads go by the name: which is it? The most lately active first. */
  choices: Entry[];
  /** No thread by the name yet. */
  missing: boolean;
  /** The id kept on this device (undefined: not read yet). */
  kept: Id | null | undefined;
}>({ id: null, choices: [], missing: false, kept: undefined });

/** Hold this thread, here and from now on. */
export function holdThread(id: Id): void {
  Object.assign(place, { id, choices: [], missing: false, kept: id });
  void chrome.storage.local.set({ [KEY]: id });
}

/** The thread held, the one kept if it's still there, else found by name. */
function settle(): void {
  if (hold === "pins" || !store.ready || place.kept === undefined) return;
  const kept = place.kept === null ? undefined : store.model.entries.get(place.kept);
  if (kept && !kept.deleted) {
    if (place.id !== kept.id) Object.assign(place, { id: kept.id, choices: [], missing: false });
    return;
  }
  const found = byName(store.model, hold);
  if ("one" in found) return holdThread(found.one.id);
  Object.assign(place, { id: null, choices: "several" in found ? found.several : [], missing: "none" in found });
}

void chrome.storage.local.get(KEY).then((got) => {
  const v: unknown = got[KEY];
  place.kept = typeof v === "string" ? v : null;
});

$effect.root(() => {
  $effect.pre(() => {
    track(store.rev, store.ready, place.kept);
    settle();
  });
});
