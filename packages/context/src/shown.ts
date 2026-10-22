// A card as the panel sends it (pane/rank.ts carded), checked, since it comes from another
// process: the entry's words cut at their links, its first link, what the link's preview has
// (description, site, picture and icon as data URLs), and the list it's in.
import { isPieces } from "./linked";
import type { Piece } from "./pane/words";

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
