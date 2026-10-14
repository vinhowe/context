// Runs on the watched sites (sites.ts; the manifest matches the same): a look is time this page is
// in front (visible, Chrome the key window) with something happening, scrolling, typing, pointing,
// or a video playing (looking.ts). What it sees goes to the service worker, which sends it on;
// today's time on the app shows over the page, fried (overlay.ts), scrolling stutters: the screen
// lurches and snaps back (lurch.ts), the page is hidden while the pointer moves (shield.ts), and
// it's all covered until Context's side panel is open (gate.ts).
// Once the extension is reloaded or updated, a page that was already open can't reach it any more:
// it stops, quietly, and takes its pill off (the page's next load runs the new one).
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import { Looker } from "./looking";
import { keptTitle, keptUrl } from "./pages";
import { overlay } from "./overlay";
import { appOf } from "./sites";
import { gate } from "./gate";
import { shield } from "./shield";
import { lurch, Lurches } from "./lurch";

/** How often the other tabs' time is asked again (the page's own look counts live). */
const ASK_MS = 15_000;
const INPUT = ["scroll", "wheel", "keydown", "pointermove", "pointerdown", "touchstart"];
const TICK_MS = 5000;

const seen = (): boolean => document.visibilityState === "visible" && document.hasFocus();
const playing = (): boolean =>
  [...document.querySelectorAll("video")].some((v) => !v.paused && !v.ended && v.readyState > 2);

/** The extension's id; none once it's been reloaded or updated under this page (the typings say
 *  it's always there, which is just what stops being true). */
const extensionId = (): string | undefined => (chrome.runtime as { id?: string } | undefined)?.id;

/** This page's link to the extension, while it lasts. */
class Link {
  readonly listening = new AbortController();
  private readonly timers: ReturnType<typeof setInterval>[] = [];
  private readonly onStop: (() => void)[] = [];

  /** `fn` every so often, while the extension's there (gone, this page's copy stops at once). */
  every(ms: number, fn: () => void): void {
    this.timers.push(
      setInterval(() => {
        if (extensionId() === undefined) this.stop();
        else fn();
      }, ms),
    );
  }

  whenStopped(fn: () => void): void {
    this.onStop.push(fn);
  }

  /** A message to the service worker, and its answer; null once the extension is gone. */
  async tell(msg: object): Promise<unknown> {
    try {
      if (extensionId() === undefined) throw new Error("gone");
      return await chrome.runtime.sendMessage(msg);
    } catch {
      if (extensionId() === undefined) this.stop(); // reloaded or updated: this page's copy is done
      return null;
    }
  }

  private stop(): void {
    this.listening.abort();
    for (const t of this.timers) clearInterval(t);
    for (const fn of this.onStop) fn();
    this.timers.length = 0;
    this.onStop.length = 0;
  }
}

/** The keys that move a feed, and whether down (X's j and k among them). */
const MOVES: Partial<Record<string, boolean>> = {
  " ": true,
  PageDown: true,
  PageUp: false,
  ArrowDown: true,
  ArrowUp: false,
  j: true,
  k: false,
};

/** A key pressed while writing (a reply, a search): not moving the feed. */
const writing = (e: Event): boolean =>
  e instanceof KeyboardEvent &&
  e.target instanceof HTMLElement &&
  (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

function watch(app: string): void {
  const link = new Link();
  const looker = new Looker(
    app,
    (s) => void link.tell({ type: "look", ...s }),
    () => crypto.randomUUID(),
  );
  const on = { capture: true, passive: true, signal: link.listening.signal };
  const poke = (): void => {
    if (seen()) looker.active(Date.now());
  };
  for (const ev of INPUT) addEventListener(ev, poke, on);
  link.every(TICK_MS, () => {
    if (seen() && playing()) looker.active(Date.now());
    looker.tick(Date.now());
  });
  const away = (): void => {
    looker.away(Date.now());
  };
  document.addEventListener("visibilitychange", () => seen() || away(), on);
  addEventListener("blur", away, on);
  addEventListener("pagehide", away, on);
  showToday(app, looker, link);
  keepPages(link);
  link.whenStopped(shield(link.listening.signal));
  const g = gate(app, async () => (await link.tell({ type: "open panel" })) === true);
  link.whenStopped(g.remove);
  link.every(1000, () => {
    void link.tell({ type: "panel?" }).then((open) => {
      g.show(open === false);
    });
  });
  const lurches = new Lurches();
  const scrolled = (down: boolean) => (e: Event) => {
    if (!seen() || writing(e)) return;
    const l = lurches.due(Date.now());
    if (l) lurch(l, down);
  };
  addEventListener("wheel", (e) => scrolled(e.deltaY > 0)(e), on);
  addEventListener(
    "keydown",
    (e) => {
      const down = MOVES[e.key];
      if (down !== undefined) scrolled(e.key === " " ? !e.shiftKey : down)(e);
    },
    on,
  );
}

/** A video or a post on screen (pages.ts) is told to the panel, which keeps a link to it in
 *  Scrolling. These sites change pages without loading one, so the address is looked at every
 *  second; a new page's title comes a moment after its address, so that's waited for (a few
 *  seconds at most: then the address is its title). */
function keepPages(link: Link): void {
  let was = "";
  let waiting: { url: string; title: string; since: number } | null = null;
  let first = true;
  link.every(1000, () => {
    const now = Date.now();
    if (location.href !== was) {
      was = location.href;
      const url = keptUrl(was);
      waiting = url ? { url, title: first ? "" : document.title, since: now } : null;
    }
    first = false;
    if (!waiting) return;
    const title = document.title !== waiting.title ? keptTitle(document.title) : null;
    if (!title && now - waiting.since < 5000) return;
    void link.tell({ type: "saw", url: waiting.url, title: title ?? waiting.url });
    waiting = null;
  });
}

/** Today's time on the app over the page: every tab's looks, kept by the service worker, and this
 *  page's own as it goes, each second. */
function showToday(app: string, looker: Looker, link: Link): void {
  const pill = overlay(app);
  link.whenStopped(pill.remove);
  let rest = 0;
  let asked: string | null | undefined;
  let since = 0;
  const ask = (except: string | null): void => {
    asked = except;
    void link.tell({ type: "total", app, except }).then((ms) => {
      if (typeof ms === "number") rest = ms;
    });
  };
  link.every(1000, () => {
    const now = Date.now();
    const mine = looker.current(now);
    if ((mine?.id ?? null) !== asked || now - since > ASK_MS) {
      since = now;
      ask(mine?.id ?? null);
    }
    pill.say(rest + (mine?.ms ?? 0));
  });
}

const app = appOf(location.hostname);
if (app) watch(app);
