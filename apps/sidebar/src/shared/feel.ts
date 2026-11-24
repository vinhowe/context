// Stance (1–5) belongs to the entry: how it stands with you, wherever it's filed, or in no
// thread. Kept as stance always was: the first as felt, later ones as readings, nothing
// overwritten. Said as `feel`.
import type { Stance } from "./events";
import type { Entry } from "./model";

/** As felt first, and the latest reading if there's been one (null: cleared). */
export interface Felt {
  felt?: Stance;
  read?: Stance | null;
}

/** An entry's stance, if it has one. */
export function stanceOf(e: Entry): Stance | undefined {
  const s = e.stance;
  if (!s) return undefined;
  if (s.read !== undefined) return s.read ?? undefined;
  return s.felt;
}
