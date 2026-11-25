// What the measurements install in the page (Playwright's addInitScript, by source text, so each
// function uses nothing from outside itself). installPerf times a key from its keydown to the
// frame after it's done: the next frame, or the first frame once a condition holds (its change
// showed, something appeared). It goes in before the app, so its keydown listener
// runs first. withLog makes the behavior stub's log the generated one, fetched as main's would be
// handed over.

/** What a measured key waits for before the frame that ends it. */
export type Until =
  | { kind: "frame" }
  /** Its change showed: the page changed after the keydown (a write is on screen in the frame
   *  that makes it, so this is when it's done; the speck is outside the body). */
  | { kind: "shown" }
  /** An element matching the selector exists (or, `gone`, no longer does). */
  | { kind: "sel"; sel: string; gone?: boolean }
  /** The nth keydown from now (keys sent back to back, as when one is held). */
  | { kind: "keys"; n: number };

interface PerfHooks {
  /** Time the next keydown (or a remote event, with `remote`) until `until`. */
  arm: (until: Until) => void;
  /** The armed measurement, in ms (NaN: it never finished). */
  result: () => Promise<number>;
  /** Push events as if from another device, timed to the frame the page shows them in (they reach
   *  the page through the hub and the store's leader, a few hops: not the next frame). */
  remote: (evs: unknown[]) => Promise<number>;
  /** Times from page start: the log handed over, the first row painted. */
  startup: { loaded?: number; painted?: number };
}

declare global {
  interface Window {
    __perf: PerfHooks;
    /** How many times the page has changed (watchChanges). */
    __perfChanges: number;
  }
}

/** Each change to the page counted (the speck is outside the body): what "shown" waits for. */
export function watchChanges(): void {
  window.__perfChanges = 0;
  addEventListener("DOMContentLoaded", () => {
    new MutationObserver(() => {
      window.__perfChanges++;
    }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

export function installPerf(): void {
  let armed: {
    until: Until;
    start?: number;
    seen: number;
    /** The page's changes when it was armed. */
    changes: number;
    done: Promise<number>;
    finish: (ms: number) => void;
  } | null = null;
  const holds = (u: Until, seen: number, changes: number): boolean => {
    if (u.kind === "shown") return window.__perfChanges > changes;
    if (u.kind === "sel") return !!document.querySelector(u.sel) !== !!u.gone;
    if (u.kind === "keys") return seen >= u.n;
    return true;
  };
  /** Each frame until it holds; then that frame's style and layout are worked out at once (what
   *  the browser would do next, before painting), and that's the time. Not the task after the
   *  frame: work the app puts off until after a frame is drawn could run first, and be counted. */
  const watch = (start: number, check: () => boolean, finish: (ms: number) => void): void => {
    const frame = () =>
      requestAnimationFrame(() => {
        if (performance.now() - start > 10_000) finish(NaN);
        else if (!check()) frame();
        else {
          document.body.getBoundingClientRect();
          finish(performance.now() - start);
        }
      });
    frame();
  };
  const arm = (until: Until): void => {
    let finish = (_ms: number): void => undefined;
    const done = new Promise<number>((resolve) => (finish = resolve));
    armed = { until, seen: 0, changes: 0, done, finish };
  };
  const nudge = () => window.dispatchEvent(new Event("perf-nudge"));
  addEventListener(
    "keydown",
    (e) => {
      const a = armed;
      if (!a) return;
      a.seen++;
      nudge();
      if (a.start !== undefined) return;
      const start = (a.start = e.timeStamp);
      a.changes = window.__perfChanges;
      watch(start, () => holds(a.until, a.seen, a.changes), a.finish);
    },
    true,
  );
  const remote = (evs: unknown[]): Promise<number> =>
    new Promise((resolve) => {
      const start = performance.now();
      nudge();
      const changes = window.__perfChanges;
      window.__test.emit("store:events", evs);
      watch(start, () => window.__perfChanges > changes, resolve);
    });
  window.__perf = { arm, result: () => armed?.done ?? Promise.resolve(NaN), remote, startup: {} };
}

/** When Today's first row is painted, the store open (from the page's start). */
export function watchStartup(): void {
  const frame = () =>
    requestAnimationFrame(() => {
      if (!document.querySelector("main [data-row]") || document.querySelector("[data-loading]")) return frame();
      document.body.getBoundingClientRect();
      window.__perf.startup.painted = performance.now();
    });
  frame();
}

/** A speck that changes with every timed key (on "perf-nudge"), so a frame is always drawn for
 *  it: a key that changes nothing would otherwise wait for the browser's next idle frame, and be
 *  timed by that. */
export function installSpeck(): void {
  const speck = document.createElement("div");
  speck.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;background:#808080;opacity:0.02";
  addEventListener("DOMContentLoaded", () => document.documentElement.append(speck));
  addEventListener("perf-nudge", () => (speck.style.width = speck.style.width === "1px" ? "2px" : "1px"));
}

/** The hub's log is the generated one (fetched before the page's store asks for it). */
export function withLog(): void {
  const test = window.__test;
  const get = new XMLHttpRequest();
  get.open("GET", "/perf-log.json", false); // (before the store opens: the hub hands it out then)
  get.send();
  const evs = JSON.parse(get.responseText) as typeof test.log;
  test.log.splice(0, test.log.length, ...evs);
  window.__perf.startup.loaded = performance.now();
}

/** The page's clock, `offset` ms from the real one, still running (Playwright's clock would stop
 *  frames too). performance.now() is left alone: it's what the timings use. */
export function shiftClock(offset: number): void {
  const Real = Date;
  class Shifted extends Real {
    constructor(...args: unknown[]) {
      if (args.length) super(...(args as [string]));
      else super(Real.now() + offset);
    }

    static override now(): number {
      return Real.now() + offset;
    }
  }
  window.Date = Shifted as DateConstructor;
}
