// A thread's backlinks (docs/outliner.md): the entries whose text refers to it (`[[ID]]`) and
// that aren't filed in it, newest first, after its children under "Linked from", a section that
// folds by default on arrival. On one, f files it here and m moves it here, dropping selection at
// its new position in the thread.
import type { Entry, Model } from "$shared/model";
import type { Line, TopSection } from "./outline";

/** The thread's "Linked from" section (none when nothing refers to it from outside), newest first. */
export function linksOf(m: Model, thread: Entry, hidden: ReadonlySet<string>): TopSection[] {
  const entries = m.backlinks
    .of(thread.id)
    .map((id) => m.get(id))
    .filter((e): e is Entry => !!e && !e.deleted && !e.filings.has(thread.id) && !hidden.has(e.id))
    .sort((a, b) => (a.createdAt > b.createdAt ? -1 : a.createdAt < b.createdAt ? 1 : 0));
  return entries.length ? [{ section: "links", entries }] : [];
}

/** In a thread, its children first, then its sections (Linked from) with their headings. */
export function childrenFirst(rows: readonly Line[], headed: (sectioned: Line[]) => Line[]): Line[] {
  return [...rows.filter((r) => !r.section), ...headed(rows.filter((r) => !!r.section))];
}
