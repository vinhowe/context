// Keys tapped on their own (told apart in $shared/taps): right ⌘ twice summons the sidebar; right
// ⌥ once opens the task picker, as F16 does, for when the pedals aren't at hand. Heard two ways:
// from every app through native/taps.m, and from every window of ours (the sidebar, writing,
// the pedal box) as its keys come in, since native/taps.m doesn't always hear them while one of
// ours has the keyboard (seen on photon, 2026-10-16). One tap heard both ways is taken once.
import { app, BrowserWindow, type Input } from "electron";
import { doubleTaps, singleTaps, tapsOf, type Tap } from "$shared/taps";
import type { NativeWM } from "./wm.js";

/** Two reports this close (ms) are one tap. */
const ONE_TAP_MS = 500;

/** `run`, once for reports of one tap however many hear it. */
function onceATap<A extends unknown[]>(run: (...a: A) => void): (...a: A) => void {
  let last = -Infinity;
  return (...a) => {
    const now = performance.now();
    if (now - last < ONE_TAP_MS) return;
    last = now;
    run(...a);
  };
}

/** A key coming into one of our windows, as right ⌘'s and right ⌥'s taps ("other": anything
 *  else; a key let go that isn't one of them says nothing). */
function tapsIn(input: Input): { cmd: Tap; opt: Tap } | undefined {
  const mine = input.code === "MetaRight" || input.code === "AltRight";
  if (input.type === "keyUp") {
    if (!mine) return undefined;
    return { cmd: input.code === "MetaRight" ? "up" : "other", opt: input.code === "AltRight" ? "up" : "other" };
  }
  if (input.type !== "keyDown") return undefined;
  const down = (code: string): Tap => (input.code === code && !input.isAutoRepeat ? "down" : "other");
  return { cmd: down("MetaRight"), opt: down("AltRight") };
}

/** Every window of ours, open now or made later: its keys, as taps. */
function watchOwnWindows(summon: () => void, pick: () => void): void {
  const cmd = doubleTaps(summon);
  const opt = singleTaps(pick);
  const watch = (win: BrowserWindow): void => {
    win.webContents.on("before-input-event", (_ev, input) => {
      const taps = tapsIn(input);
      if (!taps) return;
      const at = performance.now();
      cmd(taps.cmd, at);
      opt(taps.opt, at);
    });
  };
  for (const win of BrowserWindow.getAllWindows()) watch(win);
  app.on("browser-window-created", (_e, win) => {
    watch(win);
  });
}

/** Start listening; whether keys going to other apps can be heard. `summon` is told how long the
 *  second tap took to arrive (ms; 0 from our own windows). */
export function watchKeyTaps(
  native: NativeWM | null,
  o: { summon: (heardMs: number) => void; pick: () => void },
): boolean {
  const summon = onceATap(o.summon);
  const pick = onceATap(o.pick);
  watchOwnWindows(() => {
    summon(0);
  }, pick);
  if (!native) return false;
  let heard = 0;
  const cmd = doubleTaps(() => {
    summon(heard);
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
