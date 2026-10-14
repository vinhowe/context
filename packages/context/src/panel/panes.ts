// What the panel's panes hold, from the model: Reading's rows (the "reading" thread's entries, each
// subthread a row with its own under it, deeper), Scrolling's (the "scrolling" thread's, oldest
// first, so the newest is by the box), and every pin that holds (overall and in threads), as the
// sidebar lists them. Nothing private.
import { isThread, titleOf, type Entry, type Model } from "$shared/model";
import { pinsAll, type Pin } from "$shared/pins";

export interface Row {
  entry: Entry;
  depth: number;
  thread: boolean;
}

/** A thread by its name (the one most lately active, if names repeat). */
export const threadNamed = (m: Model, name: string): Entry | undefined =>
  m.threads().find((t) => !t.deleted && titleOf(t).trim().toLowerCase() === name);

function rowsOf(m: Model, thread: Entry, hidden: ReadonlySet<string>, depth: number): Row[] {
  return m.members(thread.id).flatMap((e) => {
    if (hidden.has(e.id)) return [];
    if (!isThread(e)) return [{ entry: e, depth, thread: false }];
    return [{ entry: e, depth, thread: true }, ...rowsOf(m, e, hidden, depth + 1)];
  });
}

/** A thread's rows, its subthreads' under each; null if there's no thread by that name. */
export function threadRows(m: Model, name: string, deep: boolean): Row[] | null {
  const t = threadNamed(m, name);
  if (!t) return null;
  const hidden = m.privacy.scope(m);
  return deep
    ? rowsOf(m, t, hidden, 0)
    : m.members(t.id).flatMap((e) => (hidden.has(e.id) ? [] : [{ entry: e, depth: 0, thread: isThread(e) }]));
}

/** Every pin that holds, newest first, none in a private thread. */
export function pins(m: Model): Pin[] {
  const hidden = m.privacy.scope(m);
  return pinsAll(m).filter((p) => !hidden.has(p.entry) && !(p.thread && hidden.has(p.thread)) && m.get(p.entry));
}
