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

export const canvasTooltipGroup = new TooltipGroupController();
