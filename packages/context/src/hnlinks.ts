// A pre-flight before following a link on Hacker News (the user: any link I click, out or in):
// the click doesn't go yet; the page is covered with what it leads to (pages it leads off to aren't
// ones this extension runs on, so the choice is made here). Stash (S) keeps it in Stash and you stay
// on HN; Now (N) is thirty seconds (counted while the page is in front: stopwatch.ts), then it
// opens, as it would have (a new tab, for ⌘-click or the middle button), kept in Scrolling, and
// five minutes on the sites begin (allowance.ts: a link to HN's own pages isn't another wait);
// Back (B, Esc) stays, keeping nothing. HN's own buttons (vote, hide, flag, favorite, reply,
// login) work as ever. Its pages have the off-ramp too, while there's no time left.
import { cover, KEYS, plainKey, WAIT_MS, type Cover } from "./cover";
import { Stopwatch } from "./stopwatch";
import type { Allowance } from "./allowance";

const HN = "news.ycombinator.com";
/** HN's own buttons: acting on a story or comment, or your account, not going anywhere to read. */
const BUTTONS = /^\/(vote|hide|un|flag|fave|reply|edit|delete|login|logout|x|submit|changepw|forgot)/;

interface Link {
  url: string;
  name: string;
  newTab: boolean;
  /** Now chosen: its wait, counting while the page is in front (null: not chosen yet). */
  waited: Stopwatch | null;
}

/** A link to look before following: not an HN button, not a place on this page. */
function worthAFlight(a: HTMLAnchorElement): URL | null {
  let u: URL;
  try {
    u = new URL(a.href);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (u.hostname === HN && (BUTTONS.test(u.pathname) || (u.pathname === location.pathname && u.hash))) return null;
  return u;
}

/** On HN, what a link to it is called: a story's comments by the story's title, a user by name. */
function hnName(u: URL): string | null {
  if (u.hostname !== HN) return null;
  const id = u.searchParams.get("id");
  const story = u.pathname === "/item" && id ? document.getElementById(id)?.querySelector(".titleline > a") : null;
  if (story?.textContent) return `${story.textContent} (Hacker News comments)`;
  return u.pathname === "/user" && id ? `${id} on Hacker News` : null;
}

/** What it leads to: HN's own name for it, else the link's words, else where it goes. */
function nameOf(a: HTMLAnchorElement, u: URL): string {
  return hnName(u) ?? (a.textContent.trim() || `${u.hostname}${u.pathname}`);
}

class LinkFlight {
  private link: Link | null = null;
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

  /** A click on a link: held, and the cover asks. True if it was one to hold. */
  clicked(e: MouseEvent): boolean {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!(a instanceof HTMLAnchorElement) || e.button > 1) return false;
    const u = worthAFlight(a);
    if (!u) return false;
    const newTab = e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1 || a.target === "_blank";
    this.link = { url: u.href, name: nameOf(a, u), newTab, waited: null };
    this.cover.show(this.link.name, null);
    return true;
  }

  stash(): void {
    const l = this.link;
    if (!l) return;
    void this.tell({ type: "stash", url: l.url, title: l.name, stay: true }).then((ok) => {
      if (ok === true) this.back();
      else this.cover.note("Couldn't stash it: is Context's side panel open?");
    });
  }

  now(): void {
    if (this.link?.waited === null) this.link.waited = new Stopwatch();
  }

  back(): void {
    this.link = null;
    this.cover.hide();
  }

  /** A quarter second on: Now's wait, then the link, as it would have opened. */
  tick(): void {
    const l = this.link;
    if (!l?.waited) return;
    const left = WAIT_MS - l.waited.tick();
    if (left > 0) {
      this.cover.show(l.name, left);
      return;
    }
    this.back();
    void this.tell({ type: "saw", url: l.url, title: l.name });
    void this.allowed.grant().then(() => {
      if (l.newTab) void this.tell({ type: "open tab", url: l.url });
      else location.assign(l.url);
    });
  }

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

/** On Hacker News: a pre-flight before every link followed (while it's gated, time left or not),
 *  for as long as `every` runs and `signal` hasn't aborted. */
export function hnLinks(
  tell: (msg: object) => Promise<unknown>,
  allowed: Allowance,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  const flight = new LinkFlight(tell, allowed);
  signal.addEventListener("abort", () => {
    flight.remove();
  });
  const hold = (e: MouseEvent): void => {
    if (!allowed.gated || !flight.clicked(e)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  addEventListener("click", hold, { capture: true, signal });
  addEventListener("auxclick", hold, { capture: true, signal });
  addEventListener("keydown", (e) => flight.key(e), { capture: true, signal });
  every(250, () => {
    flight.tick();
  });
}
