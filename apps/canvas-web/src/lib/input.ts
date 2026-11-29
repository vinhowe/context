// Figma-grade Web platform input adapter:
// - Direct 1:1 trackpad pinch zoom + smooth exponential zoom spring for mouse-wheel ticks
// - Unified multi-touch 2-finger pan + midpoint pinch-zoom (iOS Safari / touchscreens)
// - Safari native gesturestart/gesturechange pinch handling for desktop trackpads
// - Unified pointer forwarding (getCoalescedEvents) straight into Rust's tool router
// - Delegates keyboard chords & spring-loaded holds to the central Rust Keymap

import { MultiTouchTracker } from "#lib/touch-gesture";

export type ToolMode = "select" | "hand" | "text" | "ink" | "eraser" | "lasso" | "section" | "connector";

export interface RawKeyEvent {
  key: string;
  code: string;
  mods: number;
  nowMs: number;
}

export interface PointerDownArgs {
  x: number;
  y: number;
  ts: number;
  pressure: number;
  mods: number;
  forcePan: boolean;
}

interface InputCallbacks {
  onPan: (dx: number, dy: number) => void;
  onZoom: (anchorX: number, anchorY: number, factor: number) => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onPointerDown: (ev: PointerDownArgs) => void;
  onPointerMoveBatch: (packed: Float64Array, mods: number) => void;
  onPointerUp: (x: number, y: number, ts: number, pressure: number) => void;
  onPointerCancel: () => void;
  onResetModifiers: () => void;
  onHover: (x: number, y: number) => void;
  onHoverEnd: () => void;
  onScheduleFrame?: (() => void) | undefined;
}

interface SafariGestureEvent extends UIEvent {
  scale: number;
  clientX: number;
  clientY: number;
}

const TRACKPAD_PINCH_GAIN = 0.0125;
const MOUSE_WHEEL_STEP_GAIN = 0.0028;
const ZOOM_SPRING_TAU_MS = 52;
const MIN_LOG_ZOOM_EPS = 0.0005;

function normalizeWheelDelta(e: WheelEvent): { dx: number; dy: number } {
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
  return { dx: e.deltaX * scale, dy: e.deltaY * scale };
}

function isDiscreteMouseWheel(e: WheelEvent, dy: number): boolean {
  return e.deltaMode !== 0 || (Math.abs(dy) >= 48 && Number.isInteger(dy));
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  );
}

function isUiTabTarget(e: KeyboardEvent): boolean {
  if (e.code !== "Tab" || !(e.target instanceof HTMLElement)) return false;
  return e.target.tagName === "BUTTON" || e.target.closest('[role="dialog"], [role="menu"]') !== null;
}

function shouldIgnoreKeyDown(e: KeyboardEvent, mods: number): boolean {
  const isPaletteToggle = (mods & 1) !== 0 && (e.key.toLowerCase() === "k" || e.key === "/");
  if ((isTypingTarget(e.target) && !isPaletteToggle) || isUiTabTarget(e)) return true;
  return e.repeat && (mods & 1) === 0 && e.code !== "BracketLeft" && e.code !== "BracketRight";
}

function encodeMods(e: KeyboardEvent | PointerEvent): number {
  return (e.metaKey || e.ctrlKey ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0);
}

/** Thin platform gesture adapter routing all pointer gestures straight to Rust. */
export class CanvasInputController {
  private pendingPanX = 0;
  private pendingPanY = 0;
  private pendingDirectLogZoom = 0;
  private springLogZoom = 0;
  private zoomAnchorX = 0;
  private zoomAnchorY = 0;
  private activePointerId: number | null = null;
  private touch = new MultiTouchTracker();
  private lastGestureScale = 1;
  private lastTickMs = 0;
  private sampleScratch = new Float64Array(64);
  private ac: AbortController | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private cb: InputCallbacks,
  ) {}

  attach(): void {
    this.detach();
    const ac = new AbortController();
    this.ac = ac;
    const { signal } = ac;
    const nonPassive = { passive: false, signal };

    this.canvas.addEventListener("wheel", (e) => this.handleWheel(e), nonPassive);
    this.canvas.addEventListener("pointerdown", (e) => this.handlePointerDown(e), { signal });
    this.canvas.addEventListener("pointermove", (e) => this.handlePointerMove(e), { signal });
    this.canvas.addEventListener("pointerup", (e) => this.handlePointerUp(e), { signal });
    this.canvas.addEventListener("pointercancel", (e) => this.handlePointerCancel(e), { signal });
    this.canvas.addEventListener("pointerleave", () => this.cb.onHoverEnd(), { signal });
    this.canvas.addEventListener("touchstart", (e) => this.handleTouchStart(e), nonPassive);
    this.canvas.addEventListener("touchmove", (e) => e.preventDefault(), nonPassive);
    this.canvas.addEventListener("gesturestart", (e) => this.handleGestureStart(e as SafariGestureEvent), nonPassive);
    this.canvas.addEventListener("gesturechange", (e) => this.handleGestureChange(e as SafariGestureEvent), nonPassive);
    this.canvas.addEventListener("gestureend", (e) => e.preventDefault(), nonPassive);
    window.addEventListener("keydown", (e) => this.handleKeyDown(e), { signal });
    window.addEventListener("keyup", (e) => this.handleKeyUp(e), { signal });
    window.addEventListener("blur", () => this.resetModifiers(), { signal });
  }

  detach(): void {
    this.ac?.abort();
    this.ac = null;
    this.touch.reset();
  }

  /** Clear active pointer, multi-touch state, modifiers, and pending pan/zoom deltas on board switch. */
  resetForBoardSwitch(): void {
    this.pendingPanX = this.pendingPanY = this.pendingDirectLogZoom = this.springLogZoom = 0;
    this.lastGestureScale = 1;
    this.resetModifiers();
  }

  /** True when coalesced pan or spring zoom still needs animation frames. */
  hasPendingFrame(): boolean {
    return !!(this.pendingPanX || this.pendingPanY || this.pendingDirectLogZoom || this.springLogZoom);
  }

  /** Step coalesced wheel pan + direct/spring zoom once per frame; returns true if camera moved. */
  flushFrame(nowMs: number): boolean {
    const dt = this.lastTickMs > 0 ? Math.min(48, Math.max(1, nowMs - this.lastTickMs)) : 16;
    this.lastTickMs = nowMs;
    let moved = false;

    if (this.pendingPanX !== 0 || this.pendingPanY !== 0) {
      this.cb.onPan(this.pendingPanX, this.pendingPanY);
      this.pendingPanX = 0;
      this.pendingPanY = 0;
      moved = true;
    }

    let stepLogZoom = this.pendingDirectLogZoom;
    this.pendingDirectLogZoom = 0;

    if (Math.abs(this.springLogZoom) > MIN_LOG_ZOOM_EPS) {
      const alpha = 1 - Math.exp(-dt / ZOOM_SPRING_TAU_MS);
      const portion = this.springLogZoom * alpha;
      stepLogZoom += portion;
      this.springLogZoom -= portion;
    } else if (this.springLogZoom !== 0) {
      stepLogZoom += this.springLogZoom;
      this.springLogZoom = 0;
    }

    if (stepLogZoom !== 0) {
      this.cb.onZoom(this.zoomAnchorX, this.zoomAnchorY, Math.exp(stepLogZoom));
      moved = true;
    }
    if (!this.hasPendingFrame()) this.lastTickMs = 0;
    return moved;
  }

  private canvasPoint(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  private handleWheel(e: WheelEvent): void {
    e.preventDefault();
    const { dx, dy } = normalizeWheelDelta(e);
    const pt = this.canvasPoint(e.clientX, e.clientY);

    if (e.ctrlKey || e.metaKey) {
      this.zoomAnchorX = pt.x;
      this.zoomAnchorY = pt.y;
      if (isDiscreteMouseWheel(e, dy)) {
        const clamped = Math.max(-220, Math.min(220, dy));
        this.springLogZoom += -clamped * MOUSE_WHEEL_STEP_GAIN;
      } else {
        const clamped = Math.max(-80, Math.min(80, dy));
        this.pendingDirectLogZoom += -clamped * TRACKPAD_PINCH_GAIN;
      }
    } else if (e.shiftKey && dx === 0) this.pendingPanX -= dy;
    else {
      this.pendingPanX -= dx;
      this.pendingPanY -= dy;
    }
    this.cb.onScheduleFrame?.();
  }

  private handleTouchStart(e: TouchEvent): void {
    // Only prevent default on multi-touch so iOS Safari never hijacks 2-finger pan/pinch,
    // while keeping single-tap click/dblclick semantics intact.
    if (e.touches.length >= 2) e.preventDefault();
  }

  private handleGestureStart(e: SafariGestureEvent): void {
    e.preventDefault();
    this.lastGestureScale = e.scale || 1;
  }

  private handleGestureChange(e: SafariGestureEvent): void {
    e.preventDefault();
    // On iOS/iPadOS touch screens, MultiTouchTracker already drives 1:1 pan + midpoint pinch.
    if (this.touch.hasActiveTouch()) return;
    const scale = e.scale || 1;
    const ratio = scale / Math.max(this.lastGestureScale, 0.001);
    this.lastGestureScale = scale;
    const pt = this.canvasPoint(e.clientX, e.clientY);
    this.zoomAnchorX = pt.x;
    this.zoomAnchorY = pt.y;
    this.pendingDirectLogZoom += Math.log(ratio);
    this.cb.onScheduleFrame?.();
  }

  private capturePointer(pointerId: number): void {
    try {
      this.canvas.setPointerCapture(pointerId);
    } catch {
      // Synthetic or already-ended pointers cannot be captured.
    }
  }

  private cancelActivePointer(): void {
    if (this.activePointerId === null) return;
    this.activePointerId = null;
    this.cb.onPointerCancel();
  }

  private startSinglePointer(e: PointerEvent, pt: { x: number; y: number }): void {
    this.activePointerId = e.pointerId;
    this.cb.onPointerDown({
      x: pt.x,
      y: pt.y,
      ts: e.timeStamp,
      pressure: e.pressure,
      mods: encodeMods(e),
      forcePan: e.button === 1,
    });
  }

  private handlePointerDown(e: PointerEvent): void {
    const pt = this.canvasPoint(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      this.capturePointer(e.pointerId);
      const outcome = this.touch.pointerDown(e.pointerId, pt.x, pt.y);
      if (outcome === "enter_multi") {
        this.cancelActivePointer();
        this.cb.onHoverEnd();
      } else if (outcome === "single" && this.activePointerId === null) {
        this.startSinglePointer(e, pt);
      }
      return;
    }
    if (e.button !== 0 && e.button !== 1) return;
    this.capturePointer(e.pointerId);
    this.startSinglePointer(e, pt);
  }

  private handleTouchMove(e: PointerEvent, pt: { x: number; y: number }): boolean {
    const outcome = this.touch.pointerMove(e.pointerId, pt.x, pt.y);
    if (outcome.kind === "single") return false;
    if (outcome.kind === "transform") {
      const { dx, dy, anchorX, anchorY, scale } = outcome.delta;
      this.pendingPanX += dx;
      this.pendingPanY += dy;
      if (scale !== 1) {
        this.zoomAnchorX = anchorX;
        this.zoomAnchorY = anchorY;
        this.pendingDirectLogZoom += Math.log(scale);
      }
      this.cb.onScheduleFrame?.();
    }
    return true;
  }

  private handlePointerMove(e: PointerEvent): void {
    const pt = this.canvasPoint(e.clientX, e.clientY);
    if (e.pointerType === "touch" && this.handleTouchMove(e, pt)) return;
    if (this.activePointerId !== e.pointerId) {
      if (e.pointerType !== "touch") this.cb.onHover(pt.x, pt.y);
      return;
    }
    const events = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
    const list = events.length > 0 ? events : [e];
    const needed = list.length * 4;
    if (this.sampleScratch.length < needed) {
      this.sampleScratch = new Float64Array(needed * 2);
    }
    const rect = this.canvas.getBoundingClientRect();
    for (let i = 0; i < list.length; i++) {
      const ev = list[i];
      if (!ev) continue;
      const base = i * 4;
      this.sampleScratch[base] = ev.clientX - rect.left;
      this.sampleScratch[base + 1] = ev.clientY - rect.top;
      this.sampleScratch[base + 2] = ev.timeStamp;
      this.sampleScratch[base + 3] = ev.pressure;
    }
    this.cb.onPointerMoveBatch(this.sampleScratch.subarray(0, needed), encodeMods(e));
  }

  private handlePointerUp(e: PointerEvent): void {
    if (e.pointerType === "touch" && this.touch.pointerEnd(e.pointerId) === "ignore") return;
    if (this.activePointerId !== e.pointerId) return;
    this.activePointerId = null;
    const pt = this.canvasPoint(e.clientX, e.clientY);
    this.cb.onPointerUp(pt.x, pt.y, e.timeStamp, e.pressure);
    if (e.pointerType === "touch") this.cb.onHoverEnd();
  }

  private handlePointerCancel(e: PointerEvent): void {
    if (e.pointerType === "touch" && this.touch.pointerEnd(e.pointerId) === "ignore") return;
    if (this.activePointerId !== e.pointerId) return;
    this.cancelActivePointer();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (e.defaultPrevented) return;
    const mods = encodeMods(e);
    if (shouldIgnoreKeyDown(e, mods)) return;
    if (this.cb.onKeyDown({ key: e.key, code: e.code, mods, nowMs: e.timeStamp })) {
      e.preventDefault();
    }
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (isTypingTarget(e.target)) return;
    this.cb.onKeyUp(e.code, e.timeStamp);
  }

  private resetModifiers(): void {
    this.touch.reset();
    this.cancelActivePointer();
    this.cb.onResetModifiers();
  }
}
