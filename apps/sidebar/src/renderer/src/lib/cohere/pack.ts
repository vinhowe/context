// The band's turns (CohereBand.svelte): whole notes, as many as fit its fixed height at once, in
// order. A note too long to fit at the band's size is set smaller (the largest size it fits at),
// on a turn of its own.

/** The sizes a note may be set at (px), largest first: the band's own, then smaller. */
export const SIZES = [14, 13, 12, 11, 10];

/** One turn: which notes, each at which size. */
export type Turn = { note: number; size: number }[];

/** `heights[i][s]`: note i's height set at SIZES[s]; `room`: the band's height; `gap` between notes. */
export function turnsOf(heights: readonly (readonly number[])[], room: number, gap: number): Turn[] {
  const turns: Turn[] = [];
  let turn: Turn = [];
  let used = 0;
  heights.forEach((at, note) => {
    const h = at[0] ?? 0;
    if (h > room) {
      // Too long for the band's size: the largest it fits at (else the smallest), alone.
      const s = at.findIndex((x) => x <= room);
      if (turn.length) turns.push(turn);
      turns.push([{ note, size: SIZES[s < 0 ? SIZES.length - 1 : s] ?? 10 }]);
      turn = [];
      used = 0;
      return;
    }
    if (turn.length && used + gap + h > room) {
      turns.push(turn);
      turn = [];
      used = 0;
    }
    used += (turn.length ? gap : 0) + h;
    turn.push({ note, size: SIZES[0] ?? 14 });
  });
  if (turn.length) turns.push(turn);
  return turns;
}
