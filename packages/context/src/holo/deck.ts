// Off-ramp holographic trading-card deck: card DOM layout & CSS, bundled fonts, coated-board
// textures, spring-damped pointer tilt, choice motion animations, and WebGPU foil orchestration.
import barlow500 from "@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-500-normal.woff2?base64";
import barlow600 from "@fontsource/barlow-semi-condensed/files/barlow-semi-condensed-latin-600-normal.woff2?base64";
import crimson400 from "@fontsource/crimson-pro/files/crimson-pro-latin-400-normal.woff2?base64";
import fraunces800 from "@fontsource/fraunces/files/fraunces-latin-800-normal.woff2?base64";
import { dataUrl, linked, type Pair, type Shown } from "../shown";
import { nameAndRest } from "../words";
import { quirksOf, type Quirks } from "./quirks";
import { holoGpu, MARGIN, MAT, stampOf, Surface, type Look } from "./surface";

const DISPLAY = "Context Fraunces";
const TEXT = "Context Crimson";
const LABEL = "Context Barlow";
const FACES: [string, string, string][] = [
  [DISPLAY, "800", fraunces800],
  [TEXT, "400", crimson400],
  [LABEL, "500", barlow500],
  [LABEL, "600", barlow600],
];

const displayFont = `"${DISPLAY}", Georgia, "Times New Roman", serif`;
const textFont = `"${TEXT}", Georgia, "Times New Roman", serif`;
const labelFont = `"${LABEL}", "Arial Narrow", -apple-system, system-ui, sans-serif`;

export const TABLE_CSS = `.ramp{--bg:#0d0e15;--pool:#1d2030;--fg:#f2f2f7;--muted:#9a9cb3;--line:#3a3d57;
background:radial-gradient(ellipse 70% 55% at 50% 22%,var(--pool),var(--bg) 70%),var(--bg);color:var(--fg);
font:500 15px/1.4 ${labelFont};color-scheme:dark}
.ask{font:500 15px/1.2 ${labelFont};letter-spacing:.02em;color:var(--muted)}
button.plain{font:600 14px/1 ${labelFont};letter-spacing:.02em;padding:8px 14px;border-radius:8px;cursor:pointer;
border:1px solid var(--line);background:transparent;color:var(--fg);display:inline-flex;align-items:center;gap:6px}
button.quiet{font:500 13px/1 ${labelFont};padding:4px 6px;border:0;background:transparent;color:var(--muted);cursor:pointer}
button.quiet:hover:not(:disabled){color:var(--fg);text-decoration:underline}
button:disabled{opacity:.5;cursor:default}
kbd{font:inherit}
.top{font-family:${labelFont}}`;

export const CARD_CSS = `.cards{display:flex;flex-wrap:wrap;justify-content:center;gap:44px}
.card{position:relative;flex:0 0 auto;width:300px;height:420px;cursor:pointer;transition:transform .25s ease,opacity .25s ease;
--body:#14162a;--plate:#272b48;--plate-fg:#f6f3ea;--plate-muted:#c3c6de;--parchment:#ebe5d4;--ink:#1f1c16}
.card.gold{--body:#1b140a;--plate:#3d2e17;--plate-muted:#e2cfa6;--parchment:#f1e5c6}
.tilt{position:relative;width:100%;height:100%;will-change:transform}
.face{position:absolute;inset:0;border-radius:16px;overflow:hidden;background:#000;box-shadow:0 0 0 1px rgb(255 255 255/.14)}
.edge{position:absolute;inset:0;border-radius:16px;background:linear-gradient(180deg,#ebe7dc,#aaa598);
box-shadow:inset 0 0 0 1px rgb(0 0 0/.55)}
.shadow{position:absolute;inset:8px 10px 0;border-radius:18px;background:rgb(0 0 0/.85);filter:blur(20px);
will-change:transform,opacity;pointer-events:none}
.shade{position:absolute;inset:0;z-index:1;background:#000;opacity:0;pointer-events:none}
.tilt canvas{position:absolute;left:-${String(MARGIN)}px;top:-${String(MARGIN)}px;width:calc(100% + ${String(2 * MARGIN)}px);
height:calc(100% + ${String(2 * MARGIN)}px);mix-blend-mode:screen;pointer-events:none;z-index:2}
.inner{position:absolute;inset:10px;z-index:1;border-radius:9px;background:var(--body);display:flex;flex-direction:column;
gap:6px;padding:7px;box-sizing:border-box;text-align:left}
.plate{background-color:var(--plate);background-image:var(--print,none);background-size:128px;background-blend-mode:soft-light;
color:var(--plate-fg);border-radius:5px;
box-shadow:inset 0 1px 0 rgb(255 255 255/.18),inset 0 -1px 0 rgb(0 0 0/.55),0 1px 2px rgb(0 0 0/.5)}
.name{margin:0;padding:6px 10px 7px;font:800 17px/1.08 ${displayFont};letter-spacing:-.005em;text-wrap:balance}
.name span{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.name a,.text a{color:inherit;text-decoration:none}.name a:hover,.text a:hover{text-decoration:underline;text-underline-offset:2px}
.art{height:37%;flex-shrink:0;border-radius:3px;overflow:hidden;background:#000;
box-shadow:0 0 0 1px rgb(0 0 0/.8),0 0 0 2px rgb(255 255 255/.16)}
.picture{display:block;width:100%;height:100%;object-fit:cover}.art.icon .picture{display:none}
.art.mat .picture{box-sizing:border-box;margin:${String(MAT)}px;width:calc(100% - ${String(2 * MAT)}px);height:calc(100% - ${String(2 * MAT)}px);
border-radius:2px;box-shadow:0 0 0 1px rgb(0 0 0/.85),0 0 0 2px rgb(255 255 255/.12)}
.type{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 9px;
font:600 11px/1 ${labelFont};letter-spacing:.09em;text-transform:uppercase;color:var(--plate-muted)}
.type span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mark{width:13px;height:13px;border-radius:3px;flex-shrink:0}
.text{flex:1;min-height:0;overflow:hidden;padding:9px 12px;border-radius:3px;background-color:var(--parchment);
background-image:var(--paper,none);background-size:256px;background-blend-mode:multiply;color:var(--ink);
box-shadow:inset 0 0 0 1px rgb(0 0 0/.28),inset 0 2px 6px rgb(0 0 0/.12);font:400 15px/1.32 ${textFont};white-space:pre-line}
.foot{display:flex;align-items:center;justify-content:space-between;padding:0 3px;font:600 9.5px/1 ${labelFont};
letter-spacing:.1em;text-transform:uppercase;color:var(--plate-muted)}
.foot kbd{display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:999px;background:#f2f2f7;color:#15161f;
font:700 11px/1 ${labelFont};letter-spacing:0;text-transform:none}
.nogpu .tilt canvas{display:none}
.nogpu .face{background:conic-gradient(from 210deg,#ffd1e8,#c9f0ff,#e5ffd1,#fff2b8,#e1d1ff,#ffd1e8)}
.nogpu .gold .face{background:conic-gradient(from 210deg,#f7e2a1,#e8c25c,#fff1c4,#d9a93b,#f7e2a1)}
@media (prefers-reduced-motion:reduce){.card{transition:none}}`;

let fontsAdded = false;
function loadFonts(): Promise<unknown> {
  if (fontsAdded) return document.fonts.ready;
  fontsAdded = true;
  return Promise.all(
    FACES.map(([family, weight, b64]) => {
      const s = atob(b64);
      const out = new Uint8Array(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
      const face = new FontFace(family, out.buffer, { weight });
      document.fonts.add(face);
      return face.load().catch(() => null);
    }),
  );
}

const PAPER_SIZE = 256;
const PAPER_CELLS = 24;
let paperTextures: { paper: string; print: string } | undefined;

function mottle(mid: number, spread: number): string {
  const cv = document.createElement("canvas");
  cv.width = cv.height = PAPER_SIZE;
  const g = cv.getContext("2d");
  if (!g) return "none";
  const grid = Array.from({ length: PAPER_CELLS * PAPER_CELLS }, () => Math.random() * 2 - 1);
  const at = (x: number, y: number): number =>
    grid[((y + PAPER_CELLS) % PAPER_CELLS) * PAPER_CELLS + ((x + PAPER_CELLS) % PAPER_CELLS)] ?? 0;
  const ease = (t: number): number => t * t * (3 - 2 * t);
  const img = g.createImageData(PAPER_SIZE, PAPER_SIZE);
  for (let y = 0; y < PAPER_SIZE; y++) {
    for (let x = 0; x < PAPER_SIZE; x++) {
      const gx = (x / PAPER_SIZE) * PAPER_CELLS;
      const gy = (y / PAPER_SIZE) * PAPER_CELLS;
      const [ix, iy] = [Math.floor(gx), Math.floor(gy)];
      const [fx, fy] = [ease(gx - ix), ease(gy - iy)];
      const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
      const bottom = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
      const v = mid + (top + (bottom - top) * fy) * spread;
      img.data.set([v, v, v, 255], (y * PAPER_SIZE + x) * 4);
    }
  }
  g.putImageData(img, 0, 0);
  return `url(${cv.toDataURL("image/png")})`;
}

function printOn(on: HTMLElement): void {
  paperTextures ??= { paper: mottle(250, 4), print: mottle(128, 6) };
  on.style.setProperty("--paper", paperTextures.paper);
  on.style.setProperty("--print", paperTextures.print);
}

const reduceMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const settled = (a: Animation): Promise<void> =>
  a.finished.then(
    () => undefined,
    () => undefined,
  );
const FAR = "perspective(900px) translateZ(-1400px)";
const NEAR = "perspective(900px) translateZ(0)";

function offTheSide(el: HTMLElement, side: number): Promise<void> {
  if (reduceMotion()) return Promise.resolve();
  return settled(
    el.animate([{ transform: "none" }, { transform: `translateX(${String(side * 900)}px)` }], {
      duration: 420,
      easing: "cubic-bezier(.5,0,.8,.3)",
      fill: "forwards",
    }),
  );
}

function fallBack(el: HTMLElement): Promise<void> {
  if (reduceMotion()) return Promise.resolve();
  return settled(
    el.animate(
      [
        { transform: NEAR, opacity: 1 },
        { transform: FAR, opacity: 0 },
      ],
      { duration: 520, easing: "cubic-bezier(.2,.6,.3,1)", fill: "forwards" },
    ),
  );
}

function comeForward(el: HTMLElement, order: number): void {
  for (const a of el.getAnimations()) a.cancel();
  if (reduceMotion()) return;
  el.animate(
    [
      { transform: FAR, opacity: 0 },
      { transform: NEAR, opacity: 1 },
    ],
    { duration: 460, delay: order * 90, easing: "cubic-bezier(.2,.75,.25,1)", fill: "backwards" },
  );
}

interface Slot {
  el: HTMLElement;
  tilt: HTMLElement;
  inner: HTMLElement;
  name: HTMLElement;
  art: HTMLElement;
  picture: HTMLImageElement;
  site: HTMLElement;
  mark: HTMLImageElement;
  text: HTMLElement;
  list: HTMLElement;
  canvas: HTMLCanvasElement;
  shadow: HTMLElement;
  shade: HTMLElement;
  edge: HTMLElement;
}

function part<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, ...kids: Node[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.className = cls;
  e.append(...kids);
  return e;
}

function createSlot(key: HTMLElement): Slot {
  const picture = part("img", "picture");
  picture.alt = "";
  const mark = part("img", "mark");
  mark.alt = "";
  const name = part("h2", "name plate");
  const art = part("div", "art mat", picture);
  const site = part("span", "");
  const text = part("div", "text");
  const list = part("span", "");
  const inner = part(
    "div",
    "inner",
    name,
    art,
    part("div", "type plate", site, mark),
    text,
    part("div", "foot", list, key),
  );
  const shade = part("div", "shade");
  const canvas = part("canvas", "");
  const edge = part("div", "edge");
  const tilt = part("div", "tilt", edge, part("div", "face", inner, shade), canvas);
  const shadow = part("div", "shadow");
  const el = part("div", "card", shadow, tilt);
  for (const e of [shadow, art, shade, canvas, edge]) e.setAttribute("aria-hidden", "true");
  return { el, tilt, inner, name, art, picture, site, mark, text, list, canvas, shadow, shade, edge };
}

function fillSlot(s: Slot, c: Shown): void {
  const { name, rest } = nameAndRest(c.words);
  s.name.replaceChildren(part("span", "", ...linked(name)));
  const words = rest.length
    ? linked(rest)
    : c.description
      ? [part("i", "", document.createTextNode(c.description))]
      : [];
  s.text.replaceChildren(...words);
  s.art.classList.toggle("icon", !dataUrl(c.image));
  if (dataUrl(c.image)) s.picture.src = c.image;
  else s.picture.removeAttribute("src");
  s.site.textContent = c.site ?? (c.url ? new URL(c.url).hostname.replace(/^www\./, "") : "");
  s.mark.hidden = !dataUrl(c.icon);
  if (dataUrl(c.icon)) s.mark.src = c.icon;
  s.list.textContent = c.from ?? "";
}

const MOST = 0.3;
const STIFF = 210;
const DAMP = 13;
const STEP = 1 / 240;
const LONGEST = 1 / 20;
const THICK = 6;

class Spring {
  x = 0;
  v = 0;
  to = 0;

  advance(dt: number): void {
    this.v += (STIFF * (this.to - this.x) - DAMP * this.v) * dt;
    this.x += this.v * dt;
  }

  get resting(): boolean {
    return Math.abs(this.to - this.x) < 1e-4 && Math.abs(this.v) < 1e-3;
  }
}

class Tilt {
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
    private readonly parts: Slot,
    wake: () => void,
    signal: AbortSignal,
  ) {
    const most = reduceMotion() ? 0 : MOST;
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
    const facing = (0.6 * Math.sin(this.rx) + 0.8 * Math.cos(this.rx)) * Math.cos(this.ry);
    shade.style.opacity = String(Math.min(0.3, Math.max(0, 1 - facing / 0.8)));
    const dx = this.ry * -26;
    const dy = 14 + this.up.x * 10 + this.rx * 18;
    shadow.style.transform = `translate(${String(dx)}px, ${String(dy)}px) scale(${String(0.96 + this.up.x * 0.05)})`;
    shadow.style.opacity = String(0.75 - this.up.x * 0.2);
  }
}

export class Deck {
  readonly row: HTMLElement;
  private readonly slots: Slot[];
  private readonly tilts: Tilt[];
  private readonly cards: (Shown | null)[] = [null, null];
  private readonly quirks: Quirks[] = [quirksOf(""), quirksOf("")];
  private readonly stamps: (Uint8Array<ArrayBuffer> | null)[] = [null, null];
  private surfaces: Surface[] | null = null;
  private live = false;
  private queued = false;
  private going = false;

  constructor(keys: HTMLElement[], choose: (side: number) => void, signal: AbortSignal) {
    this.row = document.createElement("div");
    this.row.className = "cards";
    printOn(this.row);
    this.slots = keys.map((k) => createSlot(k));
    this.tilts = this.slots.map((s) => new Tilt(s, this.wake, signal));
    this.slots.forEach((s, side) => {
      s.el.addEventListener("click", (e) => {
        if (!(e.target instanceof Element && e.target.closest("a"))) choose(side);
      });
      this.row.append(s.el);
    });
    new ResizeObserver(this.wake).observe(this.row);
  }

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

  show(p: Pair): void {
    [p.a, p.b].forEach((c, i) => {
      const s = this.slots[i];
      if (!s) return;
      this.cards[i] = c;
      this.quirks[i] = quirksOf(c.id);
      fillSlot(s, c);
      comeForward(s.el, i);
      s.el.classList.toggle("gold", this.quirks[i].warm);
      void stampOf(c.icon).then((px) => {
        if (this.cards[i] !== c) return;
        this.stamps[i] = px;
        this.surfaces?.[i]?.setStamp(px);
        this.wake();
      });
    });
    this.wake();
  }

  get moving(): boolean {
    return this.going;
  }

  fling(side: number): Promise<void> {
    return this.play((s, i) => (i === side ? offTheSide(s.el, i === 0 ? -1 : 1) : fallBack(s.el)));
  }

  withdraw(): Promise<void> {
    return this.play((s) => fallBack(s.el));
  }

  private async play(move: (s: Slot, i: number) => Promise<void>): Promise<void> {
    this.going = true;
    await Promise.all(this.slots.map(move));
    this.going = false;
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
      quirks: this.quirks[i] ?? quirksOf(""),
      iconOnly: !dataUrl(card?.image),
      mat: s.art.classList.contains("mat") && dataUrl(card?.image),
    };
  }
}
