// Stalls, for the diagnostics log: a frame that took 300ms or more, how much of it the page was
// blocked, and what of ours ran in it. A long frame with nothing of ours in it was waiting on the
// machine (coming back from swap, a busy GPU); one with our code names where. So a freeze can be
// looked at afterwards (errors.jsonl), not only while it's happening. Main decides whether it's
// logged: not while the Mac was idle, sleeping or waking (main/stalls.ts).
import { sidebar } from "$lib/ipc";
const STALL_MS = 300;
const SCRIPT_MS = 20;

interface Script {
  invoker: string;
  duration: number;
  sourceFunctionName: string;
}
interface LongFrame extends PerformanceEntry {
  blockingDuration: number;
  scripts: Script[];
}
const isLongFrame = (e: PerformanceEntry): e is LongFrame => "blockingDuration" in e && "scripts" in e;

function said(f: LongFrame): string {
  const ran = f.scripts
    .filter((s) => s.duration >= SCRIPT_MS)
    .map(
      (s) =>
        `${s.invoker} ${String(Math.round(s.duration))}ms${s.sourceFunctionName ? ` (${s.sourceFunctionName})` : ""}`,
    );
  const head = `stall: a frame took ${String(Math.round(f.duration))}ms, ${String(Math.round(f.blockingDuration))}ms blocked`;
  return ran.length ? `${head}: ${ran.join(", ")}` : `${head}, nothing of ours running`;
}

export function watchStalls(): void {
  try {
    new PerformanceObserver((list) => {
      for (const e of list.getEntries())
        if (isLongFrame(e) && e.duration >= STALL_MS) sidebar.reportStall(e.duration, said(e));
    }).observe({ type: "long-animation-frame" });
  } catch {
    /* not in this browser: no stall log */
  }
}
