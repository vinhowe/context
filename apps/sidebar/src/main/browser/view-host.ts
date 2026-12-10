// Manages attaching, z-ordering, and resizing child WebContentsViews inside the BaseWindow
// without redundant addChildView() or setBounds() calls that cause AppKit CALayer flashes on macOS.
import type { BaseWindow, Rectangle, WebContentsView } from "electron";
import type { BrowserViewportLayout } from "../../shared/browser-ipc.js";
import { computeSplitBounds } from "./devtools.js";

function computeTabBounds(
  layout: BrowserViewportLayout,
  hostBounds: { readonly width: number; readonly height: number },
  htmlFullscreen: boolean,
): Rectangle {
  if (htmlFullscreen) return { x: 0, y: 0, width: hostBounds.width, height: hostBounds.height };
  return {
    x: Math.round(layout.x),
    y: Math.round(layout.y),
    width: Math.max(0, Math.round(hostBounds.width - layout.x - layout.rightInset)),
    height: Math.max(0, Math.round(hostBounds.height - layout.y - layout.bottomInset)),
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
}

type TopLayer = "shell" | "browser";

function sameRect(a: Rectangle | null, b: Rectangle | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class BrowserViewHost {
  private hostWindow: BaseWindow | null = null;
  private resizeListener: (() => void) | null = null;
  private attachedPage: WebContentsView | null = null;
  private attachedDevTools: WebContentsView | null = null;
  private topLayer: TopLayer | null = null;
  private pageBounds: Rectangle | null = null;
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
    return view !== null && this.attachedPage === view;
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
    if (this.attachedPage && this.hostWindow && !this.hostWindow.isDestroyed()) {
      this.hostWindow.contentView.removeChildView(this.attachedPage);
    }
    this.attachedPage = null;
    this.pageBounds = null;
    this.topLayer = null;
  }

  syncBounds(layout: BrowserViewportLayout, htmlFullscreen: boolean): void {
    const win = this.liveHost();
    if (!win || !this.attachedPage || !layout.visible) return;
    const full = computeTabBounds(layout, win.getContentBounds(), htmlFullscreen);
    const split = computeSplitBounds(full, this.attachedDevTools !== null, layout.devtoolsWidth, htmlFullscreen);
    if (!sameRect(this.pageBounds, split.page)) {
      this.attachedPage.setBounds(split.page);
      this.pageBounds = split.page;
    }
    if (this.attachedDevTools && split.devtools && !sameRect(this.devToolsBounds, split.devtools)) {
      this.attachedDevTools.setBounds(split.devtools);
      this.devToolsBounds = split.devtools;
    }
  }

  sync(target: MountableTabViews | null, layout: BrowserViewportLayout, htmlFullscreen: boolean): void {
    const win = this.liveHost();
    if (!win || !target || !layout.visible) {
      this.detachAll();
      return;
    }
    const full = computeTabBounds(layout, win.getContentBounds(), htmlFullscreen);
    const split = computeSplitBounds(full, target.devtoolsView !== null, layout.devtoolsWidth, htmlFullscreen);
    this.swapPage(win, target.view, split.page);
    this.swapDevTools(win, target.devtoolsView, split.devtools);
    this.syncZOrder(win, target, Boolean(layout.shellOnTop));
  }

  private liveHost(): BaseWindow | null {
    return this.hostWindow && !this.hostWindow.isDestroyed() ? this.hostWindow : null;
  }

  private resetAttached(): void {
    this.attachedPage = null;
    this.attachedDevTools = null;
    this.topLayer = null;
    this.pageBounds = null;
    this.devToolsBounds = null;
  }

  private swapPage(win: BaseWindow, page: WebContentsView, bounds: Rectangle): void {
    if (this.attachedPage === page) {
      if (!sameRect(this.pageBounds, bounds)) {
        page.setBounds(bounds);
        this.pageBounds = bounds;
      }
      return;
    }
    this.detachAll();
    // Apply bounds before adding to contentView so AppKit never composites a 0x0 frame.
    page.setBounds(bounds);
    win.contentView.addChildView(page);
    this.attachedPage = page;
    this.pageBounds = bounds;
    this.topLayer = "browser";
  }

  private swapDevTools(win: BaseWindow, dt: WebContentsView | null, bounds: Rectangle | null): void {
    if (this.attachedDevTools === dt) {
      if (dt && bounds && !sameRect(this.devToolsBounds, bounds)) {
        dt.setBounds(bounds);
        this.devToolsBounds = bounds;
      }
      return;
    }
    this.detachDevTools();
    if (!dt) return;
    if (bounds) {
      dt.setBounds(bounds);
      this.devToolsBounds = bounds;
    }
    win.contentView.addChildView(dt);
    this.attachedDevTools = dt;
    this.topLayer = "browser";
  }

  private syncZOrder(win: BaseWindow, target: MountableTabViews, shellOnTop: boolean): void {
    const desired: TopLayer = shellOnTop ? "shell" : "browser";
    if (this.topLayer === desired) return;
    if (desired === "shell") {
      const shell = this.getShellView();
      if (shell) win.contentView.addChildView(shell);
    } else {
      win.contentView.addChildView(target.view);
      if (target.devtoolsView) win.contentView.addChildView(target.devtoolsView);
    }
    this.topLayer = desired;
  }
}
