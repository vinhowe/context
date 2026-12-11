// Manages attaching, z-ordering, and resizing one or more child WebContentsViews inside BaseWindow
// without redundant addChildView() or setBounds() calls that cause AppKit CALayer flashes on macOS.
import type { BaseWindow, Rectangle, WebContentsView } from "electron";
import type { BrowserPaneSlot, BrowserViewportLayout } from "../../shared/browser-ipc.js";
import { computeSplitBounds } from "./devtools.js";

interface SlotRectInput {
  readonly x: number;
  readonly y: number;
  readonly rightInset: number;
  readonly bottomInset: number;
  readonly width: number;
  readonly height: number;
  readonly devtoolsWidth?: number;
}

function computeTabBounds(
  slot: SlotRectInput,
  hostBounds: { readonly width: number; readonly height: number },
  htmlFullscreen: boolean,
  explicitSize: boolean,
): Rectangle {
  if (htmlFullscreen) return { x: 0, y: 0, width: hostBounds.width, height: hostBounds.height };
  const x = Math.max(0, Math.round(slot.x));
  const y = Math.max(0, Math.round(slot.y));
  const availW = Math.max(0, hostBounds.width - x);
  const availH = Math.max(0, hostBounds.height - y);
  if (explicitSize) {
    return {
      x,
      y,
      width: Math.max(0, Math.min(Math.round(slot.width), availW)),
      height: Math.max(0, Math.min(Math.round(slot.height), availH)),
    };
  }
  return {
    x,
    y,
    width: Math.max(0, Math.round(hostBounds.width - slot.x - slot.rightInset)),
    height: Math.max(0, Math.round(hostBounds.height - slot.y - slot.bottomInset)),
  };
}

export const EMPTY_VIEWPORT_LAYOUT: BrowserViewportLayout = {
  x: 0,
  y: 0,
  rightInset: 0,
  bottomInset: 0,
  width: 0,
  height: 0,
  visible: false,
  shellOnTop: false,
};

export interface MountableTabViews {
  readonly view: WebContentsView;
  readonly devtoolsView: WebContentsView | null;
  readonly slot?: BrowserPaneSlot;
}

export interface TabViewRecord {
  readonly uid?: string;
  readonly view: WebContentsView | null;
  readonly wc: { isDestroyed(): boolean } | null;
  readonly devtoolsView?: WebContentsView | null;
}

function liveDevTools(tab: TabViewRecord, allow: boolean): WebContentsView | null {
  if (!allow || !tab.devtoolsView || tab.devtoolsView.webContents.isDestroyed()) return null;
  return tab.devtoolsView;
}

function isLiveTab(tab: TabViewRecord | undefined): tab is TabViewRecord & { readonly view: WebContentsView } {
  return Boolean(tab?.view && tab.wc && !tab.wc.isDestroyed());
}

function findTabForSlot(
  tabs: ReadonlyMap<number, TabViewRecord>,
  byUid: ReadonlyMap<string, TabViewRecord>,
  slot: BrowserPaneSlot,
): TabViewRecord | undefined {
  if (slot.tabUid) {
    const byStable = byUid.get(slot.tabUid);
    if (byStable) return byStable;
  }
  return tabs.get(slot.tabId);
}

function resolveSlotTargets(
  tabs: ReadonlyMap<number, TabViewRecord>,
  slots: readonly BrowserPaneSlot[],
  htmlFullscreen: boolean,
): MountableTabViews[] {
  const byUid = new Map<string, TabViewRecord>();
  for (const tab of tabs.values()) {
    if (tab.uid) byUid.set(tab.uid, tab);
  }
  const out: MountableTabViews[] = [];
  const seen = new Set<WebContentsView>();
  for (const slot of slots) {
    const tab = findTabForSlot(tabs, byUid, slot);
    if (!isLiveTab(tab) || seen.has(tab.view)) continue;
    seen.add(tab.view);
    out.push({ view: tab.view, devtoolsView: liveDevTools(tab, slot.active && !htmlFullscreen), slot });
  }
  return out;
}

/** Resolve all visible `MountableTabViews` for either multi-pane slots or a single active tab. */
export function resolveMountableTargets(
  tabs: ReadonlyMap<number, TabViewRecord>,
  activeId: number | null,
  layout: BrowserViewportLayout,
  htmlFullscreen: boolean,
): MountableTabViews[] {
  if (!layout.visible) return [];
  if (layout.slots && layout.slots.length > 0) {
    return resolveSlotTargets(tabs, layout.slots, htmlFullscreen);
  }
  const active = activeId !== null ? tabs.get(activeId) : undefined;
  return isLiveTab(active) ? [{ view: active.view, devtoolsView: liveDevTools(active, !htmlFullscreen) }] : [];
}

type TopLayer = "shell" | "browser";

function sameRect(a: Rectangle | null | undefined, b: Rectangle | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class BrowserViewHost {
  private hostWindow: BaseWindow | null = null;
  private resizeListener: (() => void) | null = null;
  private attachedPages = new Map<WebContentsView, Rectangle>();
  private attachedDevTools: WebContentsView | null = null;
  private topLayer: TopLayer | null = null;
  private devToolsBounds: Rectangle | null = null;

  constructor(private readonly getShellView: () => WebContentsView | null) {}

  attachHost(win: BaseWindow, onResize: () => void): boolean {
    if (this.hostWindow === win) return false;
    if (this.hostWindow) this.detachHost(this.hostWindow);
    this.hostWindow = win;
    this.resizeListener = onResize;
    this.resetAttached();
    win.on("resize", onResize);
    return true;
  }

  detachHost(win: BaseWindow): void {
    if (this.hostWindow !== win) return;
    if (this.resizeListener && !win.isDestroyed()) {
      win.removeListener("resize", this.resizeListener);
    }
    this.resizeListener = null;
    this.hostWindow = null;
    this.resetAttached();
  }

  isAttachedPage(view: WebContentsView | null): boolean {
    return view !== null && this.attachedPages.has(view);
  }

  isAttachedDevTools(view: WebContentsView | null | undefined): boolean {
    return Boolean(view) && this.attachedDevTools === view;
  }

  detachDevTools(): void {
    if (this.attachedDevTools && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.attachedDevTools);
    }
    this.attachedDevTools = null;
    this.devToolsBounds = null;
  }

  detachAll(): void {
    this.detachDevTools();
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      for (const view of this.attachedPages.keys()) {
        this.hostWindow.contentView.removeChildView(view);
      }
    }
    this.attachedPages.clear();
    this.topLayer = null;
  }

  syncMany(targets: readonly MountableTabViews[], layout: BrowserViewportLayout, htmlFullscreen: boolean): void {
    const win = this.liveHost();
    if (!win || targets.length === 0 || !layout.visible) {
      this.detachAll();
      return;
    }
    const visibleTargets = this.selectVisibleTargets(targets, htmlFullscreen);
    let structureChanged = this.detachRemovedPages(win, new Set(visibleTargets.map((t) => t.view)));
    const devTools = this.layoutVisibleTargets(win, visibleTargets, layout, htmlFullscreen);
    if (devTools.changed) structureChanged = true;
    if (this.swapDevTools(win, devTools.view, devTools.bounds)) structureChanged = true;
    this.syncZOrder(win, visibleTargets, {
      dt: devTools.view,
      shellOnTop: Boolean(layout.shellOnTop),
      force: structureChanged,
    });
  }

  private selectVisibleTargets(
    targets: readonly MountableTabViews[],
    htmlFullscreen: boolean,
  ): readonly MountableTabViews[] {
    if (!htmlFullscreen) return targets;
    const primary = targets.find((t) => t.slot?.active) ?? targets[0];
    return primary ? [primary] : [];
  }

  private layoutVisibleTargets(
    win: BaseWindow,
    targets: readonly MountableTabViews[],
    layout: BrowserViewportLayout,
    htmlFullscreen: boolean,
  ): { readonly view: WebContentsView | null; readonly bounds: Rectangle | null; readonly changed: boolean } {
    const hostBounds = win.getContentBounds();
    let changed = false;
    let dtView: WebContentsView | null = null;
    let dtBounds: Rectangle | null = null;
    for (const target of targets) {
      const slot = target.slot ?? layout;
      const full = computeTabBounds(slot, hostBounds, htmlFullscreen, target.slot !== undefined);
      const split = computeSplitBounds(full, target.devtoolsView !== null, slot.devtoolsWidth, htmlFullscreen);
      if (split.page.width <= 0 || split.page.height <= 0) {
        if (this.detachPage(win, target.view)) changed = true;
        continue;
      }
      if (this.mountOrResizePage(win, target.view, split.page)) changed = true;
      if (target.devtoolsView && split.devtools) {
        dtView = target.devtoolsView;
        dtBounds = split.devtools;
      }
    }
    return { view: dtView, bounds: dtBounds, changed };
  }

  private liveHost(): BaseWindow | null {
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private resetAttached(): void {
    this.attachedPages.clear();
    this.attachedDevTools = null;
    this.topLayer = null;
    this.devToolsBounds = null;
  }

  private detachPage(win: BaseWindow, page: WebContentsView): boolean {
    if (!this.attachedPages.delete(page)) return false;
    win.contentView.removeChildView(page);
    return true;
  }

  private detachRemovedPages(win: BaseWindow, desired: ReadonlySet<WebContentsView>): boolean {
    let changed = false;
    for (const view of [...this.attachedPages.keys()]) {
      if (desired.has(view)) continue;
      win.contentView.removeChildView(view);
      this.attachedPages.delete(view);
      changed = true;
    }
    return changed;
  }

  private mountOrResizePage(win: BaseWindow, page: WebContentsView, bounds: Rectangle): boolean {
    const prev = this.attachedPages.get(page);
    if (prev) {
      if (!sameRect(prev, bounds)) {
        page.setBounds(bounds);
        this.attachedPages.set(page, bounds);
      }
      return false;
    }
    page.setBounds(bounds);
    win.contentView.addChildView(page);
    this.attachedPages.set(page, bounds);
    return true;
  }

  private swapDevTools(win: BaseWindow, dt: WebContentsView | null, bounds: Rectangle | null): boolean {
    if (this.attachedDevTools === dt) {
      if (dt && bounds && !sameRect(this.devToolsBounds, bounds)) {
        dt.setBounds(bounds);
        this.devToolsBounds = bounds;
      }
      return false;
    }
    this.detachDevTools();
    if (!dt) return true;
    if (bounds) {
      dt.setBounds(bounds);
      this.devToolsBounds = bounds;
    }
    win.contentView.addChildView(dt);
    this.attachedDevTools = dt;
    return true;
  }

  private syncZOrder(
    win: BaseWindow,
    targets: readonly MountableTabViews[],
    opts: { readonly dt: WebContentsView | null; readonly shellOnTop: boolean; readonly force: boolean },
  ): void {
    const desired: TopLayer = opts.shellOnTop ? "shell" : "browser";
    if (desired === "shell") {
      if (!opts.force && this.topLayer === "shell") return;
      const shell = this.getShellView();
      if (shell) win.contentView.addChildView(shell);
      this.topLayer = "shell";
      return;
    }
    if (this.topLayer === "shell") {
      for (const target of targets) win.contentView.addChildView(target.view);
      if (opts.dt) win.contentView.addChildView(opts.dt);
    }
    this.topLayer = "browser";
  }
}
