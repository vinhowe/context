// References to entries, in any entry's text (a thread's notes too): `[[ID]]`, the entry's id
// alone. What an entry says can change and two can say the same, so a reference keeps only which
// one it is, and wherever it's shown it's drawn as the entry is now (its title, crossed off or
// not). `[[words]]` that aren't an entry's id are only text.

/** `[[id]]`: an id's characters only (ids are ULIDs; the sample's are short words). */
const REF = /\[\[([A-Za-z0-9_-]{1,64})\]\]/g;

export interface Ref {
  /** Where it is in the text. */
  from: number;
  to: number;
  entry: string;
}

/** The references in a text, in order (each still to be checked against the entries). */
export const refsIn = (text: string): Ref[] =>
  [...text.matchAll(REF)].map((m) => ({ from: m.index, to: m.index + m[0].length, entry: m[1] ?? "" }));

/** A reference to an entry, to write. */
export const refTo = (entry: string): string => `[[${entry}]]`;

/** Who refers to whom (`[[ID]]` in an entry's text), kept as texts are written and edited: an
 *  entry's backlinks (docs/outliner.md). */
export class Backlinks {
  private readonly to = new Map<string, Set<string>>();
  private readonly from = new Map<string, readonly string[]>();

  /** `entry`'s text is now `text`. */
  set(entry: string, text: string): void {
    for (const t of this.from.get(entry) ?? []) this.to.get(t)?.delete(entry);
    const refs = [...new Set(refsIn(text).map((r) => r.entry))].filter((t) => t !== entry);
    this.from.set(entry, refs);
    for (const t of refs) this.to.set(t, (this.to.get(t) ?? new Set()).add(entry));
  }

  /** The entries whose text refers to `entry`. */
  of(entry: string): readonly string[] {
    return [...(this.to.get(entry) ?? [])];
  }
}
