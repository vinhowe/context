import { describe, expect, it } from "vitest";
import type { BaseWindow, Rectangle, WebContentsView } from "electron";
import type { BrowserViewportLayout } from "../../shared/browser-ipc.js";
import { BrowserViewHost } from "./view-host.js";

function fakeView(name: string, log: string[]): WebContentsView {
  return {
    name,
    setBounds: (rect: Rectangle) => {
      log.push(`bounds:${name}:${rect.x},${rect.y},${rect.width}x${rect.height}`);
    },
  } as unknown as WebContentsView;
}

function fakeWindow(log: string[], size = { width: 1200, height: 800 }): BaseWindow {
  return {
    isDestroyed: () => false,
    on: () => undefined,
    getContentBounds: () => ({ x: 0, y: 0, ...size }),
    contentView: {
      addChildView: (view: { name?: string }) => {
        log.push(`add:${view.name ?? "unknown"}`);
      },
      removeChildView: (view: { name?: string }) => {
        log.push(`remove:${view.name ?? "unknown"}`);
      },
    },
  } as unknown as BaseWindow;
}

const VISIBLE_LAYOUT: BrowserViewportLayout = {
  x: 240,
  y: 44,
  rightInset: 0,
  bottomInset: 0,
  width: 960,
  height: 756,
  visible: true,
  shellOnTop: false,
};

describe("BrowserViewHost", () => {
  it("sets bounds before attaching once and makes repeated identical syncs a no-op", () => {
    const log: string[] = [];
    const shell = fakeView("shell", log);
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    const host = new BrowserViewHost(() => shell);
    host.attachHost(win, () => undefined);

    host.sync({ view: page, devtoolsView: null }, VISIBLE_LAYOUT, false);
    expect(log).toEqual(["bounds:page1:240,44,960x756", "add:page1"]);

    log.length = 0;
    host.sync({ view: page, devtoolsView: null }, VISIBLE_LAYOUT, false);
    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT }, false);
    host.syncBounds(VISIBLE_LAYOUT, false);
    expect(log).toEqual([]);
  });

  it("reorders views only when shellOnTop actually changes", () => {
    const log: string[] = [];
    const shell = fakeView("shell", log);
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    const host = new BrowserViewHost(() => shell);
    host.attachHost(win, () => undefined);

    host.sync({ view: page, devtoolsView: null }, VISIBLE_LAYOUT, false);
    log.length = 0;

    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT, shellOnTop: true }, false);
    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT, shellOnTop: true }, false);
    expect(log).toEqual(["add:shell"]);

    log.length = 0;
    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT, shellOnTop: false }, false);
    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT, shellOnTop: false }, false);
    expect(log).toEqual(["add:page1"]);
  });

  it("raises shell above a newly attached tab when shellOnTop is already true", () => {
    const log: string[] = [];
    const shell = fakeView("shell", log);
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    const host = new BrowserViewHost(() => shell);
    host.attachHost(win, () => undefined);

    host.sync({ view: page, devtoolsView: null }, { ...VISIBLE_LAYOUT, shellOnTop: true }, false);
    expect(log).toEqual(["bounds:page1:240,44,960x756", "add:page1", "add:shell"]);
  });
});
