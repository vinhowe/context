import type { BaseWindow } from "electron";
import { describe, expect, it } from "vitest";
import { makeLoggedHost as fakeWindow, makeLoggedView as fakeView } from "$tests/test-electron-fakes";
import type { BrowserViewportLayout } from "../../shared/browser-ipc.js";
import { BrowserViewHost, resolveMountableTargets } from "./view-host.js";

const VISIBLE_LAYOUT: BrowserViewportLayout = {
  x: 240,
  y: 44,
  rightInset: 0,
  bottomInset: 0,
  width: 960,
  height: 756,
  visible: true,
  pagesHidden: false,
};

describe("BrowserViewHost", () => {
  it("sets bounds before attaching once and makes repeated identical syncs a no-op", () => {
    const log: string[] = [];
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    const host = new BrowserViewHost();
    host.attachHost(win, () => undefined);

    host.syncMany([{ view: page, devtoolsView: null }], VISIBLE_LAYOUT, false);
    expect(log).toEqual(["bounds:page1:240,44,960x756", "add:page1"]);

    log.length = 0;
    host.syncMany([{ view: page, devtoolsView: null }], VISIBLE_LAYOUT, false);
    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT }, false);
    expect(log).toEqual([]);
  });

  it("mounts two side-by-side browser panes at independent bounds and detaches removed views", () => {
    const log: string[] = [];
    const left = fakeView("left", log);
    const right = fakeView("right", log);
    const win = fakeWindow(log);
    const host = new BrowserViewHost();
    host.attachHost(win, () => undefined);

    const slotA = {
      tabUid: "u1",
      x: 240,
      y: 44,
      rightInset: 480,
      bottomInset: 0,
      width: 480,
      height: 756,
      active: true,
    };
    const slotB = {
      tabUid: "u2",
      x: 720,
      y: 44,
      rightInset: 0,
      bottomInset: 0,
      width: 480,
      height: 756,
      active: false,
    };
    host.syncMany(
      [
        { view: left, devtoolsView: null, slot: slotA },
        { view: right, devtoolsView: null, slot: slotB },
      ],
      { ...VISIBLE_LAYOUT, slots: [slotA, slotB] },
      false,
    );
    expect(log).toEqual(["bounds:left:240,44,480x756", "add:left", "bounds:right:720,44,480x756", "add:right"]);

    log.length = 0;
    host.syncMany([{ view: left, devtoolsView: null, slot: slotA }], { ...VISIBLE_LAYOUT, slots: [slotA] }, false);
    expect(log).toEqual(["remove:right"]);
  });

  it("inserts Layer 1 pages below overlayView and toggles visibility without reparenting", () => {
    const log: string[] = [];
    const shell = fakeView("shell", log);
    const overlay = fakeView("overlay", log);
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    win.contentView.addChildView(shell);
    win.contentView.addChildView(overlay);
    log.length = 0;
    const host = new BrowserViewHost();
    host.attachHost(
      win,
      () => undefined,
      () => overlay,
    );

    host.syncMany([{ view: page, devtoolsView: null }], VISIBLE_LAYOUT, false);
    expect(log).toEqual(["bounds:page1:240,44,960x756", "add:page1@1"]);
    expect(win.contentView.children).toEqual([shell, page, overlay]);
    log.length = 0;

    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT, pagesHidden: true }, false);
    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT, pagesHidden: true }, false);
    expect(log).toEqual(["visible:page1:false"]);
    expect(win.contentView.children).toEqual([shell, page, overlay]);

    log.length = 0;
    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT, pagesHidden: false }, false);
    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT, pagesHidden: false }, false);
    expect(log).toEqual(["visible:page1:true"]);
    expect(win.contentView.children).toEqual([shell, page, overlay]);
  });

  it("mounts newly attached tabs hidden at Layer 1 when pagesHidden is already true", () => {
    const log: string[] = [];
    const shell = fakeView("shell", log);
    const overlay = fakeView("overlay", log);
    const page = fakeView("page1", log);
    const win = fakeWindow(log);
    win.contentView.addChildView(shell);
    win.contentView.addChildView(overlay);
    log.length = 0;
    const host = new BrowserViewHost();
    host.attachHost(
      win,
      () => undefined,
      () => overlay,
    );

    host.syncMany([{ view: page, devtoolsView: null }], { ...VISIBLE_LAYOUT, pagesHidden: true }, false);
    expect(log).toEqual(["bounds:page1:240,44,960x756", "visible:page1:false", "add:page1@1"]);
    expect(win.contentView.children).toEqual([shell, page, overlay]);
  });

  it("removes the resize listener from the previous host window on detachHost and host switch", () => {
    const added: { win: string; cb: () => void }[] = [];
    const removed: { win: string; cb: () => void }[] = [];
    const makeTrackedWin = (name: string): BaseWindow =>
      ({
        isDestroyed: () => false,
        on: (_ev: string, cb: () => void) => added.push({ win: name, cb }),
        removeListener: (_ev: string, cb: () => void) => removed.push({ win: name, cb }),
        getContentBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }),
        contentView: { addChildView: () => undefined, removeChildView: () => undefined },
      }) as unknown as BaseWindow;

    const host = new BrowserViewHost();
    const w1 = makeTrackedWin("w1");
    const w2 = makeTrackedWin("w2");
    const onResize1 = () => undefined;
    const onResize2 = () => undefined;

    host.attachHost(w1, onResize1);
    host.attachHost(w2, onResize2);
    expect(removed).toEqual([{ win: "w1", cb: onResize1 }]);

    host.detachHost(w2);
    expect(removed).toEqual([
      { win: "w1", cb: onResize1 },
      { win: "w2", cb: onResize2 },
    ]);
    expect(added).toHaveLength(2);
  });

  it("clamps explicit multi-pane slot widths on window resize without overflowing sibling panes", () => {
    const log: string[] = [];
    const left = fakeView("left", log);
    let winSize = { width: 1200, height: 800 };
    const win = {
      isDestroyed: () => false,
      on: () => undefined,
      removeListener: () => undefined,
      getContentBounds: () => ({ x: 0, y: 0, ...winSize }),
      contentView: {
        addChildView: (view: { name?: string }) => log.push(`add:${view.name ?? "unknown"}`),
        removeChildView: (view: { name?: string }) => log.push(`remove:${view.name ?? "unknown"}`),
      },
    } as unknown as BaseWindow;

    const host = new BrowserViewHost();
    host.attachHost(win, () => undefined);

    const slotA = {
      tabUid: "u1",
      x: 240,
      y: 44,
      rightInset: 480,
      bottomInset: 0,
      width: 480,
      height: 756,
      active: true,
    };
    host.syncMany([{ view: left, devtoolsView: null, slot: slotA }], { ...VISIBLE_LAYOUT, slots: [slotA] }, false);
    log.length = 0;

    // Widening window before renderer re-measures must NOT expand slotA over the sibling pane.
    winSize = { width: 1600, height: 900 };
    host.syncMany([{ view: left, devtoolsView: null, slot: slotA }], { ...VISIBLE_LAYOUT, slots: [slotA] }, false);
    expect(log).toEqual([]);

    // Shrinking window below x + width clamps cleanly inside hostBounds.
    winSize = { width: 600, height: 500 };
    host.syncMany([{ view: left, devtoolsView: null, slot: slotA }], { ...VISIBLE_LAYOUT, slots: [slotA] }, false);
    expect(log).toEqual(["bounds:left:240,44,360x456"]);
  });

  it("resolves slot targets directly by immutable tabUid", () => {
    const log: string[] = [];
    const page = fakeView("materialized", log);
    const tabs = new Map([["stable-uid-1", { view: page, wc: { isDestroyed: () => false }, devtoolsView: null }]]);
    const slot = {
      tabUid: "stable-uid-1",
      x: 240,
      y: 44,
      rightInset: 0,
      bottomInset: 0,
      width: 960,
      height: 756,
      active: true,
    };
    const targets = resolveMountableTargets(tabs, "stable-uid-1", { ...VISIBLE_LAYOUT, slots: [slot] }, false);
    expect(targets).toHaveLength(1);
    expect(targets[0]?.view).toBe(page);
  });
});
