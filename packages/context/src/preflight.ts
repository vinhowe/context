// A pre-flight before a video or a post (pages.ts says which pages): the page covered as it opens,
// any video paused underneath, its title, and a choice. Stash (S) keeps it in Stash for later and
// closes the tab; Now (N) is ten seconds' wait, then the page, and it's kept in Scrolling as one you
// looked at; Back (B, Esc) goes back where you came from, keeping nothing (with nowhere to go back
// to, a post opened in a tab of its own, the tab closes). These sites change pages without loading
// one, so the address is looked at every quarter second; a new page's title comes a moment after
// its address.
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
}

/** The pre-flight on this page, for as long as `every` runs and `signal` hasn't aborted; `tell`
 *  reaches the service worker. */
export function preflight(
  tell: (msg: object) => Promise<unknown>,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  let was = "";
  let page: Page | null = null;
  let first = true;
  const stash = (): void => {
    if (!page) return;
    const { url, title } = page;
    void tell({ type: "stash", url, title: title ?? url }).then((ok) => {
      if (ok !== true) c.note("Couldn't stash it: is Context's side panel open?");
    });
  };
  const now = (): void => {
    if (page?.until === null) page.until = Date.now() + WAIT_MS;
  };
  /** Back where you came from on the site, keeping nothing; come from somewhere else (a new tab,
   *  another site), the tab closes. */
  const back = (): void => {
    if (cameFromHere()) history.back();
    else void tell({ type: "close tab" });
  };
  const c = cover(stash, now, back);
  /** A new address: a page for a pre-flight, or not. */
  const arrived = (): void => {
    was = location.href;
    const url = keptUrl(was);
    page = url ? { url, title: null, oldTitle: first ? "" : document.title, until: null } : null;
    if (!page) c.hide();
  };
  /** Through: the page shows, kept in Scrolling as one you looked at. */
  const through = (p: Page): void => {
    c.hide();
    void tell({ type: "saw", url: p.url, title: p.title ?? p.url });
    page = null;
  };
  every(250, () => {
    if (location.href !== was) arrived();
    first = false;
    if (!page) return;
    if (document.title !== page.oldTitle) page.title = keptTitle(document.title) ?? page.title;
    if (page.until !== null && Date.now() >= page.until) return through(page);
    pauseVideos();
    c.show(page.title ?? "", page.until === null ? null : page.until - Date.now());
  });
  addEventListener(
    "keydown",
    (e) => {
      if (!c.up()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "s" || e.key === "S") stash();
      if (e.key === "n" || e.key === "N") now();
      if (e.key === "b" || e.key === "B" || e.key === "Escape") back();
    },
    { capture: true, signal },
  );
}
