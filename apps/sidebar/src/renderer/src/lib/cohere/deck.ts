// Where the cards lie on the table (CohereSpread.svelte): those cohered today standing in a row in
// the lamp's light, the rest of the day's deck fanned along the bottom like a hand held, a little
// out of the light. Each pose says where the card's middle is, how far it's turned about it, and how
// large it is: every card is laid out (and rendered) LAYOUT wide, and each pose scales it.

export interface Pose {
  /** Its middle, px in the window. */
  x: number;
  y: number;
  /** Turned about its middle (degrees). */
  turn: number;
  scale: number;
}

/** Every card is laid out this wide (and rendered so); each pose scales it. */
export const LAYOUT = 340;
/** Cards are 5:7. */
export const ASPECT = 7 / 5;

interface Room {
  w: number;
  h: number;
}

/** The cohered cards' row: at most this wide, this far apart, centred across the upper part. */
const STANDING = { most: 270, gap: 32, at: 0.37 };

/** Today's cohered cards, `n` of them, standing in a row in the light. */
export function standing(n: number, { w, h }: Room): Pose[] {
  const cw = Math.min(STANDING.most, (w * 0.86 - (n - 1) * STANDING.gap) / Math.max(1, n), (h * 0.46) / ASPECT);
  const left = (w - (n * cw + (n - 1) * STANDING.gap)) / 2 + cw / 2;
  return Array.from({ length: n }, (_, i) => ({
    x: left + i * (cw + STANDING.gap),
    y: h * STANDING.at,
    turn: 0,
    scale: cw / LAYOUT,
  }));
}

/** The hand: cards this wide, fanned about a point this far below the screen, at most this many
 *  degrees apart, and how far one comes up out of it when it's pointed at or selected. */
const HAND = { most: 190, radius: 1500, step: 5.5, raise: 0.3 };

/** The rest of the day's deck, `n` cards, fanned along the bottom; `up`, the one raised (or -1). */
export function hand(n: number, up: number, { w, h }: Room): Pose[] {
  const cw = Math.min(HAND.most, w * 0.13);
  const ch = cw * ASPECT;
  const spread = Math.min((n - 1) * HAND.step, (((w * 0.7) / HAND.radius) * 180) / Math.PI);
  const step = n > 1 ? spread / (n - 1) : 0;
  return Array.from({ length: n }, (_, i) => {
    const turn = (i - (n - 1) / 2) * step;
    const a = (turn * Math.PI) / 180;
    const lift = i === up ? ch * HAND.raise : 0;
    const r = HAND.radius + lift;
    return {
      x: w / 2 + r * Math.sin(a),
      y: h - ch * 0.4 + HAND.radius - r * Math.cos(a),
      turn,
      scale: cw / LAYOUT,
    };
  });
}

/** The pose as CSS: the card's box at the window's top left, moved, turned and scaled about its
 *  middle (transform-origin 50% 50%). */
export function transformOf(p: Pose): string {
  const at = `translate(${String(p.x - LAYOUT / 2)}px, ${String(p.y - (LAYOUT * ASPECT) / 2)}px)`;
  return `${at} rotate(${String(p.turn)}deg) scale(${String(p.scale)})`;
}
