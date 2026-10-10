// Stance overall: how an entry in no thread stands with you (`feel`), the way a pin can be held
// overall. In a thread, stance is the filing's (restance); this is for loose captures, so the
// hot ones (4 and 5) come first in Today's Unsorted. Kept as stance is: the first as felt, later
// ones as readings, nothing overwritten.
import type { Envelope, Stance } from "./events";
import type { Entry, Model } from "./model";

/** As felt first, and the latest reading if there's been one (null: cleared). */
export interface Felt {
  felt?: Stance;
  read?: Stance | null;
}

/** An entry's stance overall, if it has one. */
export function stanceOverall(e: Entry): Stance | undefined {
  const o = e.overall;
  if (!o) return undefined;
  if (o.read !== undefined) return o.read ?? undefined;
  return o.felt;
}

export const FEEL_APPLY: { feel: (m: Model, ev: Envelope<"feel">) => void } = {
  feel: (m, { data }) => {
    const e = m.entries.get(data.entry);
    if (!e) return;
    const o = (e.overall ??= {});
    if (o.felt === undefined) o.felt = data.stance ?? undefined;
    else o.read = data.stance;
  },
};
