// The pedals (native/pedals.m), told apart here. F13 is "starting something else": that's
// recorded the moment it goes down (the moment you switched); held on, it also opens a box to
// name what you're starting. F16 is "back": a tap goes back one; held on, it opens a box to pick
// which task to go back to. The page records the facts (pedals.ts there).
//
// A pedal may hold its key down, or repeat it (down and up, over and over) for as long as it's
// held: presses that follow each other closely are one press either way. Each is logged with its
// shape, so a pedal that does something else shows.
import type { PedalAct } from "$shared/ipc";

/** Held this long, a pedal opens its box. */
const HOLD_MS = 400;
/** A press that starts this soon after the last one let go is the same press, repeated. */
const REPEAT_MS = 180;

interface Press {
  key: number;
  start: number;
  /** The key is down now. */
  down: boolean;
  repeats: number;
  held: boolean;
  holdTimer: NodeJS.Timeout;
  endTimer?: NodeJS.Timeout;
}

export function pedalPresses(act: (a: PedalAct) => void): (key: number, down: boolean) => void {
  const presses = new Map<number, Press>();

  const end = (p: Press): void => {
    clearTimeout(p.holdTimer);
    presses.delete(p.key);
    if (p.key === 16 && !p.held) act("back");
    const shape = p.repeats ? ` (${String(p.repeats)} repeats)` : "";
    console.log(
      `[pedal] F${String(p.key)} ${p.held ? "held" : "tapped"} ${String(Math.round(performance.now() - p.start))}ms${shape}`,
    );
  };

  const begin = (key: number): void => {
    if (key === 13) act("new");
    const p: Press = {
      key,
      start: performance.now(),
      down: true,
      repeats: 0,
      held: false,
      holdTimer: setTimeout(() => {
        p.held = true;
        act(key === 13 ? "name" : "pick");
      }, HOLD_MS),
    };
    presses.set(key, p);
  };

  return (key, down) => {
    const p = presses.get(key);
    if (down) {
      if (!p) begin(key);
      else if (!p.down) {
        clearTimeout(p.endTimer);
        p.down = true;
        p.repeats++;
      }
      return;
    }
    if (!p?.down) return;
    p.down = false;
    p.endTimer = setTimeout(() => {
      end(p);
    }, REPEAT_MS);
  };
}
