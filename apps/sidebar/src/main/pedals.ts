// The pedals (native/pedals.m), told apart here. Pressed with its box closed, a pedal opens it:
// F13 makes a new task the moment it's pressed (the moment you switched), with the box to name
// it; F16 opens the box to pick which task to go back to, the one before already chosen. Pressed
// with its own box open, it closes it: F13's task stays unnamed, F16 goes straight back one. With
// the other pedal's box open, that closes and the press does what it does. No timing: whether the
// box is open is all that counts. The page records the facts (pedals.ts there).
//
// Only presses count (a key going down; how long it's held, and whether the pedal repeats, don't
// matter): the foot pedal taps its key and can't say when it's let go. Each press is logged.
import type { PedalAct } from "$shared/ipc";

export type BoxKind = "name" | "pick";

/** What a press does, given which box is open (or on its way). */
export function pedalAct(key: number, open: BoxKind | null): { close: boolean; act: PedalAct } {
  const own = key === 13 ? "name" : "pick";
  if (open === own) return { close: true, act: key === 13 ? "unnamed" : "untask" };
  return { close: open !== null, act: key === 13 ? "new" : "pick" };
}

/** Presses (a key going down; letting go doesn't count) of F13 and F16, as what they do. */
export function pedalPresses(
  open: () => BoxKind | null,
  act: (a: { close: boolean; act: PedalAct }) => void,
): (key: number, down: boolean) => void {
  return (key, down) => {
    if (!down || (key !== 13 && key !== 16)) return;
    const what = pedalAct(key, open());
    console.log(`[pedal] F${String(key)}: ${what.act}${what.close ? " (closing its box)" : ""}`);
    act(what);
  };
}
