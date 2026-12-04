// Pre-flight cover before following any story/comment/external link on Hacker News.
import type { Allowance } from "./allowance";
import { cover, WAIT_MS, wireCover, type Cover } from "./cover";
import { Stopwatch } from "./stopwatch";

const HN = "news.ycombinator.com";
const BUTTONS = /^\/(vote|hide|un|flag|fave|reply|edit|delete|login|logout|x|submit|changepw|forgot)/;

interface Link {
  url: string;
  name: string;
  newTab: boolean;
  waited: Stopwatch | null;
}

function worthAFlight(a: HTMLAnchorElement): URL | null {
  try {
    const u = new URL(a.href);
    if (!/^https?:$/.test(u.protocol)) return null;
    if (u.hostname === HN && (BUTTONS.test(u.pathname) || (u.pathname === location.pathname && u.hash))) return null;
    return u;
  } catch {
    return null;
  }
}

function nameOf(a: HTMLAnchorElement, u: URL): string {
  if (u.hostname === HN) {
    const id = u.searchParams.get("id");
    const story = u.pathname === "/item" && id ? document.getElementById(id)?.querySelector(".titleline > a") : null;
    if (story?.textContent) return `${story.textContent} (Hacker News comments)`;
    if (u.pathname === "/user" && id) return `${id} on Hacker News`;
  }
  return a.textContent.trim() || `${u.hostname}${u.pathname}`;
}

export function hnLinks(
  tell: (msg: object) => Promise<unknown>,
  allowed: Allowance,
  every: (ms: number, fn: () => void) => void,
  signal: AbortSignal,
): void {
  let link: Link | null = null;

  const actions = {
    stash: () => {
      if (!link) return;
      void tell({ type: "stash", url: link.url, title: link.name, stay: true }).then((ok) => {
        if (ok === true) actions.back();
        else cov.note("Couldn't stash it: is the hub reachable?");
      });
    },
    now: () => {
      if (link) link.waited ??= new Stopwatch();
    },
    back: () => {
      link = null;
      cov.hide();
    },
  };

  const cov: Cover = cover(actions.stash, actions.now, actions.back);
  wireCover(cov, actions, signal);

  const hold = (e: MouseEvent): void => {
    if (!allowed.gated || e.button > 1) return;
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (!(a instanceof HTMLAnchorElement)) return;
    const u = worthAFlight(a);
    if (!u) return;
    const newTab = e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1 || a.target === "_blank";
    link = { url: u.href, name: nameOf(a, u), newTab, waited: null };
    cov.show(link.name, null);
    e.preventDefault();
    e.stopImmediatePropagation();
  };

  addEventListener("click", hold, { capture: true, signal });
  addEventListener("auxclick", hold, { capture: true, signal });
  every(250, () => {
    if (!link?.waited) return;
    const left = WAIT_MS - link.waited.tick();
    if (left > 0) return cov.show(link.name, left);
    const done = link;
    actions.back();
    void tell({ type: "saw", url: done.url, title: done.name });
    void allowed.grant().then(() => {
      if (done.newTab) void tell({ type: "open tab", url: done.url });
      else location.assign(done.url);
    });
  });
}
