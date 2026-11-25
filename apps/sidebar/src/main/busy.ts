// What main was doing, for its stalls (stalls.ts): our own work that took 20ms or more, named
// where it starts (an IPC message, a shortcut, a timer), and V8's garbage collections. A stall
// with nothing of ours in it was the Mac (paging main back in from swap, a busy WindowServer); one
// with a collection in it is our heap being walked; one with our work in it names where. Kept for
// the last minute only.
import { PerformanceObserver, constants } from "node:perf_hooks";

const RAN_MS = 20;
const KEEP_MS = 60_000;

interface Ran {
  name: string;
  start: number;
  ms: number;
}

const ran: Ran[] = [];

function note(r: Ran): void {
  ran.push(r);
  const old = performance.now() - KEEP_MS;
  while (ran[0] && ran[0].start < old) ran.shift();
}

/** Run `fn`, noting it under `name` if it held main for a while. */
export function timed<T>(name: string, fn: () => T): T {
  const start = performance.now();
  try {
    return fn();
  } finally {
    const ms = performance.now() - start;
    if (ms >= RAN_MS) note({ name, start, ms });
  }
}

const GC_KINDS: Record<number, string> = {
  [constants.NODE_PERFORMANCE_GC_MAJOR]: "gc",
  [constants.NODE_PERFORMANCE_GC_MINOR]: "gc (minor)",
  [constants.NODE_PERFORMANCE_GC_INCREMENTAL]: "gc (incremental)",
  [constants.NODE_PERFORMANCE_GC_WEAKCB]: "gc (weak callbacks)",
};

function gcName(e: PerformanceEntry): string {
  const detail: unknown = "detail" in e ? e.detail : null;
  const kind = typeof detail === "object" && detail !== null && "kind" in detail ? detail.kind : null;
  return (typeof kind === "number" ? GC_KINDS[kind] : undefined) ?? "gc";
}

/** Note V8's collections too (once, at start). */
export function watchCollections(): void {
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (e.duration >= RAN_MS) note({ name: gcName(e), start: e.startTime, ms: e.duration });
  }).observe({ entryTypes: ["gc"] });
}

/** What of ours ran between `from` and `to` (performance.now()), as "name 120ms, …"; "" if nothing. */
export function ranBetween(from: number, to: number): string {
  return ran
    .filter((r) => r.start < to && r.start + r.ms > from)
    .map((r) => `${r.name} ${String(Math.round(r.ms))}ms`)
    .join(", ");
}
