// Every statement a fact makes on the projection's tables (entries.ts, standing.ts, pinned.ts,
// buffered.ts), its data
// checked first (facts.ts): one that doesn't check makes none.
import { entries, entryOps, filings } from "./entries";
import { decodeData } from "./facts";
import { bufferOps, buffers } from "./buffered";
import { pinOps, pins } from "./pinned";
import { outcomes, planItems, planOps } from "./planned";
import { sittingOps, sittings } from "./sittings";
import { standing, standingOps } from "./standing";

/** The projection's tables. */
export const TABLES = { entries, filings, standing, pins, buffers, sittings, planItems, outcomes };

/** Who said a fact, when, and from where. */
export interface Said {
  at: string;
  actor: string;
  device: string;
}

export function factOps(type: string, data: unknown, { at, actor, device }: Said) {
  const d = decodeData(type, data);
  if (d === null) return [];
  return [
    ...entryOps(type, d, at, actor),
    ...standingOps(type, d, { device }),
    ...pinOps(type, d, at),
    ...bufferOps(type, d),
    ...sittingOps(type, d),
    ...planOps(type, d, at),
  ];
}
