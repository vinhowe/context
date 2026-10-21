// The off-ramp's two cards in foil: each a card's layout (holocard.ts), its turn (tilt.ts) and
// its foil (surface.ts), on one GPU (gpu.ts), made the first time the cover's up. Frames are drawn
// only while something moves, or a card changed (a new pair, the fonts come in and reflow it, the
// page resizes), and only for the card that did. A reading keeps its foil: gold or silver by its id.
import { fill, slot, type Slot } from "../holocard";
import { dataUrl, type Pair, type Shown } from "../shown";
import { loadFonts } from "./fonts";
import { holoGpu } from "./gpu";
import { stampOf } from "./stamp";
import { Surface, type Look } from "./surface";
import { Tilt } from "./tilt";

/** Gold, about one reading in three. */
function golden(id: string): boolean {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 9973;
  return h % 3 === 0;
}

export class Deck {
  readonly row: HTMLElement;
  private readonly slots: Slot[];
  private readonly tilts: Tilt[];
  private readonly cards: (Shown | null)[] = [null, null];
  private readonly stamps: (Uint8Array<ArrayBuffer> | null)[] = [null, null];
  private surfaces: Surface[] | null = null;
  private live = false;
  private queued = false;

  constructor(keys: HTMLElement[], choose: (side: number) => void, signal: AbortSignal) {
    this.row = document.createElement("div");
    this.row.className = "cards";
    this.slots = keys.map((k) => slot(k));
    this.tilts = this.slots.map((s) => new Tilt(s, this.wake, signal));
    this.slots.forEach((s, side) => {
      s.el.addEventListener("click", (e) => {
        if (!(e.target instanceof Element && e.target.closest("a"))) choose(side);
      });
      this.row.append(s.el);
    });
    new ResizeObserver(this.wake).observe(this.row);
  }

  /** The cover's up: the foil is made (once) and drawn. */
  start(): void {
    this.live = true;
    void loadFonts().then(this.wake);
    void holoGpu().then((g) => {
      if (!g) this.row.classList.add("nogpu");
      else if (!this.surfaces) {
        this.surfaces = this.slots.map((s) => new Surface(g, s.canvas));
        this.stamps.forEach((px, i) => px && this.surfaces?.[i]?.setStamp(px));
      }
      this.wake();
    });
  }

  stop(): void {
    this.live = false;
  }

  /** A new pair dealt. */
  show(p: Pair): void {
    [p.a, p.b].forEach((c, i) => {
      const s = this.slots[i];
      if (!s) return;
      this.cards[i] = c;
      fill(s, c);
      s.el.classList.toggle("gold", golden(c.id));
      void stampOf(c.icon).then((px) => {
        if (this.cards[i] !== c) return;
        this.stamps[i] = px;
        this.surfaces?.[i]?.setStamp(px);
        this.wake();
      });
    });
    this.wake();
  }

  /** The chosen card rises and the other fades, for a moment. */
  lift(side: number): void {
    this.slots.forEach((s, i) => s.el.classList.add(i === side ? "chosen" : "passed"));
    setTimeout(() => {
      for (const s of this.slots) s.el.classList.remove("chosen", "passed");
    }, 260);
  }

  private readonly wake = (): void => {
    if (this.queued || !this.live) return;
    this.queued = true;
    requestAnimationFrame(this.frame);
  };

  private readonly frame = (): void => {
    this.queued = false;
    let moving = false;
    for (const t of this.tilts) moving = t.step() || moving;
    const g = this.surfaces;
    if (g?.[0]) {
      const enc = g[0].encoder();
      this.slots.forEach((s, i) => g[i]?.draw(this.look(s, i), enc));
      g[0].submit(enc);
    }
    if (moving) this.wake();
  };

  private look(s: Slot, i: number): Look {
    const t = this.tilts[i];
    const card = this.cards[i];
    return {
      w: s.el.offsetWidth,
      h: s.el.offsetHeight,
      dpr: Math.min(devicePixelRatio || 1, 2),
      art: [
        s.inner.offsetLeft + s.art.offsetLeft,
        s.inner.offsetTop + s.art.offsetTop,
        s.art.offsetWidth,
        s.art.offsetHeight,
      ],
      rx: t?.rx ?? 0,
      ry: t?.ry ?? 0,
      gold: card ? golden(card.id) : false,
      iconOnly: !dataUrl(card?.image),
    };
  }
}
