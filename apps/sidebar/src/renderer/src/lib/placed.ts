// A thread's entries, as its page has them (docs/outline.md): what's crossed off (under "N closed"),
// what's placed (linked from the thread's notes: in the notes' order), and what's captured (filed
// in, not linked: in the order it came). Each entry once.
import { linkedIn } from "$shared/entrylinks";
import type { Entry } from "$shared/model";
import { isRow, type Line } from "./lines";

export interface ThreadParts {
  closed: Entry[];
  placed: Entry[];
  captured: Entry[];
}

export function partsOf(members: readonly Entry[], thread: Entry): ThreadParts {
  const live = members.filter((e) => !e.crossed);
  const byId = new Map(live.map((e) => [e.id, e]));
  const placed = linkedIn(thread.text).flatMap((id) => {
    const e = byId.get(id);
    return e ? [e] : [];
  });
  const isPlaced = new Set(placed.map((e) => e.id));
  return { closed: members.filter((e) => e.crossed), placed, captured: live.filter((e) => !isPlaced.has(e.id)) };
}

/** Where what's captured starts among a thread's rows, when some of it is placed (none: no line). */
export function capturedAt(rows: readonly Line[], thread: Entry | undefined): number | undefined {
  if (!thread) return undefined;
  const placed = new Set(linkedIn(thread.text));
  if (!placed.size) return undefined;
  const i = rows.findIndex((r) => isRow(r) && r.depth === 0 && !placed.has(r.entry.id) && !r.key.includes("/closed"));
  return i > 0 ? i : undefined;
}
