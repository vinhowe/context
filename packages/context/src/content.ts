// Runs on the watched sites (sites.ts; the manifest matches the same): it's all covered until
// Context's side panel is open (gate.ts), but on a site let through for now (pages.ts); a video or
// a post has a pre-flight: stash it for later, or wait thirty seconds (preflight.ts), as does every
// link followed from Hacker News (hnlinks.ts); and the site's other pages are covered with "this
// or that?" from the reading list, the way off it (offramp.ts). A wait, either one, buys five
// minutes on the site (allowance.ts). (Time on the sites isn't recorded: looks went with
// vocabulary 2, apps/sidebar/docs/vocabulary.md.)
// Once the extension is reloaded or updated, a page that was already open can't reach it any more:
// it stops, quietly (the page's next load runs the new one).
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import { hnLinks } from "./hnlinks";
import { offramp } from "./offramp";
import { preflight } from "./preflight";
import { appOf } from "./sites";
import { gate } from "./gate";
import { openForNow } from "./pages";
import { Allowance } from "./allowance";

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

const app = appOf(location.hostname);
if (app) watch(app);
