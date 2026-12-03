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
  readonly side: "top" | "bottom";
  readonly caretLeft: number;
}

const TOOLTIP_GAP = 8;
const TOOLTIP_MARGIN = 8;
const CARET_INSET = 10;

/** Resolve effective vertical side, flipping only when the preferred side overflows and the opposite fits better. */
function resolveVerticalSide(args: {
  preferred: "top" | "bottom";
  anchor: TooltipAnchorRect;
  tooltipHeight: number;
  viewportTop: number;
  viewportBottom: number;
}): "top" | "bottom" {
  const { preferred, anchor, tooltipHeight, viewportTop, viewportBottom } = args;
  if (tooltipHeight <= 0) return preferred;
  const spaceAbove = anchor.top - TOOLTIP_GAP - (viewportTop + TOOLTIP_MARGIN);
  const spaceBelow = viewportBottom - TOOLTIP_MARGIN - (anchor.bottom + TOOLTIP_GAP);
  if (preferred === "top" && spaceAbove < tooltipHeight && spaceBelow > spaceAbove) return "bottom";
  if (preferred === "bottom" && spaceBelow < tooltipHeight && spaceAbove > spaceBelow) return "top";
  return preferred;
}

/**
 * Single geometric source of truth for top-layer `position: fixed` tooltips:
 * - Smoothly clamps horizontal position inside viewport bounds (no harsh flip-inline jump).
 * - Flips vertical side when clipped and returns the resolved `side` so the caret always faces the anchor.
 * - Derives `caretLeft` directly from `anchorCenterX - left` so the caret never detaches from its trigger.
 */
export function computeTooltipPlacement(args: {
  anchor: TooltipAnchorRect;
  tooltipWidth: number;
  tooltipHeight?: number;
  viewportLeft?: number;
  viewportTop?: number;
  viewportWidth: number;
  viewportHeight: number;
  windowHeight?: number;
  side: "top" | "bottom";
  align: "center" | "start" | "end";
}): TooltipPlacementResult {
  const {
    anchor,
    tooltipWidth,
    tooltipHeight = 0,
    viewportLeft = 0,
    viewportTop = 0,
    viewportWidth,
    viewportHeight,
    windowHeight = viewportHeight,
    side,
    align,
  } = args;
  const anchorCenterX = anchor.left + anchor.width / 2;
  const idealLeft =
    align === "start" ? anchor.left : align === "end" ? anchor.right - tooltipWidth : anchorCenterX - tooltipWidth / 2;
  const minLeft = viewportLeft + TOOLTIP_MARGIN;
  const maxLeft = Math.max(minLeft, viewportWidth - tooltipWidth - TOOLTIP_MARGIN);
  const left = Math.min(Math.max(minLeft, idealLeft), maxLeft);
  const inset = tooltipWidth > 0 ? Math.min(CARET_INSET, tooltipWidth / 2) : CARET_INSET;
  const caretLeft =
    tooltipWidth > 0
      ? Math.min(Math.max(inset, anchorCenterX - left), Math.max(inset, tooltipWidth - inset))
      : Math.max(inset, anchorCenterX - left);
  const resolvedSide = resolveVerticalSide({
    preferred: side,
    anchor,
    tooltipHeight,
    viewportTop,
    viewportBottom: viewportHeight,
  });
  if (resolvedSide === "top") {
    return {
      left,
      top: null,
      bottom: Math.max(TOOLTIP_MARGIN, windowHeight - anchor.top + TOOLTIP_GAP),
      side: "top",
      caretLeft,
    };
  }
  return {
    left,
    top: Math.max(viewportTop + TOOLTIP_MARGIN, anchor.bottom + TOOLTIP_GAP),
    bottom: null,
    side: "bottom",
    caretLeft,
  };
}

/** Resolve visible bounds of the enclosing `[data-canvas-root]` container (fallback to document viewport). */
export function resolveTooltipViewport(el: Element | null | undefined): {
  left: number;
  top: number;
  right: number;
  bottom: number;
  windowHeight: number;
} {
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const windowWidth = docEl?.clientWidth ?? 0;
  const windowHeight = docEl?.clientHeight ?? 0;
  const root = el?.closest("[data-canvas-root]");
  if (root) {
    const r = root.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) {
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, windowHeight };
    }
  }
  return { left: 0, top: 0, right: windowWidth, bottom: windowHeight, windowHeight };
}
