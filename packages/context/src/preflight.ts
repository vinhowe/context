// A pre-flight before a video or a post (pages.ts says which pages): the page covered as it opens,
// any video paused underneath, its title, and a choice. Stash (S) keeps it in Stash for later and
// closes the tab; Now (N) is thirty seconds' wait (while the page is in front: stopwatch.ts), then the page, and it's kept in Scrolling as one you
// looked at; Back (B, Esc) goes back where you came from, keeping nothing (with nowhere to go back
// to, a post opened in a tab of its own, the tab closes). These sites change pages without loading
// one, so the address is looked at every quarter second; a new page's title comes a moment after
// its address.
import { cover, KEYS, plainKey, WAIT_MS, type Cover } from "./cover";
import { Stopwatch } from "./stopwatch";
import { pageName } from "./pagename";
import { keptTitle, keptUrl } from "./pages";
import { saidOn } from "./said";

/** An earlier page on this site in the tab's history (the Navigation API lists only this site's;
 *  the DOM typings don't have it yet, hence asking what's there). */
function cameFromHere(): boolean {
  const nav = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  return (nav?.currentEntry?.index ?? 0) > 0;
}

const pauseVideos = (): void => {
  for (const v of document.querySelectorAll("video")) if (!v.paused) v.pause();
};

interface Page {
  url: string;
  title: string | null;
  /** The title as it was when the address changed (a new page's own comes after). */
  oldTitle: string;
  /** Now chosen: its wait, counting while the page is in front (null: not chosen yet). */
  waited: Stopwatch | null;
  /** When Stash was chosen, if it's waiting for the page's name (null: not chosen). */
  stashing: number | null;
}

/** How long a stash waits for the page to say its name. */
const NAME_MS = 3000;

class PreFlight {
  private was = "";
  private page: Page | null = null;
  private first = true;
  private readonly cover: Cover;

  constructor(private readonly tell: (msg: object) => Promise<unknown>) {
    this.cover = cover(
      () => {
        this.stash();
      },
      () => {
        this.now();
      },
      () => {
        this.back();
      },
    );
  }

  /** Stashed, with its name: the page's own, once it says it (a moment at most), else one found. */
  private stashed(p: Page): void {
    p.stashing = null;
    void this.tell({ type: "stash", url: p.url, title: p.title ?? pageName(p.url), said: saidOn(p.url) }).then((ok) => {
      if (ok !== true) this.cover.note("Couldn't stash it: is Context's side panel open?");
    });
  }

  stash(): void {
    if (!this.page) return;
    if (this.page.title) this.stashed(this.page);
    else this.page.stashing ??= Date.now();
  }

  now(): void {
    if (this.page?.waited === null) this.page.waited = new Stopwatch();
  }

  /** Back where you came from on the site, keeping nothing; come from somewhere else (a new tab,
   *  another site), the tab closes. */
  back(): void {
    if (cameFromHere()) history.back();
    else void this.tell({ type: "close tab" });
  }

  /** A new address: a page for a pre-flight, or not. */
  private arrived(): void {
    this.was = location.href;
    const url = keptUrl(this.was);
    const oldTitle = this.first ? "" : document.title;
    this.page = url ? { url, title: null, oldTitle, waited: null, stashing: null } : null;
    if (!this.page) this.cover.hide();
  }

  /** Through: the page shows, kept in Scrolling as one you looked at. */
  private through(p: Page): void {
    this.cover.hide();
    void this.tell({ type: "saw", url: p.url, title: p.title ?? pageName(p.url), said: saidOn(p.url) });
    this.page = null;
  }

  /** The page's name, once it says it; a stash waiting for it goes, with it or (waited long
   *  enough) without. */
  private named(p: Page): void {
    if (document.title !== p.oldTitle) p.title = keptTitle(document.title) ?? p.title;
    if (p.stashing !== null && (p.title || Date.now() - p.stashing > NAME_MS)) this.stashed(p);
  }

  /** A quarter second on: the address, the title, a stash waiting for it, Now's wait. */
  tick(): void {
    if (location.href !== this.was) this.arrived();
    this.first = false;
    const p = this.page;
    if (!p) return;
    this.named(p);
    const left = p.waited ? WAIT_MS - p.waited.tick() : null;
    if (left !== null && left <= 0) return this.through(p);
    pauseVideos();
    this.cover.show(p.title ?? "", left);
  }

  /** A key while the cover's up: the cover's, never the page's. */
  /** This copy has stopped: its cover comes off the page (else a newer copy's sits over a dead one). */
  remove(): void {
    this.cover.remove();
  }

  key(e: KeyboardEvent): void {
    const what = KEYS[e.key];
    if (!this.cover.up() || !what || !plainKey(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this[what]();
  }
}

/** The pre-flight on this page, for as long as `every` runs and `signal` hasn't aborted; `tell`
 *  reaches the service worker. */
export function preflight(
  tell: (msg: object) => Promise<unknown>,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const pf = new PreFlight(tell);
  signal.addEventListener("abort", () => {
    pf.remove();
  });
  every(250, () => {
    pf.tick();
  });
  addEventListener(
    "keydown",
    (e) => {
      pf.key(e);
    },
    { capture: true, signal },
  );
}
