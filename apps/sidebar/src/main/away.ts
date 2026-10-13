// Away: stop being "in" a thread, and stop the task you're on, after a long absence. 30+ minutes
// with no input, asleep or locked that long, or the app not running that long, and you're no
// longer in the thread you left (an unfocus) nor on a task (back to none, W13), each stamped with
// when you actually went away, so the time counted is time you were there. Nothing restarts it:
// the next pedal, focus or start does. Only what this machine began is ended.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { powerMonitor } from "electron";
import { writeAtomic } from "./files.js";
import { awayDrafts } from "./leaving.js";
import type { EventLog } from "./store.js";
import { usedMain } from "./usage.js";

/** 30 minutes; SIDEBAR_AWAY_MS shortens it for testing (with SIDEBAR_DATA, never on real data). */
const AWAY_MS = Number(process.env.SIDEBAR_AWAY_MS) || 30 * 60 * 1000;
const BEAT_MS = 60_000;

/** Why, in one word, for the usage count. */
const WHY_WORD = { idle: "idle", "asleep or locked": "asleep", "not running": "stopped" } as const;

/** End the visit you're in and the task you're on, as of when you went away; says what it decided
 *  (in the app's log: ids and times only), so an absence that ended nothing can be told apart. */
function leaveForAway(log: EventLog, since: number, why: keyof typeof WHY_WORD): void {
  const at = new Date(since).toISOString();
  const drafts = awayDrafts(log.model, log.timeline.events, log.device, at);
  console.log(
    `[away] ${why} since ${at}: ${drafts.map((d) => d.type).join(", ") || "nothing of this machine's to end"}`,
  );
  if (!drafts.length) return;
  log.append(drafts);
  usedMain("auto.away", WHY_WORD[why]);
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
