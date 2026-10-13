// Focus as time: each focus opens a visit to a thread, and whatever comes next (another thread,
// leaving for no thread, going away) closes it. Focus is the person's, so a focus from any
// device moves you.
import type { Envelope, Id } from "./events";
import type { Model } from "./model";

/** A stretch of time in one thread, from a focus to whatever ended it. */
export interface Visit {
  thread: Id;
  start: string;
  /** Unset while you're still in it. */
  end?: string;
  /** What ended it: another thread ("switch", with `to`), leaving for no thread, going away, or
   *  the sidebar giving up the keyboard ("yield"). */
  how?: "switch" | "leave" | "idle" | "yield";
  to?: Id;
  /** The device the focus came from. */
  device?: string;
}

function endVisit(m: Model, at: string, how: Visit["how"], to?: Id): void {
  const v = m.openVisit();
  if (!v) return;
  v.end = at < v.start ? v.start : at;
  v.how = how;
  if (to) v.to = to;
}

export function focus(m: Model, { at, device, data }: Envelope<"focus">): void {
  const t = m.entries.get(data.thread);
  if (!t || t.deleted) return;
  const open = m.openVisit();
  if (open?.thread !== t.id) {
    if (open) endVisit(m, at, "switch", t.id);
    m.visits.push({ thread: t.id, start: at, device });
  }
  t.focusedAt = at;
  t.activeAt = at;
  // To the front, in place (replaying a long log does this thousands of times).
  const i = m.mru.indexOf(t.id);
  if (i !== 0) {
    if (i > 0) m.mru.splice(i, 1);
    m.mru.unshift(t.id);
  }
  m.inThread = true;
}

/** Out of `thread` (if you're in it), as of `at`. */
export function unfocus(
  m: Model,
  { at, thread, how }: { at: string; thread: Id; how: "leave" | "idle" | "yield" },
): void {
  if (m.openVisit()?.thread === thread) endVisit(m, at, how);
  if (m.mru[0] === thread) m.inThread = false;
}
