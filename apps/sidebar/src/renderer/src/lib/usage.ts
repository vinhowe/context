// The window's side of usage counting ($shared/usage): used() is called where a feature is used,
// and does no more than count (a check and a map increment); the counts go to main once a minute,
// when the keyboard goes back, and when the page goes away (tally.ts sets that up, and where
// things happen: the view and the selected row). While an agent drives the window over CDP
// (scripts/cdp.ts marks it), counts say so, and the report leaves them out.
import type { Feature } from "$shared/features";
import { Tally, type Count, type Row, type View } from "$shared/usage";

/** How long after an agent's last key its counts are its own. */
const DRIVEN_MS = 2 * 60_000;

interface Where {
  in?: View;
  row?: Row;
}

const counts = new Tally();
let where: () => Where = () => ({});
let send: (counts: Count[]) => void = () => undefined;

/** scripts/cdp.ts sets window.__usageDriven to when it last sent input. */
function driven(now: number): boolean {
  const at: unknown = Reflect.get(globalThis, "__usageDriven");
  return typeof at === "number" && now - at < DRIVEN_MS;
}

export function used(f: Feature, via?: string): void {
  try {
    const now = Date.now();
    counts.add({ f, ...(via ? { via } : {}), ...where(), ...(driven(now) ? { by: "cdp" } : {}) }, now);
  } catch {
    /* counting must never get in the way */
  }
}

/** Send what's been counted to main. */
export function flushUsage(): void {
  const out = counts.drain();
  if (!out.length) return;
  try {
    send(out);
  } catch {
    /* dropped */
  }
}

export function configureUsage(o: { where: () => Where; send: (counts: Count[]) => void }): void {
  where = o.where;
  send = o.send;
}
