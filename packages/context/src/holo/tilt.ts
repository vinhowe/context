// A card turning toward the pointer (resting flat when it's away), springing there rather than
// jumping, a little raised while pointed at; and the light on it: lit from above and in front,
// it darkens as it turns away from the lamp, as much as Lambert says, and its shadow on the table
// falls below it, shifts with the turn, and softens as it lifts (moved and faded only: blurred again each
// frame, the shadow would cost more than the foil). Without motion (the system's setting), it
// stays flat.

const reduce = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The most it turns, in radians. */
const MOST = 0.3;
const SPRING = 0.14;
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
  rx = 0;
  ry = 0;
  private toX = 0;
  private toY = 0;
  private lift = 0;
  private over = false;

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
        this.over = true;
        this.toX = -((e.clientY - r.top) / r.height - 0.5) * 2 * most;
        this.toY = ((e.clientX - r.left) / r.width - 0.5) * 2 * most;
        wake();
      },
      { signal },
    );
    parts.el.addEventListener(
      "pointerleave",
      () => {
        this.over = false;
        this.toX = this.toY = 0;
        wake();
      },
      { signal },
    );
  }

  /** One step toward where it's going; true while it's still on its way. */
  step(): boolean {
    const up = this.over ? 1 : 0;
    this.rx += (this.toX - this.rx) * SPRING;
    this.ry += (this.toY - this.ry) * SPRING;
    this.lift += (up - this.lift) * SPRING;
    this.apply();
    return Math.abs(this.toX - this.rx) + Math.abs(this.toY - this.ry) + Math.abs(up - this.lift) > 1e-4;
  }

  private apply(): void {
    const { tilt, shadow, shade, edge } = this.parts;
    edge.style.transform = `translate(${String(-Math.sin(this.ry) * THICK)}px, ${String(Math.sin(this.rx) * THICK)}px)`;
    tilt.style.transform = `perspective(900px) rotateX(${String(this.rx)}rad) rotateY(${String(this.ry)}rad) scale(${String(1 + 0.03 * this.lift)})`;
    // Lambert's law: as bright as the card faces the lamp (above and in front, 0, -0.6, 0.8),
    // against facing you; turned up toward it, it can only be as bright as it was (the shade darkens).
    const facing = (0.6 * Math.sin(this.rx) + 0.8 * Math.cos(this.rx)) * Math.cos(this.ry);
    shade.style.opacity = String(Math.min(0.3, Math.max(0, 1 - facing / 0.8)));
    const dx = this.ry * -26;
    const dy = 14 + this.lift * 10 + this.rx * 18;
    shadow.style.transform = `translate(${String(dx)}px, ${String(dy)}px) scale(${String(0.96 + this.lift * 0.05)})`;
    shadow.style.opacity = String(0.75 - this.lift * 0.2);
  }
}
