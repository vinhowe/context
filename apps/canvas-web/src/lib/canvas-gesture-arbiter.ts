export interface WindowGestureSession {
  readonly pointerId: number;
  onMove?: ((e: PointerEvent) => void) | undefined;
  onEnd?: ((e: PointerEvent) => void) | undefined;
  onCancel?: (() => void) | undefined;
}

export interface CanvasGestureArbiterTarget {
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, listener: EventListener, options?: EventListenerOptions | boolean): void;
}

export interface CanvasGestureArbiterOptions {
  onActiveChange?: ((active: boolean) => void) | undefined;
  target?: CanvasGestureArbiterTarget | undefined;
}

const GESTURE_ATTR = "data-canvas-gesture";

/**
 * Single host-level pointer gesture arbiter for `<canvas>` and embedded foreign surfaces (`<div drawable>`,
 * `<iframe>`, `LiveFrameOverlay`).
 *
 * Guarantees two invariants:
 * 1. Synchronous zero-frame shielding: sets `data-canvas-gesture="active"` on `[data-canvas-root]` the moment any
 *    canvas or handle-pill gesture starts so embedded webpages/widgets can never intercept pointer events mid-drag.
 * 2. Persistent window capture: handle/pill drags attach capture-phase `window` listeners keyed to `pointerId` and
 *    always terminate cleanly on `pointerup`, `pointercancel`, `blur`, or `dispose`, even if transient chrome unmounts.
 */
export class CanvasGestureArbiter {
  private readonly onActiveChange: ((active: boolean) => void) | undefined;
  private readonly target: CanvasGestureArbiterTarget | null;
  private rootEl: HTMLElement | null = null;
  private windowSession: WindowGestureSession | null = null;
  private readonly canvasPointers = new Set<number>();
  private active = false;
  private listening = false;

  constructor(opts?: CanvasGestureArbiterOptions) {
    this.onActiveChange = opts?.onActiveChange;
    this.target = opts?.target ?? (typeof window !== "undefined" ? window : null);
  }

  get isActive(): boolean {
    return this.active;
  }

  attachRoot(el: HTMLElement | null): void {
    if (this.rootEl === el) return;
    if (this.rootEl) this.rootEl.removeAttribute(GESTURE_ATTR);
    this.rootEl = el;
    this.syncRootAttr();
  }

  /** Start a persistent window-captured drag (e.g. widget grip pill) immune to chrome unmount or iframe stealing. */
  beginWindowGesture(session: WindowGestureSession): void {
    if (this.windowSession) {
      const prev = this.windowSession;
      this.windowSession = null;
      prev.onCancel?.();
    }
    this.windowSession = session;
    this.syncState();
  }

  /** Register an active pointer gesture owned by `<canvas>` (pan, drag, resize, rotate, marquee, ink). */
  beginCanvasPointer(pointerId: number): void {
    this.canvasPointers.add(pointerId);
    this.syncState();
  }

  /** Release a `<canvas>` pointer gesture for `pointerId`. */
  endCanvasPointer(pointerId: number): void {
    if (!this.canvasPointers.delete(pointerId)) return;
    this.syncState();
  }

  /** Cancel all active `<canvas>` pointer gestures (e.g. `pointercancel` or lost capture). */
  cancelCanvasPointers(): void {
    if (this.canvasPointers.size === 0) return;
    this.canvasPointers.clear();
    this.syncState();
  }

  /** Cancel any in-flight window drag and clear all active canvas pointers (board switch / blur / reset). */
  reset(): void {
    const session = this.windowSession;
    this.windowSession = null;
    this.canvasPointers.clear();
    this.syncState();
    session?.onCancel?.();
  }

  dispose(): void {
    this.reset();
    this.detachListeners();
    this.attachRoot(null);
  }

  private readonly handlePointerMove: EventListener = (ev): void => {
    const session = this.windowSession;
    const pe = ev as PointerEvent;
    if (!session || pe.pointerId !== session.pointerId) return;
    pe.stopPropagation();
    session.onMove?.(pe);
  };

  private readonly handlePointerUp: EventListener = (ev): void => {
    const pe = ev as PointerEvent;
    const session = this.windowSession;
    if (session && pe.pointerId === session.pointerId) {
      pe.stopPropagation();
      this.windowSession = null;
      this.syncState();
      session.onEnd?.(pe);
      return;
    }
    if (this.canvasPointers.delete(pe.pointerId)) this.syncState();
  };

  private readonly handlePointerCancel: EventListener = (ev): void => {
    const pe = ev as PointerEvent;
    const session = this.windowSession;
    if (session && pe.pointerId === session.pointerId) {
      this.windowSession = null;
      this.syncState();
      session.onCancel?.();
      return;
    }
    if (this.canvasPointers.delete(pe.pointerId)) this.syncState();
  };

  private readonly handleBlur: EventListener = (): void => {
    this.reset();
  };

  private syncState(): void {
    const next = this.windowSession !== null || this.canvasPointers.size > 0;
    if (next) this.attachListeners();
    else this.detachListeners();
    if (next === this.active) return;
    this.active = next;
    this.syncRootAttr();
    this.onActiveChange?.(next);
  }

  private syncRootAttr(): void {
    if (!this.rootEl) return;
    if (this.active) this.rootEl.setAttribute(GESTURE_ATTR, "active");
    else this.rootEl.removeAttribute(GESTURE_ATTR);
  }

  private attachListeners(): void {
    if (this.listening || !this.target) return;
    this.listening = true;
    this.target.addEventListener("pointermove", this.handlePointerMove, true);
    this.target.addEventListener("pointerup", this.handlePointerUp, true);
    this.target.addEventListener("pointercancel", this.handlePointerCancel, true);
    // invariant-ignore: no-raw-dom-focus-loss -- Window blur listener; mutates no Svelte state
    this.target.addEventListener("blur", this.handleBlur);
  }

  private detachListeners(): void {
    if (!this.listening || !this.target) return;
    this.listening = false;
    this.target.removeEventListener("pointermove", this.handlePointerMove, true);
    this.target.removeEventListener("pointerup", this.handlePointerUp, true);
    this.target.removeEventListener("pointercancel", this.handlePointerCancel, true);
    this.target.removeEventListener("blur", this.handleBlur);
  }
}
