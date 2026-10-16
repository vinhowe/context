// Right ⌘ tapped twice, in the sidebar's own windows: the entry box, as from anywhere else; right ⌥
// tapped once: the task picker (main hears both everywhere through native/taps.m; here the page
// hears them too, so they're never missed while the sidebar has the keyboard: native/taps.m
// sometimes doesn't hear right ⌥ then, seen on photon 2026-10-16). Heard before anything else on
// the page; any other key in between, or one held as part of a shortcut, isn't a tap
// (shared/taps.ts decides). Main takes the picker's two reports of one tap as one.
import { doubleTaps, singleTaps, type Tap } from "$shared/taps";
import { used } from "./usage";

export function watchRightCommand(summon: () => void): void {
  const cmd = doubleTaps(() => {
    used("summon", "right ⌘⌘");
    summon();
  });
  const opt = singleTaps(() => {
    window.sidebar.pickTask();
  });
  /** Each key's going down or up, as right ⌘'s and right ⌥'s taps (anything else: "other"). */
  const on = (e: KeyboardEvent, tap: Tap): void => {
    cmd(e.code === "MetaRight" ? tap : "other", e.timeStamp);
    opt(e.code === "AltRight" ? tap : "other", e.timeStamp);
  };
  window.addEventListener(
    "keydown",
    (e) => {
      on(e, !e.repeat && (e.code === "MetaRight" || e.code === "AltRight") ? "down" : "other");
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.code === "MetaRight" || e.code === "AltRight") on(e, "up");
    },
    true,
  );
}
