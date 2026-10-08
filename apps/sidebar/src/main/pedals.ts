// The pedals (native/pedals.m), told apart here. F13 is "starting something else": a new task the
// moment it's pressed (the moment you switched), with the box to name it open; pressed again
// straight after, the box closes and the task stays unnamed. F16 is "back": pressed, the box to
// pick which task to go back to opens, the one before already chosen; pressed again straight
// after, the box closes and it simply goes back one. So once asks, twice doesn't, and nothing
// waits to see whether a second press is coming. The page records the facts (pedals.ts there).
//
// Only presses count (a key going down; how long it's held, and whether the pedal repeats, don't
// matter): the foot pedal taps its key and can't say when it's let go. Each press is logged.
import type { PedalAct } from "$shared/ipc";

/** A second press this soon after the first makes a double press. */
const DOUBLE_MS = 500;

export function pedalPresses(act: (a: PedalAct) => void): (key: number, down: boolean) => void {
  const firstAt = new Map<number, number>();
  return (key, down) => {
    if (!down) return;
    const now = performance.now();
    const twice = now - (firstAt.get(key) ?? -Infinity) < DOUBLE_MS;
    firstAt.set(key, twice ? -Infinity : now);
    if (key === 13) act(twice ? "unnamed" : "new");
    else act(twice ? "back" : "pick");
    console.log(`[pedal] F${String(key)} ${twice ? "twice" : "once"}`);
  };
}
