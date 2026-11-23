// :names: which threads' first lines are their names (docs/outliner.md). A thread named on the
// phone, or before names were apart from the text, is shown by its first line; here you say which
// of those lines are names (a `title` each, the line as it is), and the rest are where its text
// begins. The short ones are checked to begin with. Private threads aren't listed: they're named
// with :rename, in them.
import { isThread, titleOf, type Draft, type Id, type Model } from "$shared/model";

export interface Unnamed {
  id: Id;
  line: string;
  /** Looks like a name: three words or fewer, and short. */
  short: boolean;
}

const looksLikeName = (line: string): boolean => line.length <= 30 && line.split(/\s+/).length <= 3;

/** The threads with no name said, most recently active first. */
export function unnamed(m: Model): Unnamed[] {
  const hidden = m.privacy.scope(m);
  return [...m.entries.values()]
    .filter((e) => !e.deleted && !e.title && isThread(e) && !m.buffers.has(e.id) && !hidden.has(e.id))
    .sort((a, b) => (a.activeAt < b.activeAt ? 1 : a.activeAt > b.activeAt ? -1 : 0))
    .map((e) => {
      const line = titleOf(e);
      return { id: e.id, line, short: looksLikeName(line) };
    });
}

/** The names said by the lines checked. */
export const namesFor = (rows: readonly Unnamed[], checked: ReadonlySet<Id>): Draft[] =>
  rows.filter((r) => checked.has(r.id)).map((r) => ({ type: "title", data: { entry: r.id, title: r.line } }));
