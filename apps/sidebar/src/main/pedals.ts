// The pedals (native/pedals.m), told apart here. F13 is "starting something else": that's
// recorded the moment it goes down (the moment you switched); held on, it also opens a box to
// name what you're starting. F16 is "back": a tap goes back one; held on, it opens a box to pick
// which task to go back to. The page records the facts (pedals.ts there).
//
// The foot pedal doesn't hold its key down: a press is a 30ms tap, and held, it pauses ~460ms and
// then repeats the tap every 40-70ms (measured on photon). So a press goes on while taps keep
// coming within REPEAT_MS of each other, and the first repeat is what says it's held. (A key
// that's held down for real is held after HOLD_MS.) F16's tap acts once its press has ended.
// Each press is logged with its shape.
import type { PedalAct } from "$shared/ipc";

/** Held down this long, a key opens its box. */
const HOLD_MS = 400;
/** A tap that starts this soon after the last one let go is the same press, repeated (past the
 *  pedal's pause before it repeats). */
const REPEAT_MS = 550;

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

  const hold = (p: Press): void => {
    if (p.held) return;
    p.held = true;
    act(p.key === 13 ? "name" : "pick");
  };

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
        if (p.down) hold(p);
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
        hold(p);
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
