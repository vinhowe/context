// Two-finger scroll on the pill: scroll the content if it can take it, otherwise drag the
// window — the Chrome picture-in-picture feel. The decision is made once per gesture, on
// the first event with real deltas, and latched until the fingers lift, so a transcript
// hitting its end mid-scroll never turns into a window move.
//
// Gesture boundaries come from the native NSEvent monitor (phase/momentumPhase) read over
// a sync IPC per wheel event. With a plain mouse wheel, or without the addon, there are no
// phases and an idle timer delimits gestures instead.
//
// Known gap: wheel events inside the sandboxed widget iframe never reach this document, so
// scrolling over a widget neither scrolls the pill nor drags it.

const PHASE_ENDED = 1 << 3; // NSEventPhaseEnded
const PHASE_CANCELLED = 1 << 4; // NSEventPhaseCancelled
const GESTURE_IDLE_MS = 80;
/** Regions that own their own pointer gestures; a mouse press here never drags the pill. */
const NO_DRAG = ".no-drag, button, a, input, textarea, select, iframe, [contenteditable]";

type Gesture = null | "pending" | "scroll" | "drag";

/** Can any scrollable ancestor of `target` still move in the direction of (dx, dy)? Only
 *  the dominant axis counts — this mirrors what Chromium's own scroll chaining would do. */
function canConsumeScroll(target: EventTarget | null, dx: number, dy: number): boolean {
  const horizontal = Math.abs(dx) > Math.abs(dy);
  const delta = horizontal ? dx : dy;
  let el = target instanceof Element ? target : null;
  for (; el; el = el.parentElement) {
    const cs = getComputedStyle(el);
    const overflow = horizontal ? cs.overflowX : cs.overflowY;
    const scrollable = overflow === "auto" || overflow === "scroll" || overflow === "overlay";
    if (!scrollable && el !== document.scrollingElement) continue;
    const size = horizontal ? el.clientWidth : el.clientHeight;
    const scrollSize = horizontal ? el.scrollWidth : el.scrollHeight;
    if (scrollSize <= size + 1) continue;
    const pos = horizontal ? el.scrollLeft : el.scrollTop;
    if (delta > 0 && pos + size < scrollSize - 1) return true;
    if (delta < 0 && pos > 0) return true;
  }
  return false;
}

/** Install the wheel handler on the document. Returns an uninstaller. */
export function installScrollDrag(): () => void {
  let gesture: Gesture = null;
  let gestureId = -1; // native gesture counter this classification belongs to
  let dragActive = false; // cursor hidden + main is warping it along
  let idleTimer: ReturnType<typeof setTimeout> | undefined;

  const stopDrag = () => {
    if (!dragActive) return;
    dragActive = false;
    window.noteAgent.dragEnd();
  };

  const onWheel = (e: WheelEvent) => {
    const s = window.noteAgent.scrollState();
    const hasPhase = !!s && (s.phase !== 0 || s.momentumPhase !== 0);

    let fresh: boolean;
    if (hasPhase) {
      fresh = s.gesture !== gestureId;
      gestureId = s.gesture;
    } else {
      fresh = gesture === null; // idle timer delimits gestures
    }

    if (fresh || gesture === "pending") {
      if (fresh) stopDrag();
      if (e.deltaX === 0 && e.deltaY === 0) {
        gesture = "pending"; // the phase-began event carries no deltas; decide on the next one
        return;
      }
      gesture = canConsumeScroll(e.target, e.deltaX, e.deltaY) ? "scroll" : "drag";
    }

    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      stopDrag();
      if (!hasPhase) gesture = null;
    }, GESTURE_IDLE_MS);

    if (gesture !== "drag") return; // let the content scroll natively

    e.preventDefault();
    if (!dragActive) {
      dragActive = true;
      window.noteAgent.dragStart();
    }
    if (e.deltaX !== 0 || e.deltaY !== 0) window.noteAgent.dragMove(e.deltaX, e.deltaY);

    // Release the cursor as soon as the gesture (or its momentum fling) is over.
    const momentumDone = hasPhase && (s.momentumPhase & (PHASE_ENDED | PHASE_CANCELLED)) !== 0;
    const noPhaseTail = !hasPhase && e.deltaX === 0 && e.deltaY === 0;
    if (momentumDone || noPhaseTail) {
      clearTimeout(idleTimer);
      stopDrag();
      if (!hasPhase) gesture = null;
    }
  };

  // Mouse fallback: press-and-drag anywhere that isn't content moves the pill 1:1 (what
  // -webkit-app-region used to give us, minus its habit of eating wheel events).
  let mouse: { x: number; y: number } | null = null;
  const onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest(NO_DRAG)) return;
    mouse = { x: e.screenX, y: e.screenY };
    e.preventDefault(); // no text selection while dragging
  };
  const onMouseMove = (e: MouseEvent) => {
    if (!mouse) return;
    const dx = e.screenX - mouse.x;
    const dy = e.screenY - mouse.y;
    mouse = { x: e.screenX, y: e.screenY };
    if (dx !== 0 || dy !== 0) window.noteAgent.dragPan(dx, dy);
  };
  const onMouseUp = () => {
    mouse = null;
  };

  document.addEventListener("wheel", onWheel, { passive: false });
  document.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mousemove", onMouseMove);
  window.addEventListener("mouseup", onMouseUp);
  window.addEventListener("blur", onMouseUp);
  // Dev affordance: lets CDP probe the classifier without a real trackpad gesture.
  (window as unknown as { __scrollDrag?: unknown }).__scrollDrag = { canConsumeScroll };
  return () => {
    clearTimeout(idleTimer);
    stopDrag();
    document.removeEventListener("wheel", onWheel);
    document.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("mouseup", onMouseUp);
    window.removeEventListener("blur", onMouseUp);
  };
}
