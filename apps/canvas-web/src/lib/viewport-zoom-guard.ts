const ZOOM_KEY_CODES = new Set(["Equal", "Minus", "Digit0", "NumpadAdd", "NumpadSubtract", "Numpad0"]);
const ZOOM_KEYS = new Set(["+", "=", "-", "_", "0"]);

export interface ZoomShortcutLike {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  code: string;
  key: string;
}

/** True for standard browser page-zoom keyboard chords (`Cmd/Ctrl` + `+`/`=`/`-`/`0`). */
export function isBrowserZoomShortcut(ev: ZoomShortcutLike): boolean {
  if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return false;
  return ZOOM_KEY_CODES.has(ev.code) || ZOOM_KEYS.has(ev.key);
}

export interface ViewportZoomGuardOptions {
  isActive?: (() => boolean) | undefined;
  win?: EventTarget | null | undefined;
  doc?: EventTarget | null | undefined;
}

function attachWindowZoomGuards(win: EventTarget, active: () => boolean, signal: AbortSignal): void {
  win.addEventListener(
    "wheel",
    (ev) => {
      const wheel = ev as WheelEvent;
      if (active() && (wheel.ctrlKey || wheel.metaKey)) wheel.preventDefault();
    },
    { passive: false, capture: true, signal },
  );
  win.addEventListener(
    "keydown",
    (ev) => {
      const key = ev as KeyboardEvent;
      if (active() && !key.defaultPrevented && isBrowserZoomShortcut(key)) key.preventDefault();
    },
    { capture: true, signal },
  );
}

function attachDocumentZoomGuards(doc: EventTarget, active: () => boolean, signal: AbortSignal): void {
  const preventGesture = (ev: Event): void => {
    if (active()) ev.preventDefault();
  };
  const preventMultiTouch = (ev: Event): void => {
    const touch = ev as TouchEvent;
    if (active() && touch.touches.length > 1) touch.preventDefault();
  };
  doc.addEventListener("gesturestart", preventGesture, { passive: false, capture: true, signal });
  doc.addEventListener("gesturechange", preventGesture, { passive: false, capture: true, signal });
  doc.addEventListener("gestureend", preventGesture, { passive: false, capture: true, signal });
  doc.addEventListener("touchstart", preventMultiTouch, { passive: false, capture: true, signal });
  doc.addEventListener("touchmove", preventMultiTouch, { passive: false, capture: true, signal });
}

/**
 * Document-level invariant preventing browser visual-viewport & page zoom across Chrome, Firefox,
 * Edge, macOS Safari, and iOS Safari. Runs in capture phase at the root shell so modals, overlays,
 * loading states, and child `stopPropagation()` calls can never leak a pinch or zoom chord to the
 * browser, while `<canvas>` still receives the event to zoom the scene.
 */
export function attachViewportZoomGuard(opts: ViewportZoomGuardOptions = {}): () => void {
  const win = opts.win ?? (typeof window !== "undefined" ? window : null);
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  if (!win && !doc) return () => undefined;

  const ac = new AbortController();
  const active = (): boolean => opts.isActive?.() ?? true;
  if (win) attachWindowZoomGuards(win, active, ac.signal);
  if (doc) attachDocumentZoomGuards(doc, active, ac.signal);
  return () => ac.abort();
}
