// Card and link-piece wire guards and DOM link rendering shared by the off-ramp.
import type { Piece } from "./words";

export interface Shown {
  id: string;
  words: Piece[];
  url: string | null;
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
  from?: string;
}

export interface Pair {
  a: Shown;
  b: Shown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isPiece = (v: unknown): v is Piece =>
  typeof v === "string" || (isRecord(v) && typeof v.words === "string" && typeof v.url === "string");
export const isPieces = (v: unknown): v is Piece[] => Array.isArray(v) && v.every(isPiece);

/** Render pieces as DOM text and anchor nodes. */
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

const OPTIONAL = ["description", "site", "image", "icon", "from"] as const;
const isShown = (v: unknown): v is Shown =>
  isRecord(v) &&
  typeof v.id === "string" &&
  isPieces(v.words) &&
  (typeof v.url === "string" || v.url === null) &&
  OPTIONAL.every((k) => v[k] === undefined || typeof v[k] === "string");

export const pairOf = (v: unknown): Pair | null =>
  isRecord(v) && isShown(v.a) && isShown(v.b) ? { a: v.a, b: v.b } : null;

/** A picture to show: a data URL of an image (the page can't reach the hub itself). */
export const dataUrl = (v: unknown): v is string => typeof v === "string" && v.startsWith("data:image/");
