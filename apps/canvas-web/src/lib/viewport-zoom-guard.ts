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
    { passive: false, signal },
  );
  win.addEventListener(
    "keydown",
    (ev) => {
      const key = ev as KeyboardEvent;
      if (active() && !key.defaultPrevented && isBrowserZoomShortcut(key)) key.preventDefault();
    },
    { signal },
  );
}

function attachDocumentZoomGuards(doc: EventTarget, active: () => boolean, signal: AbortSignal): void {
  const nonPassive = { passive: false, signal };
  const preventGesture = (ev: Event): void => {
    if (active()) ev.preventDefault();
  };
  doc.addEventListener("gesturestart", preventGesture, nonPassive);
  doc.addEventListener("gesturechange", preventGesture, nonPassive);
  doc.addEventListener("gestureend", preventGesture, nonPassive);
  doc.addEventListener(
    "touchmove",
    (ev) => {
      const touch = ev as TouchEvent;
      if (active() && (touch.touches?.length ?? 0) > 1) touch.preventDefault();
    },
    nonPassive,
  );
}

/**
 * Prevent accidental browser-UI page zoom across Chrome, Firefox, Edge, macOS Safari, and iOS Safari
 * (which ignores `user-scalable=no`). Attach *after* `CanvasInputController.attach()` so canvas-bound
 * zoom chords run first and this acts as a bubble-phase safety net over floating chrome and overlays.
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
