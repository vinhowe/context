// A pane whose name several threads go by (place.svelte.ts): which is it? j and k (or the arrows)
// move, return holds the one at the cursor (Choose.svelte shows them).
import { holdThread, place } from "./place.svelte";

export const choosing = $state({ at: 0 });

const MOVES: Partial<Record<string, number>> = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 };

/** A key while the choices are up: theirs, if it's one of theirs (true). */
export function chooseKey(e: KeyboardEvent): boolean {
  if (!place.choices.length || e.metaKey || e.ctrlKey || e.altKey) return false;
  const by = MOVES[e.key];
  if (by !== undefined) choosing.at = Math.min(Math.max(0, choosing.at + by), place.choices.length - 1);
  else if (e.key === "Enter") {
    const c = place.choices[choosing.at];
    if (c) holdThread(c.id);
  } else return false;
  return true;
}
