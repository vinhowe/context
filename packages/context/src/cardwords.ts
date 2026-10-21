// A card's words, cut in two for its parts: the name plate (the first link's words, the link kept;
// with no link, the first line) and the text box (everything else, as written, less what the cut
// left hanging: the comma after a name). A stashed page is only its link: its text box is empty,
// and the card shows the page's description there instead.
import type { Piece } from "./pane/words";

/** The rest, its first words' leading punctuation and spaces (left by the cut) taken off. */
function tidy(rest: Piece[]): Piece[] {
  const [first, ...more] = rest;
  if (typeof first !== "string") return rest;
  const t = first.replace(/^[\s,.;:–—-]+/, "");
  return t ? [t, ...more] : more;
}

export function nameAndRest(words: readonly Piece[]): { name: Piece[]; rest: Piece[] } {
  const at = words.findIndex((p) => typeof p !== "string");
  const link = words[at];
  if (link !== undefined) return { name: [link], rest: tidy([...words.slice(0, at), ...words.slice(at + 1)]) };
  const text = words.filter((p) => typeof p === "string").join("");
  const nl = text.indexOf("\n");
  return nl < 0 ? { name: [text], rest: [] } : { name: [text.slice(0, nl)], rest: tidy([text.slice(nl + 1)]) };
}
