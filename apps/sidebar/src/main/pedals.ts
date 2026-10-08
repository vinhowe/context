// The pedals (native/pedals.m), told apart here. F13 is "starting something else": that's
// recorded the moment it's pressed (the moment you switched); pressed again straight after, it
// opens a box to name what you've just started. F16 is "back": once goes back one; twice opens a
// box to pick which task to go back to instead, so once has to wait to be sure there's no second.
// The page records the facts (pedals.ts there).
//
// Only presses count (a press is a key going down; how long it's held, and whether the pedal
// repeats, don't matter): the foot pedal taps its key and can't say when it's let go. Each press
// is logged.
import type { PedalAct } from "$shared/ipc";

/** A second press this soon after the first makes a double press. */
const DOUBLE_MS = 500;

export function pedalPresses(act: (a: PedalAct) => void): (key: number, down: boolean) => void {
  const first = new Map<number, NodeJS.Timeout>();
  const said = (key: number, what: string): void => {
    console.log(`[pedal] F${String(key)} ${what}`);
  };
  return (key, down) => {
    if (!down) return;
    const waiting = first.get(key);
    if (waiting) {
      clearTimeout(waiting);
      first.delete(key);
      act(key === 13 ? "name" : "pick");
      said(key, "twice");
      return;
    }
    if (key === 13) act("new");
    first.set(
      key,
      setTimeout(() => {
        first.delete(key);
        if (key === 16) act("back");
        said(key, "once");
      }, DOUBLE_MS),
    );
  };
}
