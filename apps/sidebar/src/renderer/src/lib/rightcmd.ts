// Right ⌘ tapped twice, in the sidebar's own windows: the entry box, as from anywhere else (main
// hears it everywhere through native/taps.m; here the page hears it too, so it's never missed
// while the sidebar has the keyboard). Heard before anything else on the page; any other key in
// between, or ⌘ held as part of a shortcut, isn't a tap (shared/taps.ts decides).
import { doubleTaps, type Tap } from "$shared/taps";
import { used } from "./usage";

export function watchRightCommand(summon: () => void): void {
  const feed = doubleTaps(() => {
    used("summon", "right ⌘⌘");
    summon();
  });
  const on = (e: KeyboardEvent, tap: Tap): void => {
    feed(e.code === "MetaRight" ? tap : "other", e.timeStamp);
  };
  window.addEventListener(
    "keydown",
    (e) => {
      on(e, e.code === "MetaRight" && !e.repeat ? "down" : "other");
    },
    true,
  );
  window.addEventListener(
    "keyup",
    (e) => {
      if (e.code === "MetaRight") on(e, "up");
    },
    true,
  );
}
