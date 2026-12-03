import { createCanvasRectCache } from "./canvas-perf.ts";
import type { CanvasSyncHandle } from "./sync.ts";

export interface ViewportPresenceTarget {
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions): void;
}

export interface ViewportPresenceOptions {
  getSync: () => CanvasSyncHandle | null;
  isActive?: (() => boolean) | undefined;
  win?: ViewportPresenceTarget | undefined;
  docEl?: ViewportPresenceTarget | undefined;
}

export interface ViewportPresenceTracker {
  reportEmbeddedPoint(screenX: number, screenY: number): void;
  dispose(): void;
}

interface ClosestCapable {
  closest(selector: string): unknown;
}

interface ViewportBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

function isChromeTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== "object") return false;
  const candidate = target as Partial<ClosestCapable>;
  return typeof candidate.closest === "function" && candidate.closest("[data-canvas-chrome]") !== null;
}

function isInsideRoot(root: Pick<Element, "contains"> | null, target: EventTarget | null): boolean {
  if (root === null || target === null || typeof target !== "object") return true;
  if (typeof root.contains !== "function") return true;
  try {
    return root.contains(target as Node);
  } catch {
    return true;
  }
}

function isPointInsideRect(x: number, y: number, rect: { width: number; height: number }): boolean {
  return Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= rect.width && y <= rect.height;
}

function createBoundsReader(
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  useWindowCache: boolean,
): { read(): ViewportBounds; dispose(): void } {
  if (useWindowCache && typeof window !== "undefined") {
    const originCache = createCanvasRectCache(canvas, signal);
    return {
      read(): ViewportBounds {
        const origin = originCache.read();
        return { left: origin.left, top: origin.top, width: canvas.clientWidth, height: canvas.clientHeight };
      },
      dispose: () => originCache.dispose(),
    };
  }
  return {
    read(): ViewportBounds {
      const r = canvas.getBoundingClientRect();
      return { left: r.left, top: r.top, width: r.width, height: r.height };
    },
    dispose: () => undefined,
  };
}

function resolveCanvasRoot(canvas: HTMLCanvasElement): Pick<Element, "contains"> | null {
  return typeof canvas.closest === "function" ? (canvas.closest("[data-canvas-root]") ?? canvas) : canvas;
}

function resolvePresenceTargets(opts: ViewportPresenceOptions): {
  win: ViewportPresenceTarget | null;
  docEl: ViewportPresenceTarget | null;
} {
  return {
    win: opts.win ?? (typeof window !== "undefined" ? window : null),
    docEl: opts.docEl ?? (typeof document !== "undefined" ? document.documentElement : null),
  };
}

/**
 * Viewport-level capture observer for local cursor presence across the canvas, Live App Frame
 * overlays, card editors, and embedded widgets without coupling visibility to `<canvas>` `pointerleave`.
 */
export function attachViewportPresenceTracker(
  canvas: HTMLCanvasElement,
  opts: ViewportPresenceOptions,
): ViewportPresenceTracker {
  const ac = new AbortController();
  const { signal } = ac;
  const bounds = createBoundsReader(canvas, signal, opts.win === undefined);
  const root = resolveCanvasRoot(canvas);
  const { win, docEl } = resolvePresenceTargets(opts);
  let visible = false;

  const clear = (force = false): void => {
    if (!visible && !force) return;
    visible = false;
    opts.getSync()?.sendPresence(0, 0, false, force);
  };

  const emitPoint = (x: number, y: number, force = false): void => {
    const isActive = opts.isActive ? opts.isActive() : true;
    const rect = bounds.read();
    if (!isActive || !isPointInsideRect(x, y, rect)) {
      clear();
      return;
    }
    visible = true;
    opts.getSync()?.sendPresence(x, y, true, force);
  };

  const handleWindowPointer = (ev: Event, force: boolean): void => {
    const e = ev as PointerEvent;
    if (!isInsideRoot(root, e.target) || isChromeTarget(e.target)) {
      clear();
      return;
    }
    const rect = bounds.read();
    emitPoint(e.clientX - rect.left, e.clientY - rect.top, force);
  };

  win?.addEventListener("pointermove", (e) => handleWindowPointer(e, false), { capture: true, passive: true, signal });
  win?.addEventListener("pointerdown", (e) => handleWindowPointer(e, true), { capture: true, passive: true, signal });
  docEl?.addEventListener("pointerleave", () => clear(), { passive: true, signal });
  win?.addEventListener("blur", () => clear(), { passive: true, signal });

  return {
    reportEmbeddedPoint: (screenX, screenY) => emitPoint(screenX, screenY, false),
    dispose: () => {
      ac.abort();
      bounds.dispose();
    },
  };
}
