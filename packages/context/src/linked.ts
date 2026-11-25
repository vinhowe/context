// The off-ramp's words on the page: the pieces the panel cut them into (pane/words.ts), as text
// and links. Cut there, since the content script shares no code with the panel.
import type { Piece } from "./pane/words";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isPiece = (v: unknown): v is Piece =>
  typeof v === "string" || (isRecord(v) && typeof v.words === "string" && typeof v.url === "string");
export const isPieces = (v: unknown): v is Piece[] => Array.isArray(v) && v.every(isPiece);

/** The pieces as nodes: text, and a link for each link (opening it, nothing else). */
export function linked(pieces: Piece[]): Node[] {
  return pieces.map((p) => {
    if (typeof p === "string") return document.createTextNode(p);
    const a = document.createElement("a");
    a.href = p.url;
    a.textContent = p.words;
    a.addEventListener("click", (e) => {
      e.stopPropagation();
    });
    return a;
  });
}
