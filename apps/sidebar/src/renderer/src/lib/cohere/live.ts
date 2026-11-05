// The spread's cards rendered in full (surface.ts), every one while it's up: each into its own
// canvas, turning toward the pointer on its springs. A card at rest is drawn once and kept; only one
// that's moving is drawn again, frame by frame. Nothing is drawn while the spread is away.
import type { Id } from "$shared/model";
import type { Card } from "./cards";
import { LAYOUT } from "./deck";
import { cardGpu } from "./gpu";
import { Spring, stepAll } from "./spring";
import { Surface } from "./surface";
import { wordsCanvas } from "./words";

/** The most a card turns toward the pointer, in radians. */
const MOST = 0.3;
const HEIGHT = LAYOUT * (7 / 5);

interface Drawn {
  card: Card;
  surface: Surface;
  rx: Spring;
  ry: Spring;
}

export class Live {
  private readonly drawn = new Map<Id, Drawn>();
  private frame = 0;
  private last = 0;
  private running = false;

  /** Every card in `cards` ready to render into its canvas (new ones made, gone ones let go);
   *  false without a GPU (they stay flat). */
  async hold(cards: readonly Card[], canvasOf: (id: Id) => HTMLCanvasElement | undefined): Promise<boolean> {
    const g = await cardGpu();
    if (!g) return false;
    const ids = new Set(cards.map((c) => c.id));
    for (const [id, d] of this.drawn) {
      if (ids.has(id)) continue;
      d.surface.destroy();
      this.drawn.delete(id);
    }
    const dpr = Math.min(devicePixelRatio || 1, 2);
    for (const card of cards) {
      const canvas = canvasOf(card.id);
      if (this.drawn.has(card.id) || !canvas) continue;
      const surface = new Surface(g, canvas);
      surface.setWords(wordsCanvas(card.words, LAYOUT, HEIGHT, Math.min(dpr * 1.5, 3)));
      this.drawn.set(card.id, { card, surface, rx: new Spring(), ry: new Spring() });
    }
    return true;
  }

  /** The pointer on card `id` at (fx, fy) across it, each from -0.5 to 0.5; null: all at rest. */
  aim(id: Id | null, at?: { fx: number; fy: number }): void {
    for (const [k, d] of this.drawn) {
      const on = k === id && at !== undefined;
      d.rx.to = on ? -Math.max(-0.5, Math.min(0.5, at.fy)) * 2 * MOST : 0;
      d.ry.to = on ? Math.max(-0.5, Math.min(0.5, at.fx)) * 2 * MOST : 0;
    }
  }

  /** Drawing from now (the spread is up), or not (it's away). */
  run(on: boolean): void {
    this.running = on;
    cancelAnimationFrame(this.frame);
    this.last = 0;
    if (on) this.tick();
  }

  private readonly tick = (): void => {
    if (!this.running) return;
    const all = [...this.drawn.values()];
    this.last = stepAll(
      all.flatMap((d) => [d.rx, d.ry]),
      this.last,
    );
    const dpr = Math.min(devicePixelRatio || 1, 2);
    for (const d of all) {
      const look = { w: LAYOUT, h: HEIGHT, dpr, rx: d.rx.x, ry: d.ry.x };
      d.surface.draw({ ...look, quirks: d.card.quirks, face: d.card.face });
    }
    this.frame = requestAnimationFrame(this.tick);
  };
}
