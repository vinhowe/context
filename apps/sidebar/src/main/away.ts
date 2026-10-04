// Away: stop being "in" a thread after a long absence. 30+ minutes with no input, asleep or
// locked that long, or the app not running that long, and you're no longer in the thread you
// left: it gets an unfocus stamped with when you actually went away, so the time shown in the
// thread's log is time you were there.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { powerMonitor } from "electron";
import { writeAtomic } from "./files.js";
import type { EventLog } from "./store.js";
import { usedMain } from "./usage.js";

/** 30 minutes; SIDEBAR_AWAY_MS shortens it for testing (with SIDEBAR_DATA, never on real data). */
const AWAY_MS = Number(process.env.SIDEBAR_AWAY_MS) || 30 * 60 * 1000;
const BEAT_MS = 60_000;

/** End the visit you're in, as of when you went away; says what it decided (in the app's log:
 *  ids and times only), so an absence that didn't end a visit can be told from one never seen. */
/** Why, in one word, for the usage count. */
const WHY_WORD = { idle: "idle", "asleep or locked": "asleep", "not running": "stopped" } as const;

function leaveForAway(log: EventLog, since: number, why: keyof typeof WHY_WORD): void {
  const current = log.model.current;
  const visit = log.model.openVisit();
  const away = `${why} since ${new Date(since).toISOString()}`;
  // Focus is the person's: this machine sitting idle only ends a focus made on this machine.
  // (In a thread from the phone, the laptop being shut doesn't take you out of it.)
  if (!current) console.log(`[away] ${away}: in no thread`);
  else if (visit?.device !== log.device) console.log(`[away] ${away}: the visit is from ${visit?.device ?? "nowhere"}`);
  else {
    log.append([
      { type: "unfocus", data: { thread: current.id, reason: "idle", since: new Date(since).toISOString() } },
    ]);
    console.log(`[away] ${away}: left ${current.id}`);
    usedMain("auto.away", WHY_WORD[why]);
  }
}

/** When the app last ran (the heartbeat file), or 0. */
function lastAlive(file: string): number {
  try {
    return Number(readFileSync(file, "utf8")) || 0;
  } catch {
    return 0; // first run
  }
}

export function watchAway(log: EventLog): void {
  // A heartbeat says when the app was last running; a long gap since then counts as away.
  const alive = join(log.dir, "alive");
  const last = lastAlive(alive);
  if (last && Date.now() - last >= AWAY_MS) leaveForAway(log, last, "not running");
  const beat = () => {
    try {
      writeAtomic(alive, String(Date.now()));
    } catch {
      /* not worth failing over */
    }
  };
  beat();
  // Once per absence: decided when idle first passes the threshold, again only after input.
  let decided = false;
  setInterval(
    () => {
      beat();
      const idleMs = powerMonitor.getSystemIdleTime() * 1000;
      if (idleMs < AWAY_MS) decided = false;
      else if (!decided) {
        decided = true;
        leaveForAway(log, Date.now() - idleMs, "idle");
      }
    },
    Math.min(BEAT_MS, AWAY_MS / 2),
  );

  let awaySince: number | null = null;
  const gone = () => (awaySince ??= Date.now());
  const back = () => {
    if (awaySince !== null && Date.now() - awaySince >= AWAY_MS) leaveForAway(log, awaySince, "asleep or locked");
    awaySince = null;
  };
  powerMonitor.on("suspend", gone);
  powerMonitor.on("lock-screen", gone);
  powerMonitor.on("resume", back);
  powerMonitor.on("unlock-screen", back);
}
