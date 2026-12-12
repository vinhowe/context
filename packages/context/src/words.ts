// An entry's words as the off-ramp shows them (its cards and its top so far): as written, cut at
// each link, markdown's (its words show) or a bare address (its host shows), for the page to draw
// (linked.ts). Other markdown is left as it is.

export type Piece = string | { words: string; url: string };

/** An address, its parentheses kept when they're balanced (Wikipedia's "Contact_(novel)"). */
const ADDRESS = String.raw`https?:\/\/(?:[^\s()]|\([^\s()]*\))+`;
const LINK = new RegExp(String.raw`\[((?:\\.|[^\]\\])+)\]\((${ADDRESS})\)|(${ADDRESS})`, "g");

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The words cut at each link. */
export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(LINK)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const url = m[2] ?? m[3] ?? "";
    out.push({ words: m[1]?.replace(/\\(.)/g, "$1") ?? hostOf(url), url });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/** The first address the words link to, if any. */
export const firstLink = (text: string): string | null => pieces(text).find((p) => typeof p !== "string")?.url ?? null;

/** Whether there's anything written besides the links (a stashed page is only its link). */
export const ownWords = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(
    pieces(text)
      .filter((p) => typeof p === "string")
      .join(""),
  );

function tidyRest(rest: Piece[]): Piece[] {
  const [first, ...more] = rest;
  if (typeof first !== "string") return rest;
  const t = first.replace(/^[\s,.;:–—-]+/, "");
  return t ? [t, ...more] : more;
}

/** Split a card's pieces into its name plate (first link or first line) and text box remainder. */
export function nameAndRest(words: readonly Piece[]): { name: Piece[]; rest: Piece[] } {
  const at = words.findIndex((p) => typeof p !== "string");
  const link = words[at];
  if (link !== undefined) return { name: [link], rest: tidyRest([...words.slice(0, at), ...words.slice(at + 1)]) };
  const text = words.filter((p) => typeof p === "string").join("");
  const nl = text.indexOf("\n");
  return nl < 0 ? { name: [text], rest: [] } : { name: [text.slice(0, nl)], rest: tidyRest([text.slice(nl + 1)]) };
}
