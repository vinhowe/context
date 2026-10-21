// The off-ramp (the user: by default, the way off X, YouTube and the rest): a feed (pages.ts isFeed)
// is covered with "this or that?" from the reading list, two entries side by side; left arrow or h
// for the left, right arrow or l for the right, down or j when you can't say (nothing recorded). A
// card is the entry's own words, its links links (linked.ts), with its first link's picture, in a
// bright colour of its own (the user: a basic dopamine boost). Under it, the top so far, a page at
// a time ([ and ] turn it: toplist.ts). The panel's Reading pane picks each pair, a new one for
// each tab, and writes the sitting's choices as one fact (pane/rank.ts). The way to the feed counts down ten seconds from when the cover comes, then it's
// a click (or return), quietly, at the side. Leaving the feed, or going through, ends the sitting.
// Gone through once, the feed stays open in that tab on that site: a post looked at and come back
// from, or anything else on the site, isn't another wait (kept in the tab's sessionStorage, so a
// page loaded anew remembers).
import { plainKey } from "./cover";
import { icon, keys } from "./icons";
import { isFeed } from "./pages";
import { pageOf, TOP_CSS, topList } from "./toplist";
import { isPieces, linked } from "./linked";
import type { Piece } from "./pane/words";

const WAIT_MS = 10_000;
const THROUGH = "context:through";

/** Gone through in this tab, on this site, already (the page may keep its storage from us). */
const wentThrough = (): boolean => {
  try {
    return sessionStorage.getItem(THROUGH) === "1";
  } catch {
    return false;
  }
};
const remember = (): void => {
  try {
    sessionStorage.setItem(THROUGH, "1");
  } catch {
    // (not kept: a page loaded anew asks again)
  }
};

interface Shown {
  id: string;
  /** The entry's words, as written, cut at their links. */
  words: Piece[];
  url: string | null;
  /** From the link's preview (the hub's): its picture and icon as data URLs. */
  description?: string;
  site?: string;
  image?: string;
  icon?: string;
}
interface Pair {
  a: Shown;
  b: Shown;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const isShown = (v: unknown): v is Shown => isRecord(v) && typeof v.id === "string" && isPieces(v.words);
const dataUrl = (v: unknown): v is string => typeof v === "string" && v.startsWith("data:image/");
const pairOf = (v: unknown): Pair | null => (isRecord(v) && isShown(v.a) && isShown(v.b) ? { a: v.a, b: v.b } : null);

const CSS = `:host{all:initial}
.ramp{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;
gap:18px;padding:24px;background:#fff;color:#18181b;font:500 15px/1.4 -apple-system,system-ui,sans-serif}
@media (prefers-color-scheme:dark){.ramp{background:#000;color:#f4f4f5}}
.ramp[hidden]{display:none}
.ask{font-size:13px;opacity:.6}
.cards{display:flex;gap:14px;max-width:820px;width:100%}
.card{flex:1;display:flex;flex-direction:column;gap:6px;padding:16px 18px;border:2px solid hsl(var(--h) 85% 62%);border-radius:14px;
cursor:pointer;text-align:left;color:#18181b;font:inherit;transition:transform .12s,box-shadow .12s;
background:linear-gradient(135deg,hsl(var(--h) 95% 88%),hsl(calc(var(--h) + 40) 95% 82%))}
.card:hover{transform:translateY(-3px);box-shadow:0 10px 28px hsl(var(--h) 85% 50%/.35)}
@media (prefers-color-scheme:dark){.card{color:#fafafa;border-color:hsl(var(--h) 75% 55%);
background:linear-gradient(135deg,hsl(var(--h) 70% 26%),hsl(calc(var(--h) + 40) 75% 19%))}}
.words{font-size:15px;white-space:pre-line;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden}
.words a{color:inherit;font-weight:650;text-decoration:none}.words a:hover{text-decoration:underline}
.where,kbd{font-size:12px;opacity:.55}kbd{font:inherit}
.where{display:flex;align-items:center;gap:6px}.where img{width:14px;height:14px;border-radius:3px}
.pic{width:100%;aspect-ratio:1.91;object-fit:cover;border-radius:8px;margin-bottom:2px}
.about{font-size:13px;opacity:.75;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.row{display:flex;gap:10px}
button.plain{font:600 13px/1 -apple-system,system-ui,sans-serif;padding:8px 14px;border-radius:8px;cursor:pointer;border:1px solid currentColor;background:transparent;color:inherit}
button:disabled{opacity:.45;cursor:default}
.row{align-items:center}
button.quiet{font:500 12px/1 -apple-system,system-ui,sans-serif;padding:4px 6px;border:0;background:transparent;color:inherit;opacity:.45;cursor:pointer}
button.quiet:hover:not(:disabled){opacity:.8;text-decoration:underline}
button.quiet:disabled{opacity:.3}
${TOP_CSS}`;

/** The cover's parts, built once. */
function build(turn: (by: number) => void): {
  host: HTMLElement;
  ramp: HTMLElement;
  ask: HTMLElement;
  cards: HTMLElement;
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
  const cards = document.createElement("div");
  cards.className = "cards";
  const skip = document.createElement("button");
  skip.className = "plain";
  skip.append("Can't say ", keys("arrow-down", " or j"));
  const go = document.createElement("button");
  go.className = "quiet";
  const row = document.createElement("div");
  row.className = "row";
  row.append(skip, go);
  const top = topList(turn);
  ramp.append(ask, cards, row, top.el);
  root.append(style, ramp);
  document.documentElement.append(host);
  return { host, ramp, ask, cards, skip, go, top };
}

/** An entry's own colour, the same each time it comes (a hue, from its id). */
function hueOf(id: string): number {
  let h = 7;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 360;
  return h;
}

/** The second card's hue, a third of the way round from the first at least. */
const apart = (a: number, b: number): number => (a + 120 + (b % 120)) % 360;

/** One side of the choice, as a card: its picture, its words (the page's description under them
 *  when it has none of its own), where it's from with the site's icon, and its keys. */
function card(s: Shown, hue: number, key: HTMLElement, choose: () => void): HTMLElement {
  const c = document.createElement("div");
  c.className = "card";
  c.style.setProperty("--h", String(hue));
  if (dataUrl(s.image)) {
    const img = document.createElement("img");
    img.className = "pic";
    img.src = s.image;
    img.alt = "";
    c.append(img);
  }
  const words = document.createElement("div");
  words.className = "words";
  words.append(...linked(s.words));
  c.append(words);
  if (s.description) {
    const d = document.createElement("div");
    d.className = "about";
    d.textContent = s.description;
    c.append(d);
  }
  c.append(whereFrom(s), key);
  c.addEventListener("click", choose);
  return c;
}

/** Where it's from: the site's icon and its name (or its address's host). */
function whereFrom(s: Shown): HTMLElement {
  const where = document.createElement("div");
  where.className = "where";
  if (dataUrl(s.icon)) {
    const icon = document.createElement("img");
    icon.src = s.icon;
    icon.alt = "";
    where.append(icon);
  }
  where.append(s.site ?? (s.url ? new URL(s.url).hostname.replace(/^www\./, "") : ""));
  return where;
}

class OffRamp {
  private readonly ui: ReturnType<typeof build>;
  private was = "";
  private open = false;
  /** Gone through to the feed: no cover again in this tab on this site. */
  private through = wentThrough();
  private since = 0;
  private pair: Pair | null = null;

  constructor(
    private readonly app: string,
    private readonly tell: (msg: object) => Promise<unknown>,
  ) {
    this.ui = build((by) => {
      this.turn(by);
    });
    this.ui.skip.addEventListener("click", () => {
      void this.ask();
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
    if (!p) return;
    const [won, lost] = side === "a" ? [p.a, p.b] : [p.b, p.a];
    void this.tell({ type: "pick", won: won.id, lost: lost.id }).then(() => this.showTop());
    void this.ask();
  }

  private draw(): void {
    const p = this.pair;
    this.ui.ask.textContent = p ? "Which would you rather read?" : "Loading the list…";
    this.ui.cards.replaceChildren(
      ...(p
        ? [
            card(p.a, hueOf(p.a.id), keys("arrow-left", " or h"), () => {
              this.choose("a");
            }),
            card(p.b, apart(hueOf(p.a.id), hueOf(p.b.id)), keys("arrow-right", " or l"), () => {
              this.choose("b");
            }),
          ]
        : []),
    );
  }

  private show(): void {
    this.open = true;
    this.since = Date.now();
    this.ui.ramp.hidden = false;
    void this.ask();
  }

  private hide(): void {
    if (!this.open) return;
    this.open = false;
    this.ui.ramp.hidden = true;
    void this.tell({ type: "sitting over" });
  }

  private goThrough(): void {
    if (Date.now() - this.since < WAIT_MS) return;
    this.through = true;
    remember();
    this.hide();
  }

  /** A quarter second on: on a feed or off it, and the way through's countdown. */
  tick(): void {
    if (location.href !== this.was) {
      this.was = location.href;
      if (!isFeed(this.was)) {
        this.hide();
      } else if (!this.open && !this.through) this.show();
    }
    if (!this.open) return;
    if (!this.pair && !this.asking && Date.now() - this.asked > 2000) void this.ask();
    this.drawGo(WAIT_MS - (Date.now() - this.since));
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
    ArrowDown: () => void this.ask(),
    j: () => void this.ask(),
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

/** The off-ramp on this site's feeds, for as long as `every` runs and `signal` hasn't aborted. */
export function offramp(
  app: string,
  tell: (msg: object) => Promise<unknown>,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const ramp = new OffRamp(app, tell);
  every(250, () => {
    ramp.tick();
  });
  addEventListener("keydown", (e) => ramp.key(e), { capture: true, signal });
  addEventListener("pagehide", () => void tell({ type: "sitting over" }), { signal });
}
