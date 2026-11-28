import { EventEmitter } from "node:events";
import type { BrowserWindow, Rectangle } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class FakeBrowserWindow extends EventEmitter {
  static instances: FakeBrowserWindow[] = [];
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
    FakeBrowserWindow.instances.push(this);
  }

  static getAllWindows(): FakeBrowserWindow[] {
    return FakeBrowserWindow.instances.filter((w) => !w.destroyed);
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
  BrowserWindow: FakeBrowserWindow,
}));

const { CompanionStripGuard, aboveFloor, overlapsStrip, slideOut, targetFor } = await import("./strip-guard.js");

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

describe("CompanionStripGuard", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeBrowserWindow.instances = [];
    appBus.removeAllListeners();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createWindow(bounds: Rectangle, minWidth = 0): FakeBrowserWindow {
    const win = new FakeBrowserWindow(bounds, minWidth);
    appBus.emit("browser-window-created", {}, win);
    return win;
  }

  it("waits until mouse release before pulling Agents out of the right strip, and falls back to slideOut on minWidth", () => {
    let mousePressed = false;
    const sidebar = new FakeBrowserWindow(RIGHT_LAYOUT.strip);
    const guard = new CompanionStripGuard(sidebar as unknown as BrowserWindow, () => mousePressed);
    guard.pin(RIGHT_LAYOUT);

    // Agents window has minWidth 680. Drag it onto the right strip at x=980 (remaining width 400 < 680 minWidth).
    const agents = createWindow({ x: 200, y: 100, width: 700, height: 760 }, 680);
    mousePressed = true;
    agents.bounds = { x: 980, y: 100, width: 700, height: 760 };
    agents.emit("moved");

    // Must not fight the live drag while mouse button stays pressed.
    vi.advanceTimersByTime(300);
    expect(agents.getBounds().x).toBe(980);

    // Release mouse -> snaps clear, sliding out because minWidth 680 refused shrinking to 400.
    mousePressed = false;
    vi.advanceTimersByTime(60);
    expect(agents.getBounds()).toEqual({ x: 700, y: 100, width: 680, height: 760 });
    expect(overlapsStrip(agents.getBounds(), RIGHT_LAYOUT.strip)).toBe(false);
  });

  it("enforces on show, excludes sidebar/hidden/minimized/fullscreen windows, and restores on unpin", () => {
    const sidebar = new FakeBrowserWindow(RIGHT_LAYOUT.strip);
    const guard = new CompanionStripGuard(sidebar as unknown as BrowserWindow, () => false);
    guard.pin(RIGHT_LAYOUT);

    // Hidden pre-warmed Agents overlapping the strip is left untouched until shown.
    const agents = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    agents.visible = false;
    guard.pin(RIGHT_LAYOUT);
    expect(agents.getBounds().x).toBe(900);

    // Showing it clamps immediately without waiting.
    agents.visible = true;
    agents.emit("show");
    expect(agents.getBounds()).toEqual({ x: 260, y: 100, width: 1120, height: 760 });

    // Sidebar itself is never moved.
    expect(sidebar.setBoundsCalls).toHaveLength(0);

    // Fullscreen & minimized companion windows are skipped.
    const fsWin = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    fsWin.fullscreen = true;
    fsWin.emit("moved");
    vi.advanceTimersByTime(100);
    expect(fsWin.setBoundsCalls).toHaveLength(0);

    // Unpin restores Agents to its pre-adjustment bounds because user hasn't moved it since.
    guard.unpin(true);
    expect(agents.getBounds()).toEqual({ x: 900, y: 100, width: 1120, height: 760 });
  });

  it("does not restore on unpin when the user moved the window afterward or restore is false", () => {
    const sidebar = new FakeBrowserWindow(RIGHT_LAYOUT.strip);
    const guard = new CompanionStripGuard(sidebar as unknown as BrowserWindow, () => false);
    const agents = createWindow({ x: 900, y: 100, width: 1120, height: 760 }, 680);
    guard.pin(RIGHT_LAYOUT);
    expect(agents.getBounds().x).toBe(260);

    // User manually moves it elsewhere clear of the strip.
    agents.bounds = { x: 100, y: 120, width: 1120, height: 760 };
    agents.emit("moved");
    vi.advanceTimersByTime(10);

    guard.unpin(true);
    expect(agents.getBounds()).toEqual({ x: 100, y: 120, width: 1120, height: 760 });
  });

  it("debounces moves when mouseDown hook is unavailable and avoids looping when minWidth exceeds usable width", () => {
    const sidebar = new FakeBrowserWindow({ x: 600, y: 0, width: 300, height: 800 });
    const guard = new CompanionStripGuard(sidebar as unknown as BrowserWindow);
    guard.pin({
      strip: { x: 600, y: 0, width: 300, height: 800 },
      usable: { x: 0, y: 0, width: 600, height: 800 },
    });

    const agents = createWindow({ x: 100, y: 50, width: 680, height: 500 }, 680);
    agents.emit("moved");
    vi.advanceTimersByTime(100);
    expect(agents.setBoundsCalls).toHaveLength(0);

    vi.advanceTimersByTime(60);
    const callsAfterFirst = agents.setBoundsCalls.length;
    expect(agents.getBounds()).toEqual({ x: 0, y: 50, width: 680, height: 500 });

    // Further redundant moved events at the same clamped frame do not loop.
    agents.emit("moved");
    vi.advanceTimersByTime(200);
    expect(agents.setBoundsCalls).toHaveLength(callsAfterFirst);
  });
});
