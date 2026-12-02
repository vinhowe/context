// Own-window strip enforcement: applies the same docked-sidebar window rules as
// native/wm_enforce.m to our own Electron windows (Context, Writing, PopOuts, etc.).
//
// The native AX window manager skips our own PID to avoid Accessibility IPC deadlocks back into
// Electron's main thread (and to avoid managing the sidebar panel itself). Managing our own
// app windows directly via Electron's window API gives identical shrink-or-slide,
// drag-deferral, and restore-on-unpin behavior with zero IPC latency and no Accessibility trust
// requirement.
import { app, BaseWindow, type Rectangle } from "electron";
import type { Side } from "$shared/ipc";

const MIN_SHRINK_WIDTH = 360;
const MIN_SHRINK_HEIGHT = 200;
const DRAG_POLL_MS = 60;
const FALLBACK_DEBOUNCE_MS = 150;

interface StripRects {
  strip: Rectangle;
  usable: Rectangle;
}

type ManagedWindow = Pick<
  BaseWindow,
  | "isDestroyed"
  | "isVisible"
  | "isMinimized"
  | "isFullScreen"
  | "isMovable"
  | "getBounds"
  | "getMinimumSize"
  | "setBounds"
  | "on"
>;

interface TrackedWindow {
  original: Rectangle;
  applied: Rectangle;
  strip: Rectangle;
  usable: Rectangle;
}

function nearlyEqual(a: Rectangle, b: Rectangle): boolean {
  return (
    Math.abs(a.x - b.x) < 2 &&
    Math.abs(a.y - b.y) < 2 &&
    Math.abs(a.width - b.width) < 2 &&
    Math.abs(a.height - b.height) < 2
  );
}

export function overlapsStrip(f: Rectangle, strip: Rectangle): boolean {
  const ix = Math.max(f.x, strip.x);
  const iy = Math.max(f.y, strip.y);
  const iw = Math.min(f.x + f.width, strip.x + strip.width) - ix;
  const ih = Math.min(f.y + f.height, strip.y + strip.height) - iy;
  return iw >= 1 && ih >= 1;
}

function stripSide(strip: Rectangle, usable: Rectangle): Side {
  return strip.x + strip.width / 2 > usable.x + usable.width / 2 ? "right" : "left";
}

function targetRight(f: Rectangle, strip: Rectangle, usable: Rectangle): Rectangle {
  const rightEdge = strip.x + strip.width;
  if (f.x + f.width / 2 > rightEdge) {
    return { x: Math.round(rightEdge), y: f.y, width: Math.round(f.x + f.width - rightEdge), height: f.height };
  }
  const w = strip.x - f.x;
  if (w >= MIN_SHRINK_WIDTH && w >= f.width * 0.5) {
    return { x: f.x, y: f.y, width: Math.round(w), height: f.height };
  }
  const x = Math.max(usable.x, strip.x - f.width);
  return { x: Math.round(x), y: f.y, width: Math.round(Math.min(f.width, strip.x - x)), height: f.height };
}

function targetLeft(f: Rectangle, strip: Rectangle, usable: Rectangle): Rectangle {
  if (f.x + f.width / 2 < strip.x) {
    return { x: f.x, y: f.y, width: Math.round(strip.x - f.x), height: f.height };
  }
  const x = strip.x + strip.width;
  const w = f.x + f.width - x;
  if (w >= MIN_SHRINK_WIDTH && w >= f.width * 0.5) {
    return { x: Math.round(x), y: f.y, width: Math.round(w), height: f.height };
  }
  return {
    x: Math.round(x),
    y: f.y,
    width: Math.round(Math.min(f.width, usable.x + usable.width - x)),
    height: f.height,
  };
}

/** Where a window overlapping the strip should go: shrink if sensible, otherwise slide clear. */
export function targetFor(f: Rectangle, strip: Rectangle, usable: Rectangle): Rectangle {
  return stripSide(strip, usable) === "right" ? targetRight(f, strip, usable) : targetLeft(f, strip, usable);
}

/** Does the window reach below the usable area's floor on this display? */
function reachesFloor(f: Rectangle, usable: Rectangle): boolean {
  const midX = f.x + f.width / 2;
  const here = midX >= usable.x && midX <= usable.x + usable.width && f.y < usable.y + usable.height;
  return here && f.y + f.height > usable.y + usable.height + 1;
}

/** Pull the bottom edge up to the floor, or lift the window whole if shrinking would squash it. */
export function aboveFloor(f: Rectangle, usable: Rectangle): Rectangle {
  const floor = usable.y + usable.height;
  if (f.y + f.height <= floor + 1) return f;
  const h = floor - f.y;
  if (h >= MIN_SHRINK_HEIGHT) return { ...f, height: Math.round(h) };
  const y = Math.max(usable.y, floor - f.height);
  return { ...f, y: Math.round(y), height: Math.round(Math.min(f.height, floor - y)) };
}

/** Fallback when minWidth prevents shrinking: keep actual size and slide clear of the strip. */
export function slideOut(f: Rectangle, strip: Rectangle, usable: Rectangle): Rectangle {
  if (stripSide(strip, usable) === "right") {
    const rightEdge = strip.x + strip.width;
    const x = f.x + f.width / 2 > rightEdge ? rightEdge : Math.max(usable.x, strip.x - f.width);
    return { ...f, x: Math.round(x) };
  }
  const x = f.x + f.width / 2 < strip.x ? strip.x - f.width : strip.x + strip.width;
  return { ...f, x: Math.round(x) };
}

function alreadyEnforced(f: Rectangle, t: TrackedWindow, rects: StripRects): boolean {
  return nearlyEqual(f, t.applied) && nearlyEqual(rects.strip, t.strip) && nearlyEqual(rects.usable, t.usable);
}

export class AppStripGuard {
  private pinned = false;
  private rects: StripRects | null = null;
  private readonly watched = new WeakSet<ManagedWindow>();
  private readonly tracked = new Map<ManagedWindow, TrackedWindow>();
  private readonly pending = new Map<ManagedWindow, ReturnType<typeof setTimeout>>();
  private readonly setting = new Set<ManagedWindow>();

  constructor(
    private readonly sidebarWin: ManagedWindow,
    private readonly isMouseDown?: () => boolean,
  ) {
    for (const win of BaseWindow.getAllWindows()) this.watch(win);
    app.on("browser-window-created", (_e, win) => this.watch(win));
  }

  pin(rects: StripRects): void {
    this.pinned = true;
    this.rects = rects;
    for (const win of BaseWindow.getAllWindows()) {
      this.watch(win);
      if (win !== this.sidebarWin) this.schedule(win, false);
    }
  }

  unpin(restore = true): void {
    if (!this.pinned) return;
    this.pinned = false;
    for (const timer of this.pending.values()) clearTimeout(timer);
    this.pending.clear();
    const entries = [...this.tracked.entries()];
    this.tracked.clear();
    if (!restore) return;
    for (const [win, t] of entries) {
      if (!win.isDestroyed() && nearlyEqual(win.getBounds(), t.applied)) {
        this.applyBounds(win, t.original);
      }
    }
  }

  /** Watch a BaseWindow (e.g. ContextWindow, which does not fire `browser-window-created`). */
  watch(win: ManagedWindow): void {
    if (win === this.sidebarWin || this.watched.has(win)) return;
    this.watched.add(win);
    const onMove = () => {
      if (!this.setting.has(win)) this.schedule(win, true);
    };
    const onReveal = () => {
      if (!this.setting.has(win)) this.schedule(win, false);
    };
    win.on("moved", onMove);
    win.on("resized", onMove);
    win.on("resize", onMove);
    win.on("show", onReveal);
    win.on("restore", onReveal);
    win.on("leave-full-screen", onReveal);
    win.on("closed", () => this.forget(win));
  }

  private clearPending(win: ManagedWindow): void {
    const timer = this.pending.get(win);
    if (timer) clearTimeout(timer);
    this.pending.delete(win);
  }

  private forget(win: ManagedWindow): void {
    this.clearPending(win);
    this.tracked.delete(win);
  }

  private schedule(win: ManagedWindow, fromMove: boolean): void {
    if (!this.pinned || win.isDestroyed() || win === this.sidebarWin) return;
    if (!fromMove && !this.isMouseDown?.()) {
      this.clearPending(win);
      this.enforce(win);
      return;
    }
    this.defer(win);
  }

  private defer(win: ManagedWindow): void {
    if (this.isMouseDown) {
      if (this.pending.has(win)) return;
      const delay = this.isMouseDown() ? DRAG_POLL_MS : 0;
      this.pending.set(
        win,
        setTimeout(() => this.fire(win), delay),
      );
      return;
    }
    this.clearPending(win);
    this.pending.set(
      win,
      setTimeout(() => this.fire(win), FALLBACK_DEBOUNCE_MS),
    );
  }

  private fire(win: ManagedWindow): void {
    this.pending.delete(win);
    if (!this.pinned || win.isDestroyed()) return;
    if (this.isMouseDown?.()) {
      this.pending.set(
        win,
        setTimeout(() => this.fire(win), DRAG_POLL_MS),
      );
      return;
    }
    this.enforce(win);
  }

  private manageable(win: ManagedWindow): boolean {
    return (
      !win.isDestroyed() &&
      win !== this.sidebarWin &&
      win.isVisible() &&
      !win.isMinimized() &&
      !win.isFullScreen() &&
      win.isMovable()
    );
  }

  private applyBounds(win: ManagedWindow, target: Rectangle): Rectangle {
    this.setting.add(win);
    try {
      win.setBounds(target);
      return win.getBounds();
    } finally {
      this.setting.delete(win);
    }
  }

  private trackedFor(win: ManagedWindow, f: Rectangle, rects: StripRects): TrackedWindow | null {
    const prev = this.tracked.get(win);
    if (prev && alreadyEnforced(f, prev, rects)) return null;
    if (prev && nearlyEqual(f, prev.applied)) return prev;
    const next: TrackedWindow = { original: f, applied: f, strip: rects.strip, usable: rects.usable };
    this.tracked.set(win, next);
    return next;
  }

  private enforce(win: ManagedWindow): void {
    if (!this.pinned || !this.rects || !this.manageable(win)) return;
    const f = win.getBounds();
    const { strip, usable } = this.rects;
    const inStrip = overlapsStrip(f, strip);
    if (!inStrip && !reachesFloor(f, usable)) return;

    const tracked = this.trackedFor(win, f, this.rects);
    if (!tracked) return;

    const target = aboveFloor(inStrip ? targetFor(f, strip, usable) : f, usable);
    let actual = this.applyBounds(win, target);
    if (overlapsStrip(actual, strip)) {
      actual = this.applyBounds(win, slideOut(actual, strip, usable));
    }
    tracked.applied = actual;
    tracked.strip = strip;
    tracked.usable = usable;
  }
}
