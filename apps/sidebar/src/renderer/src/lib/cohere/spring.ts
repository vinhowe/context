// The cards' springs (Context's holo/tilt.ts): a pull toward where it's going against its own swing,
// stepped finely in real time whatever the frame rate, well under critical damping, so a quick move
// overshoots and swings back once before it settles.

/** How hard it pulls (per second squared) and how much it's damped (per second). */
const STIFF = 210;
const DAMP = 13;
/** Stepped this finely; a frame taken as at most this long. */
const STEP = 1 / 240;
const LONGEST = 1 / 20;

export class Spring {
  x = 0;
  v = 0;
  to = 0;

  constructor(at = 0) {
    this.x = this.to = at;
  }

  advance(dt: number): void {
    this.v += (STIFF * (this.to - this.x) - DAMP * this.v) * dt;
    this.x += this.v * dt;
  }

  get resting(): boolean {
    return Math.abs(this.to - this.x) < 1e-4 && Math.abs(this.v) < 1e-3;
  }
}

/** Every spring on by the time since `last` (seconds); the time now, for next time. */
export function stepAll(springs: readonly Spring[], last: number): number {
  const now = performance.now() / 1000;
  let dt = last ? Math.min(now - last, LONGEST) : STEP;
  for (; dt > 0; dt -= STEP) for (const s of springs) s.advance(Math.min(STEP, dt));
  return now;
}
