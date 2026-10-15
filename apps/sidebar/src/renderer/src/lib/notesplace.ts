// Where you were in each thread's notes (the cursor), kept on this device, so b goes back there as
// a note reopened does: in vim's normal mode, where you left it. A thread whose notes you've never
// been in opens writing at their end. Not a fact: it's this device's, like a draft (drafts.ts).
import type { Id } from "$shared/model";

const KEY = "sidebar.notesPlace";
/** How many threads it remembers (the most recent). */
const KEPT = 200;

function read(): Record<string, number> {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    if (typeof v !== "object" || v === null) return {};
    return Object.fromEntries(Object.entries(v).filter((e): e is [string, number] => typeof e[1] === "number"));
  } catch {
    return {};
  }
}

/** Where the cursor was in a thread's notes, if you've been in them. */
export const notesPlace = (thread: Id): number | undefined => read()[thread];

/** The cursor left a thread's notes here. */
export function keepNotesPlace(thread: Id, at: number): void {
  const { [thread]: _was, ...rest } = read();
  const kept = Object.entries({ ...rest, [thread]: at }).slice(-KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // (No storage: the notes open at their end next time.)
  }
}
