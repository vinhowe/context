// Right ⌥, tapped on its own: the summon shortcut. The native side (native/taps.m) reports right ⌥
// going down and up on its own, and "something else" for any other key, modifier or click (shift
// with right ⌥ is Wispr Flow's; ⌥ with a key types a character); this decides what counts as a
// tap, so it can be tested without a keyboard.

export type Tap = "down" | "up" | "other";

/** As native/taps.m numbers them. */
export const TAP_KINDS: readonly Tap[] = ["down", "up", "other"];

/** Held longer than this, it's a hold, not a tap. */
const TAP_MS = 300;

/** Feed it right ⌥'s comings and goings (with when, in ms); `fire` runs on each tap. */
export function taps(fire: () => void): (tap: Tap, at: number) => void {
  let down: number | null = null;
  return (tap, at) => {
    const tapped = tap === "up" && down !== null && at - down <= TAP_MS;
    down = tap === "down" ? at : null;
    if (tapped) fire();
  };
}
