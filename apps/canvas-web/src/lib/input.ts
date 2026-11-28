// Figma-grade Web platform input adapter:
// - Direct 1:1 trackpad pinch zoom (responsive gain, zero lag)
// - Short smooth exponential zoom spring for discrete mouse-wheel ticks
// - Safari native gesturestart/gesturechange pinch handling
// - Per-frame rAF coalescing for pan/zoom + getCoalescedEvents() for high-Hz vector ink
// - Delegates keyboard chords & spring-loaded holds to the central Rust Keymap

export type ToolMode = "select" | "hand" | "text" | "ink" | "eraser";

export interface RawKeyEvent {
  key: string;
  code: string;
  mods: number;
  nowMs: number;
}

interface InputCallbacks {
  getToolMode: () => ToolMode;
  isSpacePanning: () => boolean;
  onPan: (dx: number, dy: number) => void;
  onZoom: (anchorX: number, anchorY: number, factor: number) => void;
  onKeyDown: (ev: RawKeyEvent) => boolean;
  onKeyUp: (code: string, nowMs: number) => void;
  onSelectPointerDown: (x: number, y: number, shift: boolean) => void;
  onSelectPointerMove: (x: number, y: number, shift: boolean) => void;
  onSelectPointerUp: (x: number, y: number) => void;
  onPointerDown: (x: number, y: number, ts: number, pressure: number) => void;
  onPointerMoveBatch: (packed: Float64Array) => void;
  onPointerUp: (x: number, y: number, ts: number, pressure: number) => void;
  onPointerCancel: () => void;
  onResetModifiers: () => void;
  onHover: (x: number, y: number) => void;
  onHoverEnd: () => void;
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

function shouldIgnoreKeyDown(e: KeyboardEvent, mods: number): boolean {
  const isPaletteToggle = (mods & 1) !== 0 && (e.key.toLowerCase() === "k" || e.key === "/");
  if (isTypingTarget(e.target) && !isPaletteToggle) return true;
  return e.repeat && (mods & 1) === 0 && e.code !== "BracketLeft" && e.code !== "BracketRight";
}

function encodeMods(e: KeyboardEvent): number {
  return (e.metaKey || e.ctrlKey ? 1 : 0) | (e.shiftKey ? 2 : 0) | (e.altKey ? 4 : 0);
}

/** Owns platform gesture arbitration and per-frame spring/coalescing state. */
export class CanvasInputController {
  private pendingPanX = 0;
  private pendingPanY = 0;
  private pendingDirectLogZoom = 0;
  private springLogZoom = 0;
  private zoomAnchorX = 0;
  private zoomAnchorY = 0;
  private handPanPointerId: number | null = null;
  private selectPointerId: number | null = null;
  private inkPointerId: number | null = null;
  private lastPanX = 0;
  private lastPanY = 0;
  private lastGestureScale = 1;
  private lastTickMs = 0;
  private sampleScratch = new Float64Array(64);
  private cleanup: (() => void) | null = null;

  constructor(
    private canvas: HTMLCanvasElement,
    private cb: InputCallbacks,
  ) {}

  attach(): void {
    const onWheel = (e: WheelEvent): void => this.handleWheel(e);
    const onPointerDown = (e: PointerEvent): void => this.handlePointerDown(e);
    const onPointerMove = (e: PointerEvent): void => this.handlePointerMove(e);
    const onPointerUp = (e: PointerEvent): void => this.handlePointerUp(e);
    const onPointerCancel = (e: PointerEvent): void => this.handlePointerCancel(e);
    const onPointerLeave = (): void => this.cb.onHoverEnd();
    const onKeyDown = (e: KeyboardEvent): void => this.handleKeyDown(e);
    const onKeyUp = (e: KeyboardEvent): void => this.handleKeyUp(e);
    const onBlur = (): void => this.resetModifiers();
    const onGestureStart = (e: Event): void => this.handleGestureStart(e as SafariGestureEvent);
    const onGestureChange = (e: Event): void => this.handleGestureChange(e as SafariGestureEvent);

    this.canvas.addEventListener("wheel", onWheel, { passive: false });
    this.canvas.addEventListener("pointerdown", onPointerDown);
    this.canvas.addEventListener("pointermove", onPointerMove);
    this.canvas.addEventListener("pointerup", onPointerUp);
    this.canvas.addEventListener("pointercancel", onPointerCancel);
    this.canvas.addEventListener("pointerleave", onPointerLeave);
    this.canvas.addEventListener("gesturestart", onGestureStart, { passive: false });
    this.canvas.addEventListener("gesturechange", onGestureChange, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);

    this.cleanup = () => {
      this.canvas.removeEventListener("wheel", onWheel);
      this.canvas.removeEventListener("pointerdown", onPointerDown);
      this.canvas.removeEventListener("pointermove", onPointerMove);
      this.canvas.removeEventListener("pointerup", onPointerUp);
      this.canvas.removeEventListener("pointercancel", onPointerCancel);
      this.canvas.removeEventListener("pointerleave", onPointerLeave);
      this.canvas.removeEventListener("gesturestart", onGestureStart);
      this.canvas.removeEventListener("gesturechange", onGestureChange);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }

  detach(): void {
    this.cleanup?.();
    this.cleanup = null;
  }

  /** Step coalesced pan + direct/spring zoom once per animation frame; returns true if camera moved. */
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
      return;
    }

    if (e.shiftKey && dx === 0) {
      this.pendingPanX -= dy;
    } else {
      this.pendingPanX -= dx;
      this.pendingPanY -= dy;
    }
  }

  private handleGestureStart(e: SafariGestureEvent): void {
    e.preventDefault();
    this.lastGestureScale = e.scale || 1;
  }

  private handleGestureChange(e: SafariGestureEvent): void {
    e.preventDefault();
    const scale = e.scale || 1;
    const ratio = scale / Math.max(this.lastGestureScale, 0.001);
    this.lastGestureScale = scale;
    const pt = this.canvasPoint(e.clientX, e.clientY);
    this.zoomAnchorX = pt.x;
    this.zoomAnchorY = pt.y;
    this.pendingDirectLogZoom += Math.log(ratio);
  }

  private wantsHandPan(e: PointerEvent, mode: ToolMode): boolean {
    return e.button === 1 || (e.button === 0 && (this.cb.isSpacePanning() || mode === "hand"));
  }

  private handlePointerDown(e: PointerEvent): void {
    const pt = this.canvasPoint(e.clientX, e.clientY);
    const mode = this.cb.getToolMode();
    if (this.wantsHandPan(e, mode)) {
      this.handPanPointerId = e.pointerId;
      this.lastPanX = pt.x;
      this.lastPanY = pt.y;
      this.canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.button !== 0) return;

    if (mode === "select" || mode === "text") {
      this.selectPointerId = e.pointerId;
      this.canvas.setPointerCapture(e.pointerId);
      this.cb.onSelectPointerDown(pt.x, pt.y, e.shiftKey);
      return;
    }

    this.inkPointerId = e.pointerId;
    this.canvas.setPointerCapture(e.pointerId);
    this.cb.onPointerDown(pt.x, pt.y, e.timeStamp, e.pressure);
  }

  private handlePointerMove(e: PointerEvent): void {
    const pt = this.canvasPoint(e.clientX, e.clientY);
    if (this.handPanPointerId === e.pointerId) {
      this.pendingPanX += pt.x - this.lastPanX;
      this.pendingPanY += pt.y - this.lastPanY;
      this.lastPanX = pt.x;
      this.lastPanY = pt.y;
      return;
    }

    if (this.selectPointerId === e.pointerId) {
      this.cb.onSelectPointerMove(pt.x, pt.y, e.shiftKey);
      return;
    }

    if (this.inkPointerId !== e.pointerId) {
      this.cb.onHover(pt.x, pt.y);
      return;
    }
    if (this.cb.getToolMode() === "eraser") this.cb.onHover(pt.x, pt.y);
    const events = e.getCoalescedEvents();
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
    this.cb.onPointerMoveBatch(this.sampleScratch.subarray(0, needed));
  }

  private handlePointerUp(e: PointerEvent): void {
    if (this.handPanPointerId === e.pointerId) {
      this.handPanPointerId = null;
      return;
    }
    if (this.selectPointerId === e.pointerId) {
      this.selectPointerId = null;
      const pt = this.canvasPoint(e.clientX, e.clientY);
      this.cb.onSelectPointerUp(pt.x, pt.y);
      return;
    }
    if (this.inkPointerId === e.pointerId) {
      this.inkPointerId = null;
      const pt = this.canvasPoint(e.clientX, e.clientY);
      this.cb.onPointerUp(pt.x, pt.y, e.timeStamp, e.pressure);
    }
  }

  private handlePointerCancel(e: PointerEvent): void {
    if (this.handPanPointerId === e.pointerId) {
      this.handPanPointerId = null;
      return;
    }
    if (this.selectPointerId === e.pointerId) {
      this.selectPointerId = null;
      this.cb.onPointerCancel();
      return;
    }
    if (this.inkPointerId === e.pointerId) {
      this.inkPointerId = null;
      this.cb.onPointerCancel();
    }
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
    this.handPanPointerId = null;
    if (this.selectPointerId !== null || this.inkPointerId !== null) {
      this.selectPointerId = null;
      this.inkPointerId = null;
      this.cb.onPointerCancel();
    }
    this.cb.onResetModifiers();
  }
}
