// Right ⌘, tapped twice on its own: the summon shortcut (Siri's, by default: give Siri another in
// System Settings). Right ⌥, tapped once on its own: the task picker, F16's box, for when the
// pedals aren't at hand. The native side (native/taps.m) reports each going down and up on its
// own, and "something else" for any other key, modifier or click (⌘ with a key is a shortcut);
// this decides what counts as a tap, so it can be tested without a keyboard.

export type Tap = "down" | "up" | "other";

/** What native/taps.m reports (by number), as right ⌘'s taps and as right ⌥'s: each one's going
 *  down and up, the other's counting as something else. */
const KINDS: readonly { cmd: Tap; opt: Tap }[] = [
  { cmd: "down", opt: "other" },
  { cmd: "up", opt: "other" },
  { cmd: "other", opt: "other" },
  { cmd: "other", opt: "down" },
  { cmd: "other", opt: "up" },
];
export const tapsOf = (kind: number): { cmd: Tap; opt: Tap } | undefined => KINDS[kind];

/** Held longer than this, it's a hold, not a tap. */
const TAP_MS = 300;
/** The second tap starts within this of the first ending. */
const GAP_MS = 400;

/** Feed it right ⌘'s comings and goings (with when, in ms); `fire` runs on each double tap. */
export function doubleTaps(fire: () => void): (tap: Tap, at: number) => void {
  let down: number | null = null;
  let firstEnded: number | null = null;
  return (tap, at) => {
    if (tap === "down") {
      if (firstEnded !== null && at - firstEnded > GAP_MS) firstEnded = null;
      down = at;
      return;
    }
    const tapped = tap === "up" && down !== null && at - down <= TAP_MS;
    down = null;
    if (!tapped) firstEnded = null;
    else if (firstEnded === null) firstEnded = at;
    else {
      firstEnded = null;
      fire();
    }
  };
}

/** Feed it right ⌥'s comings and goings (with when, in ms); `fire` runs as a tap ends (let go
 *  soon, nothing else between). */
export function singleTaps(fire: () => void): (tap: Tap, at: number) => void {
  let down: number | null = null;
  return (tap, at) => {
    const tapped = tap === "up" && down !== null && at - down <= TAP_MS;
    down = tap === "down" ? at : null;
    if (tapped) fire();
  };
}
