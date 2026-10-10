// Stance (1–5) belongs to the entry: how it stands with you, wherever it's filed, or in no
// thread. Kept as stance always was: the first as felt, later ones as readings, nothing
// overwritten. Written as `feel`; earlier logs said it per filing (`restance`, and `file` with a
// stance), and those facts still count, toward the entry: whichever thread it was said from, the
// latest reading is the entry's.
import type { Envelope, Stance } from "./events";
import type { Entry, Model } from "./model";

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

/** A stance said about an entry: the first felt, after that a reading. */
export function feel(e: Entry, stance: Stance | null): void {
  const s = (e.stance ??= {});
  if (s.felt === undefined) s.felt = stance ?? undefined;
  else s.read = stance;
}

export const FEEL_APPLY: {
  feel: (m: Model, ev: Envelope<"feel">) => void;
  restance: (m: Model, ev: Envelope<"restance">) => void;
} = {
  feel: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (e) feel(e, data.stance);
  },
  // (From earlier logs: said from a thread, it's the entry's all the same.)
  restance: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (e) feel(e, data.stance);
  },
};
