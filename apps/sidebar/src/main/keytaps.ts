// Keys tapped on their own, heard from every app (native/taps.m, told apart in $shared/taps):
// right ⌘ twice summons the entry box; right ⌥ once opens the task picker, as F16 does, for when
// the pedals aren't at hand. The page hears right ⌥ too while it has the keyboard (rightcmd.ts:
// native/taps.m doesn't always then), so one tap can come twice: taken once (a second press
// would close the box it just opened).
import { ipcMain } from "electron";
import { doubleTaps, singleTaps, tapsOf } from "$shared/taps";
import type { NativeWM } from "./wm.js";

/** Two reports this close (ms) are one tap of right ⌥. */
const ONE_TAP_MS = 500;

/** `pick`, run once for reports of one tap however many hear it. */
function onceATap(pick: () => void): () => void {
  let last = -Infinity;
  return () => {
    const now = performance.now();
    if (now - last < ONE_TAP_MS) return;
    last = now;
    pick();
  };
}

/** Start listening; whether keys going to other apps can be heard. `summon` is told how long the
 *  second tap took to arrive (ms). */
export function watchKeyTaps(
  native: NativeWM | null,
  o: { summon: (heardMs: number) => void; pick: () => void },
): boolean {
  const pick = onceATap(o.pick);
  ipcMain.on("keys:pick", pick);
  if (!native) return false;
  let heard = 0;
  const cmd = doubleTaps(() => {
    o.summon(heard);
  });
  const opt = singleTaps(pick);
  return native.watchTaps((kind, at, now) => {
    const taps = tapsOf(kind);
    heard = now - at;
    if (!taps) return;
    cmd(taps.cmd, at);
    opt(taps.opt, at);
  });
}
