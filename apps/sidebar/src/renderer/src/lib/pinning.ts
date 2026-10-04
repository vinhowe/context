// Pins, intent → facts: P and :pin (pin, or renew or change the term), :unpin and dd on a pin
// (each one batch, so one undo). What's pinned and what's due is in $shared/pins.
import type { Draft, Id } from "$shared/model";
import { perform } from "./history";
import { store } from "./store.svelte";

const pinDraft = (entry: Id, thread: Id | null, until: string | null): Draft => ({
  type: "pin",
  data: { entry, thread, until },
});

/** Pinned in that thread (null: overall) until a day (null: always). Already pinned: renewed, or
 *  the term changed. */
export function pin(entry: Id, thread: Id | null, until: string | null): Promise<string[]> {
  const renewing = !!store.model.pins.get(thread, entry);
  return perform(renewing ? "renew pin" : "pin", [pinDraft(entry, thread, until)]);
}

export function unpin(entry: Id, thread: Id | null): Promise<string[]> {
  return perform("unpin", [{ type: "unpin", data: { entry, thread } }]);
}

/** :pin while editing an entry in place: the text saved (if it changed) and the pin, one step. */
export function editAndPin(entry: Id, thread: Id | null, text: string | null, until: string | null): Promise<string[]> {
  const edit: Draft[] = text === null ? [] : [{ type: "edit", data: { entry, text } }];
  const renewing = !!store.model.pins.get(thread, entry);
  return perform(renewing ? "renew pin" : "pin", [...edit, pinDraft(entry, thread, until)]);
}

/** Pinning what's being written (#pin): appended right after it's created and filed, in the
 *  same batch. */
export const pinOnSend = pinDraft;
