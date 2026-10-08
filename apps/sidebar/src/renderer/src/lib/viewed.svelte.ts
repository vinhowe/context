// The threads looked at on this device, most recent first: what ⌥Tab walks (and - and the stack in
// the header) while focus tracking is off. Then going into a thread records nothing in the log, so
// the log's focus stack stands still, but it's still the last thing you looked at. (With tracking
// on, the log's stack is what you've looked at, everywhere, and undo takes a focus back.) Kept
// across restarts, on this device only; the log's stack follows it.
import { isThread, type Entry, type Id, type Model } from "$shared/model";

const KEY = "sidebar.viewed";
const KEEP = 50;

function load(): Id[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is Id => typeof x === "string") : [];
  } catch {
    return [];
  }
}

const viewed = $state({ ids: load() });

/** A thread came on screen. */
export function sawThread(id: Id): void {
  if (viewed.ids[0] === id) return;
  viewed.ids = [id, ...viewed.ids.filter((x) => x !== id)].slice(0, KEEP);
  try {
    localStorage.setItem(KEY, JSON.stringify(viewed.ids));
  } catch {
    /* kept for this session only */
  }
}

/** The stack: with tracking on, the log's; off, threads looked at here, then the log's. */
export function viewedStack(m: Model): readonly Entry[] {
  if (m.tracking) return m.stack();
  const ids = [...viewed.ids, ...m.stack().map((e) => e.id)];
  return ids
    .filter((id, i) => ids.indexOf(id) === i)
    .map((id) => m.get(id))
    .filter((e): e is Entry => !!e && !e.deleted && isThread(e));
}
