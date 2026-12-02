import { EventEmitter } from "node:events";
import type { BaseWindow, Rectangle } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeBaseWindow extends EventEmitter {
  static instances: FakeBaseWindow[] = [];
  bounds: Rectangle;
  minWidth: number;
  visible = true;
  minimized = false;
  fullscreen = false;
  movable = true;
  destroyed = false;
  setBoundsCalls: Rectangle[] = [];

  constructor(bounds: Rectangle, minWidth = 0) {
    super();
    this.bounds = { ...bounds };
    this.minWidth = minWidth;
    FakeBaseWindow.instances.push(this);
  }

  static getAllWindows(): FakeBaseWindow[] {
    return FakeBaseWindow.instances.filter((w) => !w.destroyed);
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  isFullScreen(): boolean {
    return this.fullscreen;
  }

  isMovable(): boolean {
    return this.movable;
  }

  getBounds(): Rectangle {
    return { ...this.bounds };
  }

  setBounds(next: Rectangle): void {
    this.setBoundsCalls.push({ ...next });
    this.bounds = { ...next, width: Math.max(this.minWidth, next.width) };
    this.emit("moved");
    this.emit("resized");
  }
}

const appBus = new EventEmitter();

vi.mock("electron", () => ({
  app: appBus,
  BaseWindow: FakeBaseWindow,
}));

const { AppStripGuard, aboveFloor, overlapsStrip, slideOut, targetFor } = await import("./strip-guard.js");

const RIGHT_LAYOUT = {
  strip: { x: 1380, y: 25, width: 348, height: 1092 },
  usable: { x: 0, y: 25, width: 1380, height: 1092 },
};

const LEFT_LAYOUT = {
  strip: { x: 0, y: 25, width: 348, height: 1092 },
  usable: { x: 348, y: 25, width: 1380, height: 1092 },
};

describe("strip-guard geometry", () => {
  it("shrinks a right-overlapping window when the remaining width is sensible", () => {
    const f = { x: 600, y: 100, width: 1000, height: 700 };
    expect(overlapsStrip(f, RIGHT_LAYOUT.strip)).toBe(true);
    expect(targetFor(f, RIGHT_LAYOUT.strip, RIGHT_LAYOUT.usable)).toEqual({
      x: 600,
      y: 100,
      width: 780,
      height: 700,
    });
  });

  it("slides a window whole when shrinking would squash it below half or 360px", () => {
    const f = { x: 1100, y: 100, width: 1120, height: 760 };
    expect(targetFor(f, RIGHT_LAYOUT.strip, RIGHT_LAYOUT.usable)).toEqual({
      x: 260,
      y: 100,
      width: 1120,
      height: 760,
    });
  });

  it("handles left-side strips symmetrically (shrink or slide right)", () => {
    const shrinkable = { x: 200, y: 100, width: 1000, height: 700 };
    expect(targetFor(shrinkable, LEFT_LAYOUT.strip, LEFT_LAYOUT.usable)).toEqual({
      x: 348,
      y: 100,
      width: 852,
      height: 700,
    });

    const slideable = { x: 50, y: 100, width: 500, height: 700 };
    expect(targetFor(slideable, LEFT_LAYOUT.strip, LEFT_LAYOUT.usable)).toEqual({
      x: 348,
      y: 100,
      width: 500,
      height: 700,
    });
  });

  it("trims spillover from a neighboring display without pulling the window across monitors", () => {
    const onRightDisplay = { x: 1650, y: 100, width: 900, height: 700 };
    expect(targetFor(onRightDisplay, RIGHT_LAYOUT.strip, RIGHT_LAYOUT.usable)).toEqual({
      x: 1728,
      y: 100,
      width: 822,
      height: 700,
    });
    expect(slideOut(onRightDisplay, RIGHT_LAYOUT.strip, RIGHT_LAYOUT.usable)).toEqual({
      x: 1728,
      y: 100,
      width: 900,
      height: 700,
    });
  });

  it("pulls windows clear of the floor when reaching below usable height", () => {
    const tall = { x: 100, y: 500, width: 800, height: 700 };
    expect(aboveFloor(tall, RIGHT_LAYOUT.usable)).toEqual({ x: 100, y: 500, width: 800, height: 617 });

    const low = { x: 100, y: 1000, width: 800, height: 300 };
    expect(aboveFloor(low, RIGHT_LAYOUT.usable)).toEqual({ x: 100, y: 817, width: 800, height: 300 });
  });
});

describe("AppStripGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeBaseWindow.instances = [];
    appBus.removeAllListeners();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createWindow(bounds: Rectangle, minWidth = 0): FakeBaseWindow {
    const win = new FakeBaseWindow(bounds, minWidth);
    appBus.emit("browser-window-created", {}, win);
    return win;
  }

  it("waits until mouse release before pulling Context out of the right strip, and falls back to slideOut on minWidth", () => {
    let mousePressed = false;
    const sidebar = new FakeBaseWindow(RIGHT_LAYOUT.strip);
    const guard = new AppStripGuard(sidebar as unknown as BaseWindow, () => mousePressed);
    guard.pin(RIGHT_LAYOUT);

    // Context window has minWidth 680. Drag it onto the right strip at x=980 (remaining width 400 < 680 minWidth).
    const context = createWindow({ x: 200, y: 100, width: 700, height: 760 }, 680);
    mousePressed = true;
    context.bounds = { x: 980, y: 100, width: 700, height: 760 };
    context.emit("moved");

    // Must not fight the live drag while mouse button stays pressed.
    vi.advanceTimersByTime(300);
    expect(context.getBounds().x).toBe(980);

    // Release mouse -> snaps clear, sliding out because minWidth 680 refused shrinking to 400.
    mousePressed = false;
    vi.advanceTimersByTime(60);
    expect(context.getBounds()).toEqual({ x: 700, y: 100, width: 680, height: 760 });
    expect(overlapsStrip(context.getBounds(), RIGHT_LAYOUT.strip)).toBe(false);
  });

  it("enforces on show, excludes sidebar/hidden/minimized/fullscreen windows, and restores on unpin", () => {
    const sidebar = new FakeBaseWindow(RIGHT_LAYOUT.strip);
    const guard = new AppStripGuard(sidebar as unknown as BaseWindow, () => false);
    guard.pin(RIGHT_LAYOUT);

    // Hidden pre-warmed Context window overlapping the strip is left untouched until shown.
    const context = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    context.visible = false;
    guard.pin(RIGHT_LAYOUT);
    expect(context.getBounds().x).toBe(900);

    // Showing it clamps immediately without waiting.
    context.visible = true;
    context.emit("show");
    expect(context.getBounds()).toEqual({ x: 260, y: 100, width: 1120, height: 760 });

    // Sidebar itself is never moved.
    expect(sidebar.setBoundsCalls).toHaveLength(0);

    // Fullscreen & minimized app windows are skipped.
    const fsWin = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    fsWin.fullscreen = true;
    fsWin.emit("moved");
    vi.advanceTimersByTime(100);
    expect(fsWin.setBoundsCalls).toHaveLength(0);

    // Unpin restores Context to its pre-adjustment bounds because user hasn't moved it since.
    guard.unpin(true);
    expect(context.getBounds()).toEqual({ x: 900, y: 100, width: 1120, height: 760 });
  });

  it("does not restore on unpin when the user moved the window afterward or restore is false", () => {
    const sidebar = new FakeBaseWindow(RIGHT_LAYOUT.strip);
    const guard = new AppStripGuard(sidebar as unknown as BaseWindow, () => false);
    const context = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    guard.pin(RIGHT_LAYOUT);
    expect(context.getBounds().x).toBe(260);

    // User manually moves it elsewhere clear of the strip.
    context.bounds = { x: 100, y: 120, width: 1120, height: 760 };
    context.emit("moved");
    vi.advanceTimersByTime(10);

    guard.unpin(true);
    expect(context.getBounds()).toEqual({ x: 100, y: 120, width: 1120, height: 760 });
  });

  it("debounces moves when mouseDown hook is unavailable and avoids looping when minWidth exceeds usable width", () => {
    const sidebar = new FakeBaseWindow({ x: 600, y: 0, width: 300, height: 800 });
    const guard = new AppStripGuard(sidebar as unknown as BaseWindow);
    guard.pin({
      strip: { x: 600, y: 0, width: 300, height: 800 },
      usable: { x: 0, y: 0, width: 600, height: 800 },
    });

    const context = createWindow({ x: 100, y: 50, width: 680, height: 500 }, 680);
    context.emit("moved");
    vi.advanceTimersByTime(100);
    expect(context.setBoundsCalls).toHaveLength(0);

    vi.advanceTimersByTime(60);
    const callsAfterFirst = context.setBoundsCalls.length;
    expect(context.getBounds()).toEqual({ x: 0, y: 50, width: 680, height: 500 });

    // Further redundant moved events at the same clamped frame do not loop.
    context.emit("moved");
    vi.advanceTimersByTime(200);
    expect(context.setBoundsCalls).toHaveLength(callsAfterFirst);
  });

  it("enforces on explicitly watched BaseWindows that do not emit browser-window-created", () => {
    const sidebar = new FakeBaseWindow(RIGHT_LAYOUT.strip);
    const guard = new AppStripGuard(sidebar as unknown as BaseWindow, () => false);
    guard.pin(RIGHT_LAYOUT);

    // BaseWindow (e.g. ContextWindow) created after pin does not fire browser-window-created;
    // ContextWindow registers it directly via guard.watch(win) before showing.
    const context = new FakeBaseWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    context.visible = false;
    guard.watch(context as unknown as BaseWindow);
    expect(context.setBoundsCalls).toHaveLength(0);

    context.visible = true;
    context.emit("show");
    expect(context.getBounds()).toEqual({ x: 260, y: 100, width: 1120, height: 760 });
  });
});
