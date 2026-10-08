// The pedals (native/pedals.m), told apart here. F13 is "starting something else": that's
// recorded the moment it goes down (the moment you switched); held on, it also opens a box to
// name what you're starting. F16 is "back": a tap goes back one; held on, it opens a box to pick
// which task to go back to instead. The page records the facts (pedals.ts there).
import type { PedalAct } from "$shared/ipc";

/** Held this long, a pedal opens its box. */
const HOLD_MS = 400;

export function pedalPresses(act: (a: PedalAct) => void): (key: number, down: boolean) => void {
  const held = new Map<number, NodeJS.Timeout>();
  return (key, down) => {
    const timer = held.get(key);
    if (down) {
      if (timer) return;
      if (key === 13) act("new");
      held.set(
        key,
        setTimeout(() => {
          held.delete(key);
          act(key === 13 ? "name" : "pick");
        }, HOLD_MS),
      );
      return;
    }
    if (!timer) return; // let go after the hold: its box is open
    clearTimeout(timer);
    held.delete(key);
    if (key === 16) act("back");
  };
}
