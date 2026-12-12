// The off-ramp (the user: by default, the way off X, YouTube and the rest): a page of theirs, feed
// or not, but a video or a post (those have a pre-flight: pages.ts rampHere), is covered with
// "this or that?" from the reading list, two entries side by side; left arrow or h for the left,
// right arrow or l for the right, down or j when you can't say (nothing recorded). The two are
// trading cards in holographic foil, on a dark table (holo/deck.ts, holocard.ts), turning toward
// the pointer. Under them, the top so far, a page at a time ([ and ] turn it: toplist.ts). The
// panel's Reading pane picks each pair, a new one for each tab, and writes the sitting's choices as
// one fact (pane/rank.ts). The way to the feed counts down thirty seconds from when the cover
// comes (counted while the page is in front: stopwatch.ts), then it's a click (or return), quietly,
// at the side. Leaving the feed, or going through, ends the sitting. Going through buys five
// minutes on these sites (allowance.ts); once they're spent the cover comes back where you are,
// but not over something playing with its sound on (the user: it interferes with videos), which
// it waits out.
import type { Allowance } from "./allowance";
import { plainKey } from "./cover";
import { CARD_CSS, Deck, TABLE_CSS } from "./holo/deck";
import { rampHere } from "./pages";
import { isPieces, linked, pairOf, type Pair } from "./shown";
import { Stopwatch } from "./stopwatch";
import type { Piece } from "./words";

const ICON_PATHS = {
  "arrow-left": '<path d="M216,128H40" stroke-opacity="0.55"/><path d="M112,56L40,128L112,200"/>',
  "arrow-right": '<path d="M40,128H216" stroke-opacity="0.55"/><path d="M144,56L216,128L144,200"/>',
  "arrow-down": '<path d="M128,40V216" stroke-opacity="0.55"/><path d="M56,144L128,216L200,144"/>',
  "corner-down-left": '<path d="M192,56V152H48" stroke-opacity="0.55"/><path d="M96,104L48,152L96,200"/>',
  "chevron-left": '<path d="M160,208L80,128L160,48"/>',
  "chevron-right": '<path d="M96,48L176,128L96,208"/>',
} as const;

type IconName = keyof typeof ICON_PATHS;

function icon(name: IconName): SVGSVGElement {
  const holder = document.createElement("span");
  holder.innerHTML =
    `<svg viewBox="0 0 256 256" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="21.3" ` +
    `stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-0.125em">${ICON_PATHS[name]}</svg>`;
  const svg = holder.firstElementChild;
  if (!(svg instanceof SVGSVGElement)) throw new Error("not an svg");
  return svg;
}

function keys(...parts: string[]): HTMLElement {
  const k = document.createElement("kbd");
  for (const p of parts) k.append(p in ICON_PATHS ? icon(p as IconName) : document.createTextNode(p));
  return k;
}

interface TopPage {
  items: { words: Piece[] }[];
  page: number;
  pages: number;
  first: number;
  list: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function pageOf(v: unknown): TopPage | null {
  if (!isRecord(v) || !Array.isArray(v.items)) return null;
  const { page, pages, first, list } = v;
  if (typeof page !== "number" || typeof pages !== "number" || typeof first !== "number") return null;
  if (typeof list !== "string") return null;
  const items = (v.items as unknown[]).filter((it): it is { words: Piece[] } => isRecord(it) && isPieces(it.words));
  return { items, page, pages, first, list };
}

const TOP_CSS = `.top{width:100%;max-width:820px;margin-top:10px;border-top:1px solid rgb(128 128 128/.25);padding-top:10px}
.tophead{display:flex;align-items:center;gap:8px;font-size:12px;opacity:.6}
.tophead span{flex:1}
.tophead button{font:600 12px/1 -apple-system,system-ui,sans-serif;padding:3px 8px;border-radius:6px;cursor:pointer;border:1px solid currentColor;background:transparent;color:inherit}
ol{margin:6px 0 0;padding-left:28px;font-size:14px}
li{padding:2px 0}li a{color:inherit;font-weight:600;text-decoration:none}li a:hover{text-decoration:underline}`;

function topList(turn: (by: number) => void): { el: HTMLElement; show: (p: TopPage | null) => void } {
  const el = document.createElement("div");
  el.className = "top";
  const head = document.createElement("div");
  head.className = "tophead";
  const words = document.createElement("span");
  const prev = document.createElement("button");
  prev.append(icon("chevron-left"));
  prev.title = "Earlier ([)";
  prev.addEventListener("click", () => turn(-1));
  const next = document.createElement("button");
  next.append(icon("chevron-right"));
  next.title = "Later (])";
  next.addEventListener("click", () => turn(1));
  head.append(words, prev, next);
  const list = document.createElement("ol");
  el.append(head, list);
  return {
    el,
    show: (p) => {
      el.hidden = !p?.items.length;
      if (!p) return;
      const of = p.pages > 1 ? `, ${String(p.page + 1)} of ${String(p.pages)}` : "";
      words.textContent = `Top of ${p.list} so far${of}`;
      prev.disabled = p.page === 0;
      next.disabled = p.page >= p.pages - 1;
      list.start = p.first;
      list.replaceChildren(
        ...p.items.map((it) => {
          const li = document.createElement("li");
          li.append(...linked(it.words));
          return li;
        }),
      );
    },
  };
}

const WAIT_MS = 30_000;
/** Something playing with its sound on: being watched or listened to, not a feed's silent
 *  autoplay. */
const listening = (): boolean =>
  [...document.querySelectorAll<HTMLMediaElement>("video, audio")].some(
    (m) => !m.paused && !m.ended && !m.muted && m.volume > 0,
  );

const CSS = `:host{all:initial}
.ramp{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;
gap:22px;padding:24px;overflow:auto}
.ramp[hidden]{display:none}
.row{display:flex;gap:12px;align-items:center}
${TABLE_CSS}
${CARD_CSS}
${TOP_CSS}`;

/** The cover's parts, built once. */
function build(
  turn: (by: number) => void,
  choose: (side: number) => void,
  signal: AbortSignal,
): {
  host: HTMLElement;
  ramp: HTMLElement;
  ask: HTMLElement;
  deck: Deck;
  skip: HTMLButtonElement;
  go: HTMLButtonElement;
  top: ReturnType<typeof topList>;
} {
  const host = document.createElement("context-offramp");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const ramp = document.createElement("div");
  ramp.className = "ramp";
  ramp.hidden = true;
  const ask = document.createElement("div");
  ask.className = "ask";
  const deck = new Deck([keys("arrow-left", "h"), keys("l", "arrow-right")], choose, signal);
  const skip = document.createElement("button");
  skip.className = "plain";
  skip.append("Can't say ", keys("arrow-down", " or j"));
  const go = document.createElement("button");
  go.className = "quiet";
  const row = document.createElement("div");
  row.className = "row";
  row.append(skip, go);
  const top = topList(turn);
  ramp.append(ask, deck.row, row, top.el);
  root.append(style, ramp);
  document.documentElement.append(host);
  return { host, ramp, ask, deck, skip, go, top };
}

class OffRamp {
  private readonly ui: ReturnType<typeof build>;
  private open = false;
  /** The wait for the way through, counting while the page is in front. */
  private waited = new Stopwatch();
  private pair: Pair | null = null;

  constructor(
    private readonly app: string,
    private readonly tell: (msg: object) => Promise<unknown>,
    private readonly allowed: Allowance,
    signal: AbortSignal,
  ) {
    this.ui = build(
      (by) => {
        this.turn(by);
      },
      (side) => {
        this.choose(side === 0 ? "a" : "b");
      },
      signal,
    );
    this.ui.skip.addEventListener("click", () => {
      this.skip();
    });
    this.ui.go.addEventListener("click", () => {
      this.goThrough();
    });
  }

  /** When it last asked, with nothing to show: it asks again every couple of seconds. */
  private asked = 0;
  private asking = false;

  /** The next pair from the panel (after `last`, so it isn't asked again at once). */
  private async ask(): Promise<void> {
    const last = this.pair ? [this.pair.a.id, this.pair.b.id] : undefined;
    this.asked = Date.now();
    this.asking = true;
    this.pair = pairOf(await this.tell({ type: "pair?", last }));
    this.asking = false;
    this.draw();
    void this.showTop();
  }

  /** The top's page on screen. */
  private page = 0;

  /** A page of the top, from the panel. */
  private async showTop(): Promise<void> {
    const p = pageOf(await this.tell({ type: "top?", page: this.page }));
    if (p) this.page = p.page;
    this.ui.top.show(p);
  }

  private turn(by: number): void {
    this.page = Math.max(0, this.page + by);
    void this.showTop();
  }

  private choose(side: "a" | "b"): void {
    const p = this.pair;
    if (!p || this.ui.deck.moving) return;
    const [won, lost] = side === "a" ? [p.a, p.b] : [p.b, p.a];
    void this.tell({ type: "pick", won: won.id, lost: lost.id }).then(() => this.showTop());
    void this.ui.deck.fling(side === "a" ? 0 : 1).then(() => this.ask());
  }

  /** Can't say: both fall back, and another pair comes. */
  private skip(): void {
    if (this.ui.deck.moving) return;
    void this.ui.deck.withdraw().then(() => this.ask());
  }

  private draw(): void {
    const p = this.pair;
    this.ui.ask.textContent = p ? "Which would you rather read?" : "Loading the list…";
    this.ui.deck.row.hidden = !p;
    if (p) this.ui.deck.show(p);
  }

  private show(): void {
    this.open = true;
    this.waited = new Stopwatch();
    this.ui.ramp.hidden = false;
    this.ui.deck.start();
    void this.ask();
  }

  /** This copy has stopped (the extension reloaded): its cover comes off the page, else the new
   *  copy's would sit over a dead one, its countdown frozen. */
  remove(): void {
    this.ui.deck.stop();
    this.ui.host.remove();
  }

  private hide(): void {
    if (!this.open) return;
    this.open = false;
    this.ui.ramp.hidden = true;
    this.ui.deck.stop();
    void this.tell({ type: "sitting over" });
  }

  private goThrough(): void {
    if (this.waited.elapsed < WAIT_MS) return;
    void this.allowed.grant();
    this.hide();
  }

  /** A quarter second on: covered or not (a page of the site's, with no time left, nothing
   *  playing aloud), and the way through's countdown. */
  tick(): void {
    if (!this.allowed.ready) return;
    this.cover();
    if (!this.open) return;
    if (!this.pair && !this.asking && Date.now() - this.asked > 2000) void this.ask();
    this.drawGo(WAIT_MS - this.waited.tick());
  }

  /** Up, or not: a page of the site's, with no time left, nothing playing aloud. */
  private cover(): void {
    const here = rampHere(location.href);
    if (this.open && (!here || this.allowed.free())) this.hide();
    else if (!this.open && here && !this.allowed.free() && !listening()) this.show();
  }

  /** What the way through says now; drawn only when that changes (put in again under the pointer,
   *  between its press and its release, it would lose the click). */
  private goSays = "";

  private drawGo(left: number): void {
    const says = left > 0 ? `Go to ${this.app}, in ${String(Math.ceil(left / 1000))}` : `Go to ${this.app} `;
    this.ui.go.disabled = left > 0;
    if (says === this.goSays) return;
    this.goSays = says;
    this.ui.go.replaceChildren(...(left > 0 ? [says] : [says, icon("corner-down-left")]));
  }

  /** A key while it's up: its own (on its own, never with ⌘ and the like: cover.ts plainKey), and
   *  nothing else, which goes on as ever. */
  key(e: KeyboardEvent): void {
    const act = this.keys[e.key];
    if (!this.open || !act || !plainKey(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    act();
  }

  /** The cover's keys. */
  private readonly keys: Partial<Record<string, () => void>> = {
    ArrowLeft: () => {
      this.choose("a");
    },
    h: () => {
      this.choose("a");
    },
    ArrowRight: () => {
      this.choose("b");
    },
    l: () => {
      this.choose("b");
    },
    ArrowDown: () => {
      this.skip();
    },
    j: () => {
      this.skip();
    },
    Enter: () => {
      this.goThrough();
    },
    "[": () => {
      this.turn(-1);
    },
    "]": () => {
      this.turn(1);
    },
  };
}

/** The off-ramp on this site's pages, for as long as `every` runs and `signal` hasn't aborted. */
export function offramp(
  { app, allowed }: { app: string; allowed: Allowance },
  tell: (msg: object) => Promise<unknown>,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const ramp = new OffRamp(app, tell, allowed, signal);
  signal.addEventListener("abort", () => {
    ramp.remove();
  });
  every(250, () => {
    ramp.tick();
  });
  addEventListener("keydown", (e) => ramp.key(e), { capture: true, signal });
  addEventListener("pagehide", () => void tell({ type: "sitting over" }), { signal });
}
