// A restart (the deploy script leaves a mark just before it restarts the app): the quitting
// process doesn't give windows their space back, since the next one takes it again at once and
// each resize of another app's window is slow (a stall). A real quit still gives it back. The
// next process clears the mark, so a later quit isn't taken for a restart.
import { rmSync, statSync } from "node:fs";

const MARK = "/tmp/note-sidebar-restarting";
/** A mark older than this is left over, not a restart. */
const FRESH_MS = 60_000;

export function restarting(): boolean {
  try {
    return Date.now() - statSync(MARK).mtimeMs < FRESH_MS;
  } catch {
    return false;
  }
}

/** Started again: the restart is over. */
export function restarted(): void {
  rmSync(MARK, { force: true });
}
