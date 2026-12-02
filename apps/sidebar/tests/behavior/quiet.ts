// Waiting for the page to be still, without sleeping. The clock is frozen, so timers and the
// page's own animation frames run only when the script moves the clock. What's left is what the
// browser does in a real frame, and a real frame is 16ms: too dear to wait for after every key.
// So ResizeObserver and IntersectionObserver are the page's own (observers.ts), reporting when
// asked; scroll events and :hover stay the browser's, and the page keeps each scroller's position
// at its last scroll event and where the mouse is, and waits for a real frame only while one of
// those is out of date (or a font is loading). Installed before the clock (so they have the real
// requestAnimationFrame), in the order of QUIET; like the stub, each by its source text.
import { OBSERVERS } from "./observers.ts";

declare global {
  interface Window {
    /** Resolves once a frame would change nothing, with how many real frames that took. */
    __quiet: () => Promise<number>;
    /** Quiet, the frozen clock moved on `ms`, quiet; how many real frames that took. */
    __settle: (ms: number) => Promise<number>;
    /** What's under the mouse shown as under it (:hover), as a frame would; real frames taken. */
    __hover: () => Promise<number>;
  }
}

/** Each scroller's position at its last scroll event, and where the mouse last moved to. */
function installScrolls(): void {
  const at = (el: Element) => `${String(el.scrollTop)} ${String(el.scrollLeft)}`;
  const scrolled = new Map<Element, string>();
  const onScroll = (e: Event) => {
    const el = e.target instanceof Document ? e.target.scrollingElement : e.target;
    if (el instanceof Element) scrolled.set(el, at(el));
  };
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("mousemove", (e) => (window.__still.mouse = { x: e.clientX, y: e.clientY }), {
    capture: true,
  });
  const scrollers = () => {
    const els = new Set(scrolled.keys());
    for (const el of document.querySelectorAll("main, .scroll-quiet, .cm-scroller")) els.add(el);
    if (document.scrollingElement) els.add(document.scrollingElement);
    return els;
  };
  window.__still.stale.push(() => [...scrollers()].some((el) => at(el) !== (scrolled.get(el) ?? "0 0")));
  window.__still.seen.push(() => {
    for (const el of scrollers()) scrolled.set(el, at(el));
  });
}

function installQuiet(): void {
  const raf = window.requestAnimationFrame.bind(window);
  const { resize, intersect, stale, seen, task } = window.__still;
  const frame = () => new Promise<void>((resolve) => raf(() => resolve())).then(task);
  const waiting = () => document.fonts.status === "loading" || stale.some((s) => s());
  /** Whether :hover isn't on what's under the mouse (the browser moves it in a frame). */
  const hoverOff = (): boolean => {
    const m = window.__still.mouse;
    return !!m && document.elementFromPoint(m.x, m.y) !== ([...document.querySelectorAll(":hover")].at(-1) ?? null);
  };
  window.__hover = async () => {
    let n = 0;
    for (; n < 3 && hoverOff(); n++) await frame();
    return n;
  };
  // As in a frame: scroll events, then sizes (each pass deeper than the last), then intersections.
  window.__quiet = async () => {
    let frames = 0;
    for (let n = 0; n < 50; n++) {
      const wait = waiting();
      if (wait) {
        await document.fonts.ready;
        await frame();
        if (frames++ > 0) for (const s of seen) s();
      }
      let told = false;
      for (let d = await resize(0); d < Infinity; d = await resize(d)) told = true;
      if (await intersect()) told = true;
      if (!wait && !told) break;
    }
    return frames;
  };
}

/** Quiet, the clock moved on `ms`, quiet again: in one call, not three. Playwright's own runFor
 *  also adds an init script each time (for reloads, and there are none here) and those pile up, so
 *  the clock it put in the page is moved directly. */
function installSettle(): void {
  interface Controller {
    runFor: (ms: number) => Promise<void>;
  }
  const isController = (c: unknown): c is Controller =>
    typeof c === "object" && c !== null && "runFor" in c && typeof c.runFor === "function";
  window.__settle = async (ms) => {
    const pw: unknown = Reflect.get(window, "__pwClock");
    const clock: unknown = typeof pw === "object" && pw !== null ? Reflect.get(pw, "controller") : undefined;
    if (!isController(clock)) throw new Error("no Playwright clock in the page (has its injected API changed?)");
    let n = await window.__quiet();
    await clock.runFor(ms);
    n += await window.__quiet();
    return n;
  };
}

/** Installed in this order. */
export const QUIET = [...OBSERVERS, installScrolls, installQuiet, installSettle];
