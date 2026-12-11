// Pre-flight cover before a video or post (pages.ts): pauses media, shows title, offers Stash (S),
// Now after 30s (N), or Back (B/Esc). Going through keeps it in Scrolling and grants 5 minutes.
import type { Allowance } from "./allowance";
import { cover, WAIT_MS, wireCover, type Cover } from "./cover";
import { keptTitle, keptUrl, pageName } from "./pages";
import { Stopwatch } from "./stopwatch";

const NAME_MS = 3000;

interface Said {
  description?: string;
  image?: string;
}

const metaContent = (k: string): string | undefined =>
  document.querySelector(`meta[property="${k}"],meta[name="${k}"]`)?.getAttribute("content") ?? undefined;

const postRoot = (): Element | null =>
  document.querySelector('[role="dialog"] article') ?? document.querySelector("article");

function saidOn(url: string): Said {
  if (url.startsWith("https://x.com/")) {
    const p = postRoot();
    const words = p?.querySelector('[data-testid="tweetText"]')?.textContent ?? metaContent("og:description");
    const image = p?.querySelector<HTMLImageElement>('img[src*="pbs.twimg.com/media"]')?.src ?? metaContent("og:image");
    return { ...(words ? { description: words } : {}), ...(image ? { image } : {}) };
  }
  if (url.startsWith("https://www.instagram.com/")) {
    const p = postRoot();
    const words = p?.querySelector("h1")?.textContent ?? metaContent("og:description");
    const pic = [...(p?.querySelectorAll<HTMLImageElement>("img") ?? [])].find((i) => i.naturalWidth >= 300);
    const image = pic?.currentSrc ?? metaContent("og:image");
    return { ...(words ? { description: words } : {}), ...(image ? { image } : {}) };
  }
  return {};
}

function cameFromHere(): boolean {
  const nav = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  return (nav?.currentEntry?.index ?? 0) > 0;
}

const pauseAll = (): void => {
  for (const m of document.querySelectorAll<HTMLMediaElement>("video, audio")) if (!m.paused) m.pause();
};

interface Page {
  url: string;
  href: string;
  moved: boolean;
  title: string | null;
  oldTitle: string;
  waited: Stopwatch | null;
  stashing: number | null;
}

class PreFlight {
  private was = "";
  private page: Page | null = null;
  private first = true;
  readonly cov: Cover;

  constructor(
    private readonly tell: (msg: object) => Promise<unknown>,
    private readonly allowed: Allowance,
    signal: AbortSignal,
  ) {
    const actions = { stash: () => this.stash(), now: () => this.now(), back: () => this.back() };
    this.cov = cover(actions.stash, actions.now, actions.back);
    wireCover(this.cov, actions, signal);
  }

  private stashed(p: Page): void {
    p.stashing = null;
    void this.tell({ type: "stash", url: p.url, title: p.title ?? pageName(p.url), said: saidOn(p.url) }).then((ok) => {
      if (ok !== true) this.cov.note("Couldn't stash it: is the hub reachable?");
    });
  }

  private stash(): void {
    if (!this.page) return;
    if (this.page.title) this.stashed(this.page);
    else this.page.stashing ??= Date.now();
  }

  private now(): void {
    if (this.page) this.page.waited ??= new Stopwatch();
  }

  private back(): void {
    this.page = null;
    if (cameFromHere()) history.back();
    else void this.tell({ type: "close tab" });
  }

  private arrived(): void {
    this.was = location.href;
    const url = keptUrl(this.was);
    if (url && this.page && this.cov.up()) {
      this.page.moved = true;
      return;
    }
    const oldTitle = this.first ? "" : document.title;
    this.page =
      url !== null && !this.allowed.free()
        ? { url, href: this.was, moved: false, title: null, oldTitle, waited: null, stashing: null }
        : null;
    if (!this.page) this.cov.hide();
  }

  private through(p: Page): void {
    this.cov.hide();
    void this.tell({ type: "saw", url: p.url, title: p.title ?? pageName(p.url), said: saidOn(p.url) });
    this.page = null;
    void this.allowed.grant().then(() => {
      if (p.moved) location.assign(p.href);
    });
  }

  private named(p: Page): void {
    if (document.title !== p.oldTitle && !p.moved) p.title = keptTitle(document.title) ?? p.title;
    if (p.stashing !== null && (p.title || Date.now() - p.stashing > NAME_MS)) this.stashed(p);
  }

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
    this.cov.show(p.title ?? "", left);
  }
}

export function preflight(
  tell: (msg: object) => Promise<unknown>,
  allowed: Allowance,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const pf = new PreFlight(tell, allowed, signal);
  every(250, () => pf.tick());
  document.addEventListener(
    "play",
    (e) => {
      if (pf.cov.up() && e.target instanceof HTMLMediaElement) e.target.pause();
    },
    { capture: true, signal },
  );
}
