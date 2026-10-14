// A pre-flight before a video or a post (pages.ts says which pages): the page covered as it opens,
// any video paused underneath, its title, and a choice. Stash (S) keeps it in Stash for later and
// closes the tab; Now (N) is ten seconds' wait, then the page, and it's kept in Scrolling as one you
// looked at; Back (B, Esc) goes back where you came from, keeping nothing (with nowhere to go back
// to, a post opened in a tab of its own, the tab closes). These sites change pages without loading
// one, so the address is looked at every quarter second; a new page's title comes a moment after
// its address.
import { pageName } from "./pagename";
import { keptTitle, keptUrl } from "./pages";

const WAIT_MS = 10_000;

const CSS = `:host{all:initial}
.cover{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;
gap:16px;padding:24px;background:#fff;color:#18181b;font:500 15px/1.4 -apple-system,system-ui,sans-serif;text-align:center}
@media (prefers-color-scheme:dark){.cover{background:#000;color:#f4f4f5}}
.cover[hidden]{display:none}
.title{max-width:560px;font-size:17px;font-weight:600}
.row{display:flex;gap:10px}
button{font:600 14px/1 -apple-system,system-ui,sans-serif;padding:9px 16px;border-radius:8px;cursor:pointer;
border:1px solid currentColor;background:transparent;color:inherit}
button.first{background:currentColor}button.first span{color:#fff;mix-blend-mode:difference}
kbd{font:inherit;opacity:.6;margin-left:6px}
small{opacity:.6;font-size:12px}`;

interface Cover {
  show: (title: string, waiting: number | null) => void;
  hide: () => void;
  note: (words: string) => void;
  up: () => boolean;
}

function cover(onStash: () => void, onNow: () => void, onBack: () => void): Cover {
  const host = document.createElement("context-preflight");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const div = document.createElement("div");
  div.className = "cover";
  div.hidden = true;
  const title = document.createElement("div");
  title.className = "title";
  const stash = document.createElement("button");
  stash.className = "first";
  stash.innerHTML = "<span>Stash for later<kbd>S</kbd></span>";
  const now = document.createElement("button");
  const back = document.createElement("button");
  back.innerHTML = "<span>Back<kbd>B</kbd></span>";
  const hint = document.createElement("small");
  const row = document.createElement("div");
  row.className = "row";
  row.append(stash, now, back);
  div.append(title, row, hint);
  root.append(style, div);
  document.documentElement.append(host);
  stash.addEventListener("click", onStash);
  now.addEventListener("click", onNow);
  back.addEventListener("click", onBack);
  return {
    show: (t, waiting) => {
      div.hidden = false;
      title.textContent = t;
      now.disabled = waiting !== null;
      if (waiting === null) now.innerHTML = "<span>Now, after 10 seconds<kbd>N</kbd></span>";
      else now.textContent = `Now, in ${String(Math.ceil(waiting / 1000))}`;
    },
    hide: () => {
      div.hidden = true;
      hint.textContent = "";
    },
    note: (words) => {
      hint.textContent = words;
    },
    up: () => !div.hidden,
  };
}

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
  /** When Now lets it through (null: not chosen yet). */
  until: number | null;
  /** When Stash was chosen, if it's waiting for the page's name (null: not chosen). */
  stashing: number | null;
}

/** How long a stash waits for the page to say its name. */
const NAME_MS = 3000;

/** The keys the cover takes, and what each does. */
const KEYS: Partial<Record<string, "stash" | "now" | "back">> = {
  s: "stash",
  S: "stash",
  n: "now",
  N: "now",
  b: "back",
  B: "back",
  Escape: "back",
};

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
    void this.tell({ type: "stash", url: p.url, title: p.title ?? pageName(p.url) }).then((ok) => {
      if (ok !== true) this.cover.note("Couldn't stash it: is Context's side panel open?");
    });
  }

  stash(): void {
    if (!this.page) return;
    if (this.page.title) this.stashed(this.page);
    else this.page.stashing ??= Date.now();
  }

  now(): void {
    if (this.page?.until === null) this.page.until = Date.now() + WAIT_MS;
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
    this.page = url ? { url, title: null, oldTitle, until: null, stashing: null } : null;
    if (!this.page) this.cover.hide();
  }

  /** Through: the page shows, kept in Scrolling as one you looked at. */
  private through(p: Page): void {
    this.cover.hide();
    void this.tell({ type: "saw", url: p.url, title: p.title ?? pageName(p.url) });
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
    if (p.until !== null && Date.now() >= p.until) return this.through(p);
    pauseVideos();
    this.cover.show(p.title ?? "", p.until === null ? null : p.until - Date.now());
  }

  /** A key while the cover's up: the cover's, never the page's. */
  key(e: KeyboardEvent): void {
    if (!this.cover.up()) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const what = KEYS[e.key];
    if (what) this[what]();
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
