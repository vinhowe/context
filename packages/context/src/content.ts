// Runs on the watched sites (sites.ts; the manifest matches the same): a look is time this page is
// in front (visible, Chrome the key window) with something happening, scrolling, typing, pointing,
// or a video playing (looking.ts). What it sees goes to the service worker, which sends it on;
// today's time on the app shows at the bottom of the page (overlay.ts); it's all covered until
// Context's side panel is open (gate.ts), but on a site let through for now (pages.ts); and a video or a post has a pre-flight: stash it for
// later, or wait thirty seconds (preflight.ts), as does every link followed from Hacker News
// (hnlinks.ts); and the site's other pages are covered with "this or that?" from the reading list,
// the way off it (offramp.ts). A wait, either one, buys five minutes on the site (allowance.ts).
// Once the extension is reloaded or updated, a page that was already open can't reach it any more:
// it stops, quietly, and takes its pill off (the page's next load runs the new one).
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import { Looker } from "./looking";
import { hnLinks } from "./hnlinks";
import { offramp } from "./offramp";
import { preflight } from "./preflight";
import { overlay } from "./overlay";
import { appOf } from "./sites";
import { gate } from "./gate";
import { openForNow } from "./pages";
import { Allowance } from "./allowance";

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
  const tell = (msg: object): Promise<unknown> => link.tell(msg);
  const every = (ms: number, fn: () => void): void => {
    link.every(ms, fn);
  };
  const allowed = new Allowance(link.listening.signal);
  preflight(tell, allowed, every, link.listening.signal);
  if (app === "Hacker News") hnLinks(tell, every, link.listening.signal);
  else {
    offramp({ app, allowed }, tell, every, link.listening.signal);
    every(250, () => {
      allowed.tick();
    });
  }
  if (!openForNow(location.href)) gated(app, link);
}

/** Covered until Context's side panel is open, asked each second. */
function gated(app: string, link: Link): void {
  const g = gate(app, async () => (await link.tell({ type: "open panel" })) === true);
  link.whenStopped(g.remove);
  link.every(1000, () => {
    void link.tell({ type: "panel?" }).then((open) => {
      g.show(open === false);
    });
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
