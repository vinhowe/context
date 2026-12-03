export interface TooltipClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_CLOCK: TooltipClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

export interface TooltipGroupOptions {
  openDelayMs?: number;
  warmWindowMs?: number;
  clock?: TooltipClock;
}

type Listener = (activeId: string | null) => void;

/**
 * Coordinates FigJam/tldraw-style hover tooltip timing across sibling toolbar buttons:
 * - Cold hover waits ~180ms so brief pass-overs never flicker.
 * - Gliding across adjacent buttons within 350ms switches instantaneously (0ms).
 * - Guarantees at most one tooltip is visible at a time.
 */
export class TooltipGroupController {
  private readonly openDelayMs: number;
  private readonly warmWindowMs: number;
  private readonly clock: TooltipClock;
  private activeId: string | null = null;
  private pendingId: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private warmUntil = 0;
  private readonly listeners = new Set<Listener>();

  constructor(options: TooltipGroupOptions = {}) {
    this.openDelayMs = options.openDelayMs ?? 180;
    this.warmWindowMs = options.warmWindowMs ?? 350;
    this.clock = options.clock ?? DEFAULT_CLOCK;
  }

  getActiveId(): string | null {
    return this.activeId;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.activeId);
    return () => {
      this.listeners.delete(listener);
    };
  }

  enter(id: string): void {
    this.cancelPending();
    if (this.activeId === id) return;
    if (this.activeId !== null || this.clock.now() < this.warmUntil) {
      this.setActive(id);
      return;
    }
    this.pendingId = id;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      if (this.pendingId === id) {
        this.pendingId = null;
        this.setActive(id);
      }
    }, this.openDelayMs);
  }

  openImmediate(id: string): void {
    this.cancelPending();
    this.setActive(id);
  }

  leave(id: string): void {
    if (this.pendingId === id) {
      this.cancelPending();
    }
    if (this.activeId === id) {
      this.warmUntil = this.clock.now() + this.warmWindowMs;
      this.setActive(null);
    }
  }

  dismiss(id?: string): void {
    if (!id || this.pendingId === id) {
      this.cancelPending();
    }
    if (!id || this.activeId === id) {
      this.warmUntil = 0;
      this.setActive(null);
    }
  }

  private cancelPending(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingId = null;
  }

  private setActive(next: string | null): void {
    if (this.activeId === next) return;
    this.activeId = next;
    for (const listener of this.listeners) {
      listener(next);
    }
  }
}

export const tooltipGroup = new TooltipGroupController();

export interface TooltipAnchorRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
  readonly width: number;
}

export interface TooltipPlacementResult {
  readonly left: number;
  readonly top: number | null;
  readonly bottom: number | null;
  readonly caretLeft: number;
}

const TOOLTIP_GAP = 8;
const TOOLTIP_MARGIN = 8;

/** Compute viewport-clamped `position: fixed` coordinates so tooltips escape horizontal scroll containers. */
export function computeTooltipPlacement(args: {
  anchor: TooltipAnchorRect;
  tooltipWidth: number;
  viewportWidth: number;
  viewportHeight: number;
  side: "top" | "bottom";
  align: "center" | "start" | "end";
}): TooltipPlacementResult {
  const { anchor, tooltipWidth, viewportWidth, viewportHeight, side, align } = args;
  const anchorCenterX = anchor.left + anchor.width / 2;
  const idealLeft =
    align === "start" ? anchor.left : align === "end" ? anchor.right - tooltipWidth : anchorCenterX - tooltipWidth / 2;
  const maxLeft = Math.max(TOOLTIP_MARGIN, viewportWidth - tooltipWidth - TOOLTIP_MARGIN);
  const left = Math.min(Math.max(TOOLTIP_MARGIN, idealLeft), maxLeft);
  const caretLeft =
    tooltipWidth > 0
      ? Math.min(Math.max(8, anchorCenterX - left), Math.max(8, tooltipWidth - 8))
      : Math.max(8, anchorCenterX - left);
  if (side === "top") {
    return {
      left,
      top: null,
      bottom: Math.max(TOOLTIP_MARGIN, viewportHeight - anchor.top + TOOLTIP_GAP),
      caretLeft,
    };
  }
  return {
    left,
    top: Math.max(TOOLTIP_MARGIN, anchor.bottom + TOOLTIP_GAP),
    bottom: null,
    caretLeft,
  };
}

/** Resolve visible bounds of the enclosing `[data-canvas-root]` container (fallback to document viewport). */
export function resolveTooltipViewport(el: Element | null | undefined): { right: number; bottom: number } {
  const root = el?.closest("[data-canvas-root]");
  if (root) {
    const r = root.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return { right: r.right, bottom: r.bottom };
  }
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  return { right: docEl?.clientWidth ?? 0, bottom: docEl?.clientHeight ?? 0 };
}
