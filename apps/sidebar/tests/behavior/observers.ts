// The page's own ResizeObserver and IntersectionObserver, for quiet.ts: like the clock, they report
// when the page is asked to be quiet, as a frame would, and never on the browser's own time.
// Nothing in the renderer reads a resize entry (each measures the element itself), and CodeMirror
// reads only whether an intersection's ratio is above 0. Installed by source text, like the stub,
// sharing only window.__still.

interface Box {
  inlineSize: number;
  blockSize: number;
}

interface Still {
  /** An element's size in the box observed: its content box, or with `border` its border box. */
  size: (el: Element, border: boolean) => Box;
  /** A task: whatever the page queued up to here (its microtasks, Svelte's updates) has run. */
  task: () => Promise<void>;
  /** One pass of resize reports for elements deeper than `below`; the shallowest reported. */
  resize: (below: number) => Promise<number>;
  /** How `el` meets its root (the viewport unless given), as an IntersectionObserver entry. */
  intersection: (el: Element, root: Element | null) => IntersectionObserverEntry;
  /** Report intersections as a frame would; whether anything was reported. */
  intersect: () => Promise<boolean>;
  /** Where the mouse last moved to, if it has. */
  mouse?: { x: number; y: number };
  /** Whether a real frame would deliver something (a scroll event). */
  stale: (() => boolean)[];
  /** After a frame: what it didn't deliver it never will, so take things as they are. */
  seen: (() => void)[];
}

declare global {
  interface Window {
    __still: Still;
  }
}

/** Sizes as a ResizeObserver sees them (the content box is the border box less borders, padding
 *  and scrollbars), and a task to let the page's own work run. */
function installSizes(): void {
  const size = (el: Element, border: boolean): Box => {
    const r = el.getBoundingClientRect();
    if (border || !(el instanceof HTMLElement)) return { inlineSize: r.width, blockSize: r.height };
    const s = getComputedStyle(el);
    const px = (...names: string[]) => names.reduce((n, k) => n + (parseFloat(s.getPropertyValue(k)) || 0), 0);
    const x = px("border-left-width", "border-right-width");
    const y = px("border-top-width", "border-bottom-width");
    const bar = {
      x: Math.max(0, el.offsetWidth - el.clientWidth - x),
      y: Math.max(0, el.offsetHeight - el.clientHeight - y),
    };
    return {
      inlineSize: Math.max(0, r.width - x - px("padding-left", "padding-right") - bar.x),
      blockSize: Math.max(0, r.height - y - px("padding-top", "padding-bottom") - bar.y),
    };
  };
  const channel = new MessageChannel();
  const queued: (() => void)[] = [];
  channel.port1.onmessage = () => queued.shift()?.();
  const task = () =>
    new Promise<void>((resolve) => {
      queued.push(resolve);
      channel.port2.postMessage(null);
    });
  const [nothing, never] = [() => Promise.resolve(Infinity), () => Promise.resolve(false)];
  const intersection = () => {
    throw new Error("installIntersection runs first");
  };
  window.__still = { size, task, resize: nothing, intersection, intersect: never, stale: [], seen: [] };
}

function installResize(): void {
  const { size, task } = window.__still;
  interface Watch {
    border: boolean;
    was: string;
  }
  const observers = new Set<{ cb: ResizeObserverCallback; o: ResizeObserver; els: Map<Element, Watch> }>();
  window.ResizeObserver = class {
    private readonly els = new Map<Element, Watch>();
    constructor(cb: ResizeObserverCallback) {
      observers.add({ cb, o: this, els: this.els });
    }
    observe(el: Element, options?: ResizeObserverOptions): void {
      this.els.set(el, { border: options?.box === "border-box", was: "0 0" }); // 0x0 isn't reported
    }
    unobserve(el: Element): void {
      this.els.delete(el);
    }
    disconnect(): void {
      this.els.clear();
    }
  };
  const key = (b: Box) => `${String(b.inlineSize)} ${String(b.blockSize)}`;
  const depth = (el: Element) => {
    let n = 0;
    for (let p: Node | null = el; p; p = p.parentNode) n++;
    return n;
  };
  const entry = (target: Element, box: Box): ResizeObserverEntry => {
    const rect = new DOMRectReadOnly(0, 0, box.inlineSize, box.blockSize);
    return { target, contentRect: rect, borderBoxSize: [box], contentBoxSize: [box], devicePixelContentBoxSize: [box] };
  };
  // One pass as the spec has it: every observer's changed elements deeper than `below` gathered,
  // then each observer told of its own, its microtasks run after.
  window.__still.resize = async (below) => {
    const due = [...observers].map((ob) => ({
      ob,
      els: [...ob.els].filter(([el, w]) => key(size(el, w.border)) !== w.was && depth(el) > below),
    }));
    let shallowest = Infinity;
    for (const { ob, els } of due.filter((d) => d.els.length)) {
      const entries = els.map(([el, w]) => {
        shallowest = Math.min(shallowest, depth(el));
        const box = size(el, w.border);
        w.was = key(box);
        return entry(el, box);
      });
      ob.cb(entries, ob.o);
      await task();
    }
    return shallowest;
  };
}

/** Where an element meets its root, clipped by the ancestors that clip their overflow: nowhere if
 *  it isn't laid out. */
function installIntersection(): void {
  const meet = (a: DOMRectReadOnly, b: DOMRectReadOnly): DOMRectReadOnly | null => {
    const left = Math.max(a.left, b.left);
    const top = Math.max(a.top, b.top);
    const right = Math.min(a.right, b.right);
    const bottom = Math.min(a.bottom, b.bottom);
    return right >= left && bottom >= top ? new DOMRectReadOnly(left, top, right - left, bottom - top) : null;
  };
  const inner = (el: Element) =>
    new DOMRectReadOnly(
      el.getBoundingClientRect().left + el.clientLeft,
      el.getBoundingClientRect().top + el.clientTop,
      el.clientWidth,
      el.clientHeight,
    );
  const meeting = (el: Element, root: Element | null): DOMRectReadOnly | null => {
    if (!el.isConnected || el.getClientRects().length === 0) return null;
    let at: DOMRectReadOnly | null = el.getBoundingClientRect();
    for (let p = el.parentElement; at && p && p !== root; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.overflowX !== "visible" || s.overflowY !== "visible") at = meet(at, inner(p));
    }
    const view = new DOMRectReadOnly(0, 0, document.documentElement.clientWidth, document.documentElement.clientHeight);
    return at && meet(at, root ? inner(root) : view);
  };
  window.__still.intersection = (target, root) => {
    const box = target.getBoundingClientRect();
    const at = meeting(target, root);
    const area = box.width * box.height;
    return {
      target,
      time: performance.now(),
      boundingClientRect: box,
      intersectionRect: at ?? new DOMRectReadOnly(),
      isIntersecting: !!at,
      intersectionRatio: !at ? 0 : area ? (at.width * at.height) / area : 1,
      rootBounds: root ? root.getBoundingClientRect() : null,
    };
  };
}

function installIntersect(): void {
  const { task, intersection } = window.__still;
  interface Ob {
    cb: IntersectionObserverCallback;
    o: IntersectionObserver;
    els: Map<Element, string>;
  }
  const observers = new Set<Ob>();
  window.IntersectionObserver = class {
    readonly root: Element | null;
    readonly rootMargin = "0px";
    readonly scrollMargin = "0px";
    readonly thresholds: readonly number[];
    private readonly els = new Map<Element, string>();
    constructor(cb: IntersectionObserverCallback, options: IntersectionObserverInit = {}) {
      if (options.rootMargin && !/^(0(px)?\s*)+$/.test(options.rootMargin)) throw new Error("rootMargin isn't faked");
      this.root = options.root instanceof Element ? options.root : null;
      const t = options.threshold ?? 0;
      this.thresholds = typeof t === "number" ? [t] : [...t].sort((a, b) => a - b);
      observers.add({ cb, o: this, els: this.els });
    }
    observe(el: Element): void {
      if (!this.els.has(el)) this.els.set(el, ""); // reported the first time, whatever it is
    }
    unobserve(el: Element): void {
      this.els.delete(el);
    }
    disconnect(): void {
      this.els.clear();
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  };
  const state = (e: IntersectionObserverEntry, thresholds: readonly number[]) =>
    `${String(e.isIntersecting)} ${String(thresholds.filter((t) => t <= e.intersectionRatio).length)}`;
  window.__still.intersect = async () => {
    let any = false;
    for (const ob of observers) {
      const entries = [...ob.els].flatMap(([el, was]) => {
        const e = intersection(el, ob.o.root instanceof Element ? ob.o.root : null);
        const now = state(e, ob.o.thresholds);
        ob.els.set(el, now);
        return now === was ? [] : [e];
      });
      if (!entries.length) continue;
      ob.cb(entries, ob.o);
      await task();
      any = true;
    }
    return any;
  };
}

/** Installed in this order. */
export const OBSERVERS = [installSizes, installResize, installIntersection, installIntersect];
