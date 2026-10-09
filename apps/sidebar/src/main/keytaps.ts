// Keys tapped on their own, heard from every app (native/taps.m, told apart in $shared/taps):
// right ⌘ twice summons the entry box; right ⌥ once opens the task picker, as F16 does, for when
// the pedals aren't at hand.
import { doubleTaps, singleTaps, tapsOf } from "$shared/taps";
import type { NativeWM } from "./wm.js";

/** Start listening; whether keys going to other apps can be heard. `summon` is told how long the
 *  second tap took to arrive (ms). */
export function watchKeyTaps(
  native: NativeWM | null,
  o: { summon: (heardMs: number) => void; pick: () => void },
): boolean {
  if (!native) return false;
  let heard = 0;
  const cmd = doubleTaps(() => {
    o.summon(heard);
  });
  const opt = singleTaps(o.pick);
  return native.watchTaps((kind, at, now) => {
    const taps = tapsOf(kind);
    heard = now - at;
    if (!taps) return;
    cmd(taps.cmd, at);
    opt(taps.opt, at);
  });
}
