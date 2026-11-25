// Stalls, for the diagnostics log. Main's own: its event loop held 300ms or more (keys reach the
// page through main, so while it's held they wait too), with what of ours ran in it (busy.ts).
// The pages' long frames (renderer lib/stalls.ts) are sent here and judged the same way. Only
// while you're there: not with the Mac idle for half a minute (no one was typing), nor within a
// few seconds either side of it sleeping, waking, locking, unlocking, or its screens going off or
// on (those are the Mac, not the app; the news of a wake can come after the stall it caused, so a
// stall waits that long before it's told). A gap of a minute or more is the Mac asleep.
import { powerMonitor, systemPreferences } from "electron";
import { ranBetween, watchCollections } from "./busy.js";
import { report } from "./diag.js";

const TICK_MS = 100;
const STALL_MS = 300;
const ASLEEP_MS = 60_000;
/** Idle this long (seconds), a stall isn't felt. */
const IDLE_S = 30;
/** This near (ms) to the Mac sleeping, waking, locking or unlocking, a stall is the Mac's. */
const AROUND_MS = 10_000;

/** When the Mac last slept, woke, locked, unlocked, or its screens went off or on. */
let changed = -Infinity;

function watchPower(): void {
  const seen = (): void => {
    changed = performance.now();
  };
  powerMonitor.on("suspend", seen);
  powerMonitor.on("resume", seen);
  powerMonitor.on("lock-screen", seen);
  powerMonitor.on("unlock-screen", seen);
  if (process.platform !== "darwin") return;
  systemPreferences.subscribeWorkspaceNotification("NSWorkspaceScreensDidSleepNotification", seen);
  systemPreferences.subscribeWorkspaceNotification("NSWorkspaceScreensDidWakeNotification", seen);
}

/** A stall that ended at `at` (performance.now()) after `ms`: into the log, if it was felt and
 *  wasn't the Mac's. Its words are asked for only then, so they can say what came out later. */
function judge(source: "main" | "renderer", at: number, ms: number, said: () => string): void {
  if (ms >= ASLEEP_MS || powerMonitor.getSystemIdleTime() >= IDLE_S) return;
  setTimeout(() => {
    if (Math.abs(changed - at) < AROUND_MS + ms) return;
    report({ source, level: "warn", message: said() });
  }, AROUND_MS);
}

export function watchMainStalls(): void {
  watchPower();
  watchCollections();
  let last = performance.now();
  setInterval(() => {
    const now = performance.now();
    const late = now - last - TICK_MS;
    last = now;
    if (late < STALL_MS) return;
    judge("main", now, late, () => {
      const ours = ranBetween(now - late - TICK_MS, now);
      return `stall: main held ${String(Math.round(late))}ms${ours ? `: ${ours}` : ", nothing of ours running"}`;
    });
  }, TICK_MS);
}

/** A page's long frame (`ms`), in its words. */
export function pageStall(ms: unknown, message: unknown): void {
  if (typeof ms !== "number" || typeof message !== "string") return;
  judge("renderer", performance.now(), ms, () => message);
}
