// Keys tapped on their own (told apart in $shared/taps): right ⌘ twice summons the sidebar. Heard
// two ways: from every app through native/taps.m, and from every WebContents of ours (Context,
// embedded browser tabs, the sidebar, writing) as its keys come in, since native/taps.m doesn't
// always hear them while one of ours has the keyboard (seen on photon, 2026-10-16). One tap heard
// both ways is taken once.
import { app, webContents, type Input, type WebContents } from "electron";
import { doubleTaps, tapOf, type Tap } from "$shared/taps";
import { timed } from "./busy.js";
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

/** A key coming into one of our windows, as right ⌘'s taps ("other": anything else; a key let go
 *  that isn't right ⌘ or right ⌥ says nothing). */
function tapIn(input: Input): Tap | undefined {
  if (input.type === "keyUp") {
    if (input.code !== "MetaRight" && input.code !== "AltRight") return undefined;
    return input.code === "MetaRight" ? "up" : "other";
  }
  if (input.type !== "keyDown") return undefined;
  return input.code === "MetaRight" && !input.isAutoRepeat ? "down" : "other";
}

/** Every WebContents of ours (BaseWindow views and BrowserWindows), open now or made later. */
function watchOwnWindows(summon: () => void): void {
  const cmd = doubleTaps(summon);
  const watch = (wc: WebContents): void => {
    wc.on("before-input-event", (_ev, input) => {
      const tap = tapIn(input);
      if (tap) cmd(tap, performance.now());
    });
  };
  for (const wc of webContents.getAllWebContents()) watch(wc);
  app.on("web-contents-created", (_e, wc) => {
    watch(wc);
  });
}

/** Start listening; whether keys going to other apps can be heard. `summon` is told how long the
 *  second tap took to arrive (ms; 0 from our own windows). */
export function watchKeyTaps(native: NativeWM | null, o: { summon: (heardMs: number) => void }): boolean {
  const summon = onceATap((heardMs: number) => {
    timed("summon", () => {
      o.summon(heardMs);
    });
  });
  watchOwnWindows(() => {
    summon(0);
  });
  if (!native) return false;
  let heard = 0;
  const cmd = doubleTaps(() => {
    summon(heard);
  });
  return native.watchTaps((kind, at, now) => {
    const tap = tapOf(kind);
    heard = now - at;
    if (tap) cmd(tap, at);
  });
}
