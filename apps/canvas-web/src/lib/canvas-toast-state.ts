export type InvocationSource = "shortcut" | "palette" | "menu" | "toolbar";

export type ActionToastTone = "neutral" | "blocked";

export interface ActionToast {
  copy_id: string;
  variant: string | null;
  fallback: string;
  tone: ActionToastTone;
}

export interface ActionOutcome {
  effect: string;
  handled: boolean;
  prefs_changed: boolean;
  toast: ActionToast | null;
}

export interface ActionToastPayload {
  copy_id: string;
  variant?: string | null | undefined;
  fallback: string;
  tone?: ActionToastTone | undefined;
  params?: Record<string, string | number> | undefined;
}

export interface ActiveCanvasToast {
  readonly id: number;
  readonly copy_id: string;
  readonly variant: string | null;
  readonly fallback: string;
  readonly tone: ActionToastTone;
  readonly params: Record<string, string | number> | undefined;
}

export interface ToastClock {
  setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimeout: (handle: ReturnType<typeof setTimeout>) => void;
}

const DEFAULT_CLOCK: ToastClock = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle),
};

export const DEFAULT_TOAST_DURATION_MS = 2_000;

type ToastListener = (active: ActiveCanvasToast | null) => void;

export interface ToastControllerOptions {
  durationMs?: number;
  clock?: ToastClock;
}

/**
 * Single-slot bottom-center canvas toast coordinator:
 * - New toasts immediately replace the previous toast (never stacked).
 * - Auto-dismisses after ~2.0s and cleanly cancels any prior pending timer.
 */
export class CanvasToastController {
  private readonly defaultDurationMs: number;
  private readonly clock: ToastClock;
  private active: ActiveCanvasToast | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextId = 1;
  private readonly listeners = new Set<ToastListener>();

  constructor(options: ToastControllerOptions = {}) {
    this.defaultDurationMs = options.durationMs ?? DEFAULT_TOAST_DURATION_MS;
    this.clock = options.clock ?? DEFAULT_CLOCK;
  }

  getActive(): ActiveCanvasToast | null {
    return this.active;
  }

  subscribe(listener: ToastListener): () => void {
    this.listeners.add(listener);
    listener(this.active);
    return () => {
      this.listeners.delete(listener);
    };
  }

  show(payload: ActionToastPayload, durationMs = this.defaultDurationMs): ActiveCanvasToast {
    this.clearTimer();
    const id = this.nextId++;
    const next: ActiveCanvasToast = {
      id,
      copy_id: payload.copy_id,
      variant: payload.variant ?? null,
      fallback: payload.fallback,
      tone: payload.tone ?? "neutral",
      params: payload.params,
    };
    this.active = next;
    this.notify();
    if (durationMs > 0) {
      this.timer = this.clock.setTimeout(() => {
        this.timer = null;
        if (this.active?.id === id) {
          this.active = null;
          this.notify();
        }
      }, durationMs);
    }
    return next;
  }

  dismiss(id?: number): void {
    if (id !== undefined && this.active?.id !== id) return;
    this.clearTimer();
    if (this.active === null) return;
    this.active = null;
    this.notify();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private notify(): void {
    for (const listener of this.listeners) {
      listener(this.active);
    }
  }
}

export const canvasToast = new CanvasToastController();

export function showCanvasToast(payload: ActionToastPayload, durationMs?: number): ActiveCanvasToast {
  return canvasToast.show(payload, durationMs);
}

export function dismissCanvasToast(id?: number): void {
  canvasToast.dismiss(id);
}

export function subscribeCanvasToast(listener: ToastListener): () => void {
  return canvasToast.subscribe(listener);
}
