// An area's color, for its dot: one of a few hues kept apart from the stance scale (red through
// green), picked by the area's id, so it never changes when anything else does. Written out in
// full, so the stylesheet has every class.
import type { Id } from "$shared/model";

const TONES = [
  "bg-blue-500",
  "bg-violet-500",
  "bg-teal-500",
  "bg-pink-500",
  "bg-indigo-500",
  "bg-cyan-500",
  "bg-slate-400",
] as const;

/** FNV-1a: a small, steady hash of the id. */
function hash(id: Id): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

export const dotTone = (area: Id): string => TONES[hash(area) % TONES.length] ?? TONES[0];
