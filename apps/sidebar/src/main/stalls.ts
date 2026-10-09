// Main's own stalls, for the diagnostics log: its event loop held 300ms or more. Keys reach the
// page through main, so while it's held they wait too. Only while you're there: not with the Mac
// idle for half a minute (no one was typing), nor within a few seconds either side of it sleeping,
// waking, locking or unlocking (those are the Mac, not the app; the news of a wake can come after
// the stall it caused, so a stall waits that long before it's told). A gap of a minute or more is
// the Mac asleep.
import { powerMonitor } from "electron";
import { report } from "./diag.js";

const TICK_MS = 100;
const STALL_MS = 300;
const ASLEEP_MS = 60_000;
/** Idle this long (seconds), a stall isn't felt. */
const IDLE_S = 30;
/** This near (ms) to the Mac sleeping, waking, locking or unlocking, a stall is the Mac's. */
const AROUND_MS = 10_000;

export function watchMainStalls(): void {
  let last = performance.now();
  let changed = -Infinity;
  const seen = (): void => {
    changed = performance.now();
  };
  powerMonitor.on("suspend", seen);
  powerMonitor.on("resume", seen);
  powerMonitor.on("lock-screen", seen);
  powerMonitor.on("unlock-screen", seen);
  setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    last = now;
    if (late < STALL_MS || late >= ASLEEP_MS || powerMonitor.getSystemIdleTime() >= IDLE_S) return;
    setTimeout(() => {
      if (Math.abs(changed - now) < AROUND_MS + late) return;
      report({ source: "main", level: "warn", message: `stall: main held ${String(Math.round(late))}ms` });
    }, AROUND_MS);
  }, TICK_MS);
}
