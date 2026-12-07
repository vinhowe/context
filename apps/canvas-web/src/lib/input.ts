// Figma-grade Web platform input adapter:
// - Direct 1:1 trackpad pinch zoom + smooth exponential zoom spring for mouse-wheel ticks
// - Unified multi-touch 2-finger pan + midpoint pinch-zoom (iOS Safari / touchscreens)
// - Safari native gesturestart/gesturechange pinch handling for desktop trackpads
// - Unified pointer forwarding (getCoalescedEvents) straight into Rust's tool router
// - Delegates keyboard chords & spring-loaded holds to the central Rust Keymap

import { createCanvasRectCache } from "#lib/canvas-perf";
import {
  encodeKeyMods,
  encodePointerMods,
  isAppleControlClick,
  isApplePlatform,
  isDeepSelectModifierKey,
  isDiscreteMouseWheel,
  isTypingTarget,
  normalizeWheelDelta,
  packPointerMoveSamples,
  type PointerDownArgs,
  type RawKeyEvent,
  type SafariGestureEvent,
  shouldIgnoreKeyDown,
  type ToolMode,
} from "#lib/pointer-modifiers";
import { MultiTouchTracker } from "#lib/touch-gesture";
import { isBrowserZoomShortcut } from "#lib/viewport-zoom-guard";
import { isWidgetOverlayTarget } from "#lib/widget-live-budget";

export type { PointerDownArgs, RawKeyEvent, ToolMode };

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
  onHover: (x: number, y: number, mods: number) => void;
  onHoverEnd: (enteredWidgetOverlay?: boolean) => void;
  isActive?: (() => boolean) | undefined;
  onScheduleFrame?: (() => void) | undefined;
}

const TRACKPAD_PINCH_GAIN = 0.0125;
const MOUSE_WHEEL_STEP_GAIN = 0.0028;
const ZOOM_SPRING_TAU_MS = 52;
const MIN_LOG_ZOOM_EPS = 0.0005;

/** Thin platform gesture adapter routing all pointer gestures straight to Rust. */
export class CanvasInputController {
  private readonly isApple = isApplePlatform(navigator.userAgent);
  private pendingPanX = 0;
  private pendingPanY = 0;
  private pendingDirectLogZoom = 0;
  private springLogZoom = 0;
  private zoomAnchorX = 0;
  private zoomAnchorY = 0;
  private activePointerId: number | null = null;
  private lastHover: { x: number; y: number } | null = null;
  private pendingHover: { x: number; y: number; mods: number } | null = null;
  private touch = new MultiTouchTracker();
  private lastGestureScale = 1;
  private lastTickMs = 0;
  private sampleScratch = new Float64Array(64);
  private ac: AbortController | null = null;
  private rectCache: ReturnType<typeof createCanvasRectCache> | null = null;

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
    this.rectCache = createCanvasRectCache(this.canvas, signal);

    const onWheel = (e: WheelEvent): void => this.handleWheel(e);
    const onTouchStart = (e: TouchEvent): void => this.handleTouchStart(e);
    const onTouchMove = (e: TouchEvent): void => e.preventDefault();
    this.canvas.addEventListener("wheel", onWheel, { passive: false, signal });
    this.canvas.addEventListener("pointerdown", (e) => this.handlePointerDown(e), { signal });
    this.canvas.addEventListener("pointermove", (e) => this.handlePointerMove(e), { signal });
    this.canvas.addEventListener("pointerup", (e) => this.handlePointerUp(e), { signal });
    this.canvas.addEventListener("pointercancel", (e) => this.handlePointerCancel(e), { signal });
    this.canvas.addEventListener(
      "pointerleave",
      (e: PointerEvent) => {
        this.lastHover = null;
        this.pendingHover = null;
        this.cb.onHoverEnd(isWidgetOverlayTarget(e.relatedTarget));
      },
      { signal },
    );
    this.canvas.addEventListener("touchstart", onTouchStart, { passive: false, signal });
    this.canvas.addEventListener("touchmove", onTouchMove, { passive: false, signal });
    this.canvas.addEventListener("gesturestart", (e) => this.handleGestureStart(e as SafariGestureEvent), nonPassive);
    this.canvas.addEventListener("gesturechange", (e) => this.handleGestureChange(e as SafariGestureEvent), nonPassive);
    this.canvas.addEventListener("gestureend", (e) => e.preventDefault(), nonPassive);
    window.addEventListener("keydown", (e) => this.handleKeyDown(e), { signal });
    window.addEventListener("keyup", (e) => this.handleKeyUp(e), { signal });
    window.addEventListener("blur", () => this.resetModifiers(), { signal });
  }

  detach(): void {
    this.ac?.abort();
    this.rectCache?.dispose();
    this.ac = this.rectCache = null;
    this.touch.reset();
  }

  /** Clear active pointer, multi-touch state, modifiers, and pending pan/zoom deltas on board switch. */
  resetForBoardSwitch(): void {
    this.pendingPanX = this.pendingPanY = this.pendingDirectLogZoom = this.springLogZoom = 0;
    this.pendingHover = null;
    this.lastGestureScale = 1;
    this.resetModifiers();
  }

  /** True when coalesced pan, spring zoom, or hover still needs an animation frame. */
  hasPendingFrame(): boolean {
    return !!(
      this.pendingPanX ||
      this.pendingPanY ||
      this.pendingDirectLogZoom ||
      this.springLogZoom ||
      this.pendingHover
    );
  }

  /** Step coalesced wheel pan + direct/spring zoom + hover once per frame; returns true if camera moved. */
  flushFrame(nowMs: number): boolean {
    const hover = this.pendingHover;
    if (hover) {
      this.pendingHover = null;
      this.cb.onHover(hover.x, hover.y, hover.mods);
    }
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
    const r = this.rectCache?.read() ?? this.canvas.getBoundingClientRect();
    return { x: clientX - r.left, y: clientY - r.top };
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
      mods: encodePointerMods(e, this.isApple),
      forcePan: e.button === 1,
    });
  }

  private handlePointerDown(e: PointerEvent): void {
    this.pendingHover = null;
    const pt = this.canvasPoint(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      this.capturePointer(e.pointerId);
      const outcome = this.touch.pointerDown(e.pointerId, pt.x, pt.y);
      if (outcome === "enter_multi") {
        this.cancelActivePointer();
        this.lastHover = null;
        this.cb.onHoverEnd();
      } else if (outcome === "single" && this.activePointerId === null) {
        this.startSinglePointer(e, pt);
      }
      return;
    }
    if ((e.button !== 0 && e.button !== 1) || isAppleControlClick(e, this.isApple)) return;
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
      if (e.pointerType !== "touch") {
        this.lastHover = pt;
        const mods = encodePointerMods(e, this.isApple);
        if (this.cb.onScheduleFrame) {
          this.pendingHover = { x: pt.x, y: pt.y, mods };
          this.cb.onScheduleFrame();
        } else {
          this.cb.onHover(pt.x, pt.y, mods);
        }
      }
      return;
    }
    const { scratch, packed } = packPointerMoveSamples(
      e,
      this.rectCache?.read() ?? this.canvas.getBoundingClientRect(),
      this.sampleScratch,
    );
    this.sampleScratch = scratch;
    this.cb.onPointerMoveBatch(packed, encodePointerMods(e, this.isApple));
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

  private refreshHoverForModifier(e: KeyboardEvent): void {
    if (this.activePointerId !== null || !this.lastHover) return;
    if (isDeepSelectModifierKey(e.key, this.isApple)) {
      this.cb.onHover(this.lastHover.x, this.lastHover.y, encodePointerMods(e, this.isApple));
    }
  }

  private isKeyBlocked(): boolean {
    if (this.cb.isActive && !this.cb.isActive()) return true;
    return (
      typeof document !== "undefined" &&
      document.querySelector('[data-modal-dialog], [data-dev-shield], [data-key-scope="overlay"]') !== null
    );
  }

  private handleKeyDown(e: KeyboardEvent): void {
    // Root capture-phase viewport-zoom-guard calls `preventDefault()` on Cmd/Ctrl +/-/0 so the
    // browser never zooms; still allow those zoom chords to reach the canvas keymap when unblocked.
    if (this.isKeyBlocked() || (e.defaultPrevented && !isBrowserZoomShortcut(e))) return;
    const mods = encodeKeyMods(e);
    if (shouldIgnoreKeyDown(e, mods)) return;
    if (!e.repeat) this.refreshHoverForModifier(e);
    if (this.cb.onKeyDown({ key: e.key, code: e.code, mods, nowMs: e.timeStamp })) e.preventDefault();
  }

  private handleKeyUp(e: KeyboardEvent): void {
    if (this.isKeyBlocked() || isTypingTarget(e.target)) return;
    this.refreshHoverForModifier(e);
    this.cb.onKeyUp(e.code, e.timeStamp);
  }

  private resetModifiers(): void {
    this.touch.reset();
    this.cancelActivePointer();
    if (this.lastHover) this.cb.onHover(this.lastHover.x, this.lastHover.y, 0);
    this.cb.onResetModifiers();
  }
}
