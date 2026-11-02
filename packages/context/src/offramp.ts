// The off-ramp (the user: by default, the way off X, YouTube and the rest): a page of theirs, feed
// or not, but a video or a post (those have a pre-flight: pages.ts rampHere), is covered with
// "this or that?" from the reading list, two entries side by side; left arrow or h for the left,
// right arrow or l for the right, down or j when you can't say (nothing recorded). The two are
// trading cards in holographic foil, on a dark table (holo/deck.ts, holocard.ts), turning toward
// the pointer. Under them, the top so far, a page at a time ([ and ] turn it: toplist.ts). The
// panel's Reading pane picks each pair, a new one for each tab, and writes the sitting's choices as
// one fact (pane/rank.ts). The way to the feed counts down thirty seconds from when the cover
// comes (counted while the page is in front: stopwatch.ts), then it's a click (or return), quietly,
// at the side. Leaving the feed, or going through, ends the sitting. Gone through once, the feed stays open in that tab on that site: a post looked
// at and come back from, or anything else on the site, isn't another wait (kept in the tab's
// sessionStorage, so a page loaded anew remembers).
import { plainKey } from "./cover";
import { Stopwatch } from "./stopwatch";
import { icon, keys } from "./icons";
import { rampHere } from "./pages";
import { pageOf, TOP_CSS, topList } from "./toplist";
import { Deck } from "./holo/deck";
import { CARD_CSS, TABLE_CSS } from "./holocss";
import { pairOf, type Pair } from "./shown";

const WAIT_MS = 30_000;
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
  private was = "";
  private open = false;
  /** Gone through to the feed: no cover again in this tab on this site. */
  private through = wentThrough();
  /** The wait for the way through, counting while the page is in front. */
  private waited = new Stopwatch();
  private pair: Pair | null = null;

  constructor(
    private readonly app: string,
    private readonly tell: (msg: object) => Promise<unknown>,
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
    this.through = true;
    remember();
    this.hide();
  }

  /** A quarter second on: on a feed or off it, and the way through's countdown. */
  tick(): void {
    if (location.href !== this.was) {
      this.was = location.href;
      if (!rampHere(this.was)) {
        this.hide();
      } else if (!this.open && !this.through) this.show();
    }
    if (!this.open) return;
    if (!this.pair && !this.asking && Date.now() - this.asked > 2000) void this.ask();
    this.drawGo(WAIT_MS - this.waited.tick());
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

/** The off-ramp on this site's feeds, for as long as `every` runs and `signal` hasn't aborted. */
export function offramp(
  app: string,
  tell: (msg: object) => Promise<unknown>,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const ramp = new OffRamp(app, tell, signal);
  signal.addEventListener("abort", () => {
    ramp.remove();
  });
  every(250, () => {
    ramp.tick();
  });
  addEventListener("keydown", (e) => ramp.key(e), { capture: true, signal });
  addEventListener("pagehide", () => void tell({ type: "sitting over" }), { signal });
}
