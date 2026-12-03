// Which folds are open, worked out from the rows (pure, so tests reach it without the outline's
// state): what zM leaves open and keys added.
import type { Line } from "./lines";

/** zM: the open folds left once everything open under `rows`' top-level rows is closed. (A
 *  top-level row's key is its first two parts: `/entry` at Today, `thread/entry` in a thread or
 *  the pins view.) */
export function closedUnder(rows: Line[], expanded: string[]): string[] {
  const tops = new Set(rows.filter((r) => r.depth === 0).map((r) => r.key));
  return expanded.filter((k) => !tops.has(k.split("/").slice(0, 2).join("/")));
}

/** Open folds plus more keys, each once. */
export const withKeys = (expanded: string[], keys: string[]): string[] => [...new Set([...expanded, ...keys])];
