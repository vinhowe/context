// Every statement a fact makes on the projection's tables (entries.ts, standing.ts), its data
// checked first (facts.ts): one that doesn't check makes none.
import { entries, entryOps, filings } from "./entries";
import { decodeData } from "./facts";
import { standing, standingOps } from "./standing";

/** The projection's tables. */
export const TABLES = { entries, filings, standing };

export function factOps(type: string, data: unknown, at: string, actor: string) {
  const d = decodeData(type, data);
  return d === null ? [] : [...entryOps(type, d, at, actor), ...standingOps(type, d)];
}
