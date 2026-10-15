// Links to entries, in a thread's notes (docs/outline.md): plain markdown with a private address,
// `[title](entry:ID)`, so the notes read anywhere as a named link while pointing at the entry by its
// id (names find, ids identify). The title written there is only what it was called then: where a
// link is drawn, it's the entry's own title now.

/** A link to an entry, as written: its words, and the id. */
const LINK = /\[((?:[^\]\\]|\\.)*)\]\(entry:([A-Za-z0-9_-]+)\)/g;

export interface EntryLink {
  /** Where it is in the text. */
  from: number;
  to: number;
  /** Its words, as written. */
  words: string;
  entry: string;
}

/** The links in a text, in order. */
export function linksIn(text: string): EntryLink[] {
  return [...text.matchAll(LINK)].map((m) => ({
    from: m.index,
    to: m.index + m[0].length,
    words: (m[1] ?? "").replace(/\\(.)/g, "$1"),
    entry: m[2] ?? "",
  }));
}

/** The entries a text links to, each once, in the order first linked. */
export const linkedIn = (text: string): string[] => [...new Set(linksIn(text).map((l) => l.entry))];

/** A link to an entry called `title`, to write. */
export function linkTo(entry: string, title: string): string {
  const words = title
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\[\]]/g, (c) => `\\${c}`);
  return `[${words}](entry:${entry})`;
}
