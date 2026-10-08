// Main's own stalls, for the diagnostics log: its event loop held 300ms or more. Keys reach the
// page through main, so while it's held they wait too. (A gap of a minute or more is the Mac
// asleep, not a stall.)
import { report } from "./diag.js";

const TICK_MS = 100;
const STALL_MS = 300;
const ASLEEP_MS = 60_000;

export function watchMainStalls(): void {
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    last = now;
    if (late >= STALL_MS && late < ASLEEP_MS)
      report({ source: "main", level: "warn", message: `stall: main held ${String(Math.round(late))}ms` });
  }, TICK_MS);
}
