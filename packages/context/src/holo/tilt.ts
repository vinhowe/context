// A card turning toward the pointer (resting flat when it's away), on a damped spring (a pull
// toward where the pointer says against its own swing, stepped in real time, well under
// critical damping, so a quick move overshoots and swings back before it settles), a little raised while
// pointed at, on a spring too; and the light on it: lit from above and in front,
// it darkens as it turns away from the lamp, as much as Lambert says, and its shadow on the table
// falls below it, shifts with the turn, and softens as it lifts (moved and faded only: blurred
// again each frame, the shadow would cost more than the foil). Without motion (the system's setting), it
// stays flat.

const reduce = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The most it turns, in radians. */
const MOST = 0.3;
/** The spring: how hard it pulls (per second squared) and how much it's damped (per second).
 *  Critical damping would be 2 * sqrt(STIFF), 29: well under it, a springy card that overshoots
 *  by about a fifth and swings back once before it settles. */
const STIFF = 210;
const DAMP = 13;
/** Stepped this finely, whatever the frame rate; a frame taken as at most this long. */
const STEP = 1 / 240;
const LONGEST = 1 / 20;

/** One axis of the spring: where it is, how fast it's going, where it's pulled. */
class Spring {
  x = 0;
  v = 0;
  to = 0;

  /** On by `dt` seconds (semi-implicit Euler: steady at any step this fine). */
  advance(dt: number): void {
    this.v += (STIFF * (this.to - this.x) - DAMP * this.v) * dt;
    this.x += this.v * dt;
  }

  get resting(): boolean {
    return Math.abs(this.to - this.x) < 1e-4 && Math.abs(this.v) < 1e-3;
  }
}
/** How thick the card is, in CSS pixels: about 0.5 mm at this size, made a few times more, as its
 *  true edge at these turns would be under a pixel. */
const THICK = 6;

export interface Tilted {
  /** The card (pointed at), which doesn't turn. */
  el: HTMLElement;
  /** What turns. */
  tilt: HTMLElement;
  shadow: HTMLElement;
  shade: HTMLElement;
  /** Its edge, behind it: as it turns, the far side's edge shows. */
  edge: HTMLElement;
}

export class Tilt {
  private readonly x = new Spring();
  private readonly y = new Spring();
  private readonly up = new Spring();
  private last = 0;

  get rx(): number {
    return this.x.x;
  }

  get ry(): number {
    return this.y.x;
  }

  constructor(
    private readonly parts: Tilted,
    wake: () => void,
    signal: AbortSignal,
  ) {
    const most = reduce() ? 0 : MOST;
    parts.el.addEventListener(
      "pointermove",
      (e) => {
        const r = parts.el.getBoundingClientRect();
        this.up.to = 1;
        this.x.to = -((e.clientY - r.top) / r.height - 0.5) * 2 * most;
        this.y.to = ((e.clientX - r.left) / r.width - 0.5) * 2 * most;
        wake();
      },
      { signal },
    );
    parts.el.addEventListener(
      "pointerleave",
      () => {
        this.up.to = this.x.to = this.y.to = 0;
        wake();
      },
      { signal },
    );
  }

  /** On to now (a frame); true while it's still moving. */
  step(): boolean {
    const now = performance.now() / 1000;
    let dt = this.last ? Math.min(now - this.last, LONGEST) : STEP;
    this.last = now;
    const springs = [this.x, this.y, this.up];
    for (; dt > 0; dt -= STEP) for (const sp of springs) sp.advance(Math.min(STEP, dt));
    this.apply();
    const moving = !springs.every((sp) => sp.resting);
    if (!moving) this.last = 0;
    return moving;
  }

  private apply(): void {
    const { tilt, shadow, shade, edge } = this.parts;
    edge.style.transform = `translate(${String(-Math.sin(this.ry) * THICK)}px, ${String(Math.sin(this.rx) * THICK)}px)`;
    tilt.style.transform = `perspective(900px) rotateX(${String(this.rx)}rad) rotateY(${String(this.ry)}rad) scale(${String(1 + 0.03 * this.up.x)})`;
    // Lambert's law: as bright as the card faces the lamp (above and in front, 0, -0.6, 0.8),
    // against facing you; turned up toward it, it can only be as bright as it was (the shade darkens).
    const facing = (0.6 * Math.sin(this.rx) + 0.8 * Math.cos(this.rx)) * Math.cos(this.ry);
    shade.style.opacity = String(Math.min(0.3, Math.max(0, 1 - facing / 0.8)));
    const dx = this.ry * -26;
    const dy = 14 + this.up.x * 10 + this.rx * 18;
    shadow.style.transform = `translate(${String(dx)}px, ${String(dy)}px) scale(${String(0.96 + this.up.x * 0.05)})`;
    shadow.style.opacity = String(0.75 - this.up.x * 0.2);
  }
}
