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

/** A line of the notes, asked to be an entry: the entry it already links (when it links one and
 *  says nothing else), or how to make it one: what stays in front (a list's marker, a heading's
 *  hashes), its words (the entry's text) and whether it was ticked (`- [x]`). Nothing for a line
 *  with nothing to say, or more than one link. */
export type LineEntry = { linked: string } | { prefix: string; words: string; ticked: boolean };

const MARKER = /^(\s*(?:[-*+]|\d+[.)]|#{1,6})\s+)?(?:\[([ xX])\]\s+)?/;

/** A line's marker (a list's, a heading's hashes), its tick if any, and its words after them. */
function marked(line: string): { prefix: string; ticked: boolean; words: string } {
  const m = MARKER.exec(line);
  const tick = m?.[2] ?? " ";
  return { prefix: m?.[1] ?? "", ticked: tick !== " ", words: line.slice(m?.[0].length ?? 0).trim() };
}

export function lineEntry(line: string): LineEntry | null {
  const links = linksIn(line);
  const first = links[0];
  if (links.length > 1) return null;
  if (first) return marked(line.slice(0, first.from) + line.slice(first.to)).words ? null : { linked: first.entry };
  const m = marked(line);
  return m.words ? m : null;
}
