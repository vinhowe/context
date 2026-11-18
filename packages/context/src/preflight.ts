// A pre-flight before a video or a post (pages.ts says which pages): the page covered as it opens,
// anything playing underneath paused, its title, and a choice. Stash (S) keeps it in Stash for
// later and closes the tab; Now (N) is thirty seconds' wait (while the page is in front:
// stopwatch.ts), then the page, and it's kept in Scrolling as one you looked at; Back (B, Esc) goes
// back where you came from, keeping nothing (with nowhere to go back to, a post opened in a tab of
// its own, the tab closes). Going through buys five minutes on these sites (allowance.ts): until
// they're spent, a page opens as ever, and a page open when they run out isn't covered (the user:
// it interferes with videos), the next one is. A page that moves on by itself under the cover (a
// story going to the next) is gone back to when the wait is over (the user: it played on in the
// background, and had to be started again). These sites change pages without loading one, so the
// address is looked at every quarter second; a new page's title comes a moment after its address.
import { cover, KEYS, plainKey, WAIT_MS, type Cover } from "./cover";
import { Stopwatch } from "./stopwatch";
import type { Allowance } from "./allowance";
import { pageName } from "./pagename";
import { keptTitle, keptUrl, openForNow } from "./pages";
import { saidOn } from "./said";

/** An earlier page on this site in the tab's history (the Navigation API lists only this site's;
 *  the DOM typings don't have it yet, hence asking what's there). */
function cameFromHere(): boolean {
  const nav = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  return (nav?.currentEntry?.index ?? 0) > 0;
}

const pauseAll = (): void => {
  for (const m of document.querySelectorAll<HTMLMediaElement>("video, audio")) if (!m.paused) m.pause();
};

interface Page {
  url: string;
  /** Where it was when it was covered, to come back to if it moves on by itself. */
  href: string;
  /** Moved on by itself under the cover. */
  moved: boolean;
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

  constructor(
    private readonly tell: (msg: object) => Promise<unknown>,
    private readonly allowed: Allowance,
  ) {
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
    this.page = null;
    if (cameFromHere()) history.back();
    else void this.tell({ type: "close tab" });
  }

  /** A new address: a page for a pre-flight, or not (time left, or none). One under the cover
   *  already, moved on by itself, stays as it was. */
  private arrived(): void {
    this.was = location.href;
    const url = openForNow(this.was) ? null : keptUrl(this.was);
    if (url && this.page && this.cover.up()) {
      this.page.moved = true;
      return;
    }
    const oldTitle = this.first ? "" : document.title;
    const covered = url !== null && !this.allowed.free();
    this.page = covered
      ? { url, href: this.was, moved: false, title: null, oldTitle, waited: null, stashing: null }
      : null;
    if (!this.page) this.cover.hide();
  }

  /** Through: the page shows (where it was, if it moved on), kept in Scrolling as one you looked
   *  at, and five minutes begin. */
  private through(p: Page): void {
    this.cover.hide();
    void this.tell({ type: "saw", url: p.url, title: p.title ?? pageName(p.url), said: saidOn(p.url) });
    this.page = null;
    void this.allowed.grant().then(() => {
      if (p.moved) location.assign(p.href);
    });
  }

  /** The page's name, once it says it; a stash waiting for it goes, with it or (waited long
   *  enough) without. */
  private named(p: Page): void {
    if (document.title !== p.oldTitle && !p.moved) p.title = keptTitle(document.title) ?? p.title;
    if (p.stashing !== null && (p.title || Date.now() - p.stashing > NAME_MS)) this.stashed(p);
  }

  /** A quarter second on: the address, the title, a stash waiting for it, Now's wait. */
  tick(): void {
    if (!this.allowed.ready) return;
    if (location.href !== this.was) this.arrived();
    this.first = false;
    const p = this.page;
    if (!p) return;
    this.named(p);
    const left = p.waited ? WAIT_MS - p.waited.tick() : null;
    if (left !== null && left <= 0) return this.through(p);
    pauseAll();
    this.cover.show(p.title ?? "", left);
  }

  /** This copy has stopped: its cover comes off the page (else a newer copy's sits over a dead one). */
  remove(): void {
    this.cover.remove();
  }

  /** Something starting to play: under the cover, paused at once (not a quarter second later). */
  played(e: Event): void {
    if (this.cover.up() && e.target instanceof HTMLMediaElement) e.target.pause();
  }

  /** A key while the cover's up: the cover's, never the page's. */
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
  allowed: Allowance,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const pf = new PreFlight(tell, allowed);
  signal.addEventListener("abort", () => {
    pf.remove();
  });
  every(250, () => {
    pf.tick();
  });
  document.addEventListener(
    "play",
    (e) => {
      pf.played(e);
    },
    { capture: true, signal },
  );
  addEventListener(
    "keydown",
    (e) => {
      pf.key(e);
    },
    { capture: true, signal },
  );
}
