// Manages attaching, hiding, and resizing Layer 1 browser WebContentsViews inside BaseWindow's
// static 3-layer stack (Layer 0 opaque shellView -> Layer 1 browser views -> Layer 2 overlayView).
// Never reparents views on overlay open/close, avoiding AppKit CALayer flashes and GPU stalls.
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
  pagesHidden: false,
};

export interface MountableTabViews {
  readonly view: WebContentsView;
  readonly devtoolsView: WebContentsView | null;
  readonly slot?: BrowserPaneSlot;
}

export interface TabViewRecord {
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

function resolveSlotTargets(
  tabs: ReadonlyMap<string, TabViewRecord>,
  slots: readonly BrowserPaneSlot[],
  htmlFullscreen: boolean,
): MountableTabViews[] {
  const out: MountableTabViews[] = [];
  const seen = new Set<WebContentsView>();
  for (const slot of slots) {
    const tab = tabs.get(slot.tabUid);
    if (!isLiveTab(tab) || seen.has(tab.view)) continue;
    seen.add(tab.view);
    out.push({ view: tab.view, devtoolsView: liveDevTools(tab, slot.active && !htmlFullscreen), slot });
  }
  return out;
}

/** Resolve all visible `MountableTabViews` for either multi-pane slots or a single active tab. */
export function resolveMountableTargets(
  tabs: ReadonlyMap<string, TabViewRecord>,
  activeUid: string | null,
  layout: BrowserViewportLayout,
  htmlFullscreen: boolean,
): MountableTabViews[] {
  if (!layout.visible) return [];
  if (layout.slots && layout.slots.length > 0) {
    return resolveSlotTargets(tabs, layout.slots, htmlFullscreen);
  }
  const active = activeUid !== null ? tabs.get(activeUid) : undefined;
  return isLiveTab(active) ? [{ view: active.view, devtoolsView: liveDevTools(active, !htmlFullscreen) }] : [];
}

function sameRect(a: Rectangle | null | undefined, b: Rectangle | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class BrowserViewHost {
  private hostWindow: BaseWindow | null = null;
  private resizeListener: (() => void) | null = null;
  private getOverlayView: (() => WebContentsView | null) | null = null;
  private attachedPages = new Map<WebContentsView, Rectangle>();
  private attachedDevTools: WebContentsView | null = null;
  private pagesHidden = false;
  private devToolsBounds: Rectangle | null = null;

  attachHost(win: BaseWindow, onResize: () => void, getOverlayView?: () => WebContentsView | null): boolean {
    if (this.hostWindow === win) {
      if (getOverlayView) this.getOverlayView = getOverlayView;
      return false;
    }
    if (this.hostWindow) this.detachHost(this.hostWindow);
    this.hostWindow = win;
    this.resizeListener = onResize;
    this.getOverlayView = getOverlayView ?? null;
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
    this.getOverlayView = null;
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
      if (this.pagesHidden) this.attachedDevTools.setVisible(true);
      this.hostWindow.contentView.removeChildView(this.attachedDevTools);
    }
    this.attachedDevTools = null;
    this.devToolsBounds = null;
  }

  detachAll(): void {
    this.detachDevTools();
    if (this.hostWindow && !this.hostWindow.isDestroyed()) {
      for (const view of this.attachedPages.keys()) {
        if (this.pagesHidden) view.setVisible(true);
        this.hostWindow.contentView.removeChildView(view);
      }
    }
    this.attachedPages.clear();
    this.pagesHidden = false;
  }

  syncMany(targets: readonly MountableTabViews[], layout: BrowserViewportLayout, htmlFullscreen: boolean): void {
    const win = this.liveHost();
    if (!win || targets.length === 0 || !layout.visible) {
      this.detachAll();
      return;
    }
    const visibleTargets = this.selectVisibleTargets(targets, htmlFullscreen);
    const hidden = Boolean(layout.pagesHidden);
    this.detachRemovedPages(win, new Set(visibleTargets.map((t) => t.view)));
    this.syncVisibility(hidden);
    const devTools = this.layoutVisibleTargets(win, visibleTargets, layout, htmlFullscreen, hidden);
    this.swapDevTools(win, devTools.view, devTools.bounds, hidden);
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
    hidden: boolean,
  ): { readonly view: WebContentsView | null; readonly bounds: Rectangle | null } {
    const hostBounds = win.getContentBounds();
    let dtView: WebContentsView | null = null;
    let dtBounds: Rectangle | null = null;
    for (const target of targets) {
      const slot = target.slot ?? layout;
      const full = computeTabBounds(slot, hostBounds, htmlFullscreen, target.slot !== undefined);
      const split = computeSplitBounds(full, target.devtoolsView !== null, slot.devtoolsWidth, htmlFullscreen);
      if (split.page.width <= 0 || split.page.height <= 0) {
        this.detachPage(win, target.view);
        continue;
      }
      this.mountOrResizePage(win, target.view, split.page, hidden);
      if (target.devtoolsView && split.devtools) {
        dtView = target.devtoolsView;
        dtBounds = split.devtools;
      }
    }
    return { view: dtView, bounds: dtBounds };
  }

  private liveHost(): BaseWindow | null {
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private resetAttached(): void {
    this.attachedPages.clear();
    this.attachedDevTools = null;
    this.pagesHidden = false;
    this.devToolsBounds = null;
  }

  private layer1InsertIndex(win: BaseWindow): number | undefined {
    const overlay = this.getOverlayView?.();
    if (!overlay) return undefined;
    const children = win.contentView.children;
    if (!Array.isArray(children)) return undefined;
    const idx = children.indexOf(overlay);
    return idx >= 0 ? idx : undefined;
  }

  private addChildInLayer1(win: BaseWindow, view: WebContentsView): void {
    const idx = this.layer1InsertIndex(win);
    if (idx !== undefined) win.contentView.addChildView(view, idx);
    else win.contentView.addChildView(view);
  }

  private detachPage(win: BaseWindow, page: WebContentsView): boolean {
    if (!this.attachedPages.delete(page)) return false;
    if (this.pagesHidden) page.setVisible(true);
    win.contentView.removeChildView(page);
    return true;
  }

  private detachRemovedPages(win: BaseWindow, desired: ReadonlySet<WebContentsView>): boolean {
    let changed = false;
    for (const view of [...this.attachedPages.keys()]) {
      if (desired.has(view)) continue;
      if (this.pagesHidden) view.setVisible(true);
      win.contentView.removeChildView(view);
      this.attachedPages.delete(view);
      changed = true;
    }
    return changed;
  }

  private mountOrResizePage(win: BaseWindow, page: WebContentsView, bounds: Rectangle, hidden: boolean): boolean {
    const prev = this.attachedPages.get(page);
    if (prev) {
      if (!sameRect(prev, bounds)) {
        page.setBounds(bounds);
        this.attachedPages.set(page, bounds);
      }
      return false;
    }
    page.setBounds(bounds);
    if (hidden) page.setVisible(false);
    this.addChildInLayer1(win, page);
    this.attachedPages.set(page, bounds);
    return true;
  }

  private swapDevTools(
    win: BaseWindow,
    dt: WebContentsView | null,
    bounds: Rectangle | null,
    hidden: boolean,
  ): boolean {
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
    if (hidden) dt.setVisible(false);
    this.addChildInLayer1(win, dt);
    this.attachedDevTools = dt;
    return true;
  }

  private syncVisibility(hidden: boolean): void {
    if (this.pagesHidden === hidden) return;
    this.pagesHidden = hidden;
    for (const view of this.attachedPages.keys()) view.setVisible(!hidden);
    if (this.attachedDevTools) this.attachedDevTools.setVisible(!hidden);
  }
}
