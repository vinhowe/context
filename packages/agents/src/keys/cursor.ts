/**
 * A cursor over a list that changes under it. The cursor holds an id, never an index, so live
 * updates (a thread jumping to the top of the list, new transcript items) cannot move it to a
 * different entry.
 */

export interface Cursor {
  /** The entry under the cursor; null until the reader moves it. */
  readonly id: string | null;
  /** Where that entry last was, to land on its neighbour if it goes away. */
  readonly index: number;
  /** Stays on the last entry as entries are added, like `tail -f`. */
  readonly atEnd: boolean;
}

export const START: Cursor = { id: null, index: 0, atEnd: false };
export const END: Cursor = { id: null, index: 0, atEnd: true };

/** The id under the cursor for this list: its own entry, else the nearest one left. */
export function resolve(cursor: Cursor, ids: readonly string[]): string | null {
  if (ids.length === 0) return null;
  if (cursor.atEnd) return ids.at(-1) ?? null;
  if (cursor.id !== null && ids.includes(cursor.id)) return cursor.id;
  return ids[Math.min(cursor.index, ids.length - 1)] ?? null;
}

/** The cursor pointing at `id`. */
export function at(ids: readonly string[], id: string, follow = false): Cursor {
  const index = ids.indexOf(id);
  return { id, index: Math.max(index, 0), atEnd: follow && index === ids.length - 1 };
}

/**
 * Moves by `delta` entries, stopping at either end. With `follow`, landing on the last entry
 * keeps the cursor there as entries are added.
 */
export function move(cursor: Cursor, ids: readonly string[], delta: number, follow = false): Cursor {
  if (ids.length === 0) return cursor;
  const current = resolve(cursor, ids);
  const from = current === null ? 0 : ids.indexOf(current);
  const index = Math.max(0, Math.min(ids.length - 1, from + delta));
  const id = ids[index];
  return id === undefined ? cursor : { id, index, atEnd: follow && index === ids.length - 1 };
}

export function first(ids: readonly string[]): Cursor {
  const id = ids[0];
  return id === undefined ? START : { id, index: 0, atEnd: false };
}

export function last(ids: readonly string[], follow = false): Cursor {
  return { id: ids.at(-1) ?? null, index: Math.max(ids.length - 1, 0), atEnd: follow };
}
