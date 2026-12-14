// The primary Context window: a real, resizable macOS BaseWindow with a static 3-layer view stack:
//   Layer 0 (bottom, opaque):   `shell` WebContentsView (#context) — sidebar, headers, non-browser panes
//   Layer 1 (middle, static):   Browser & DevTools WebContentsViews (inserted below `overlay`, never reparented)
//   Layer 2 (top, transparent): Pre-warmed `overlay` WebContentsView (#overlay) — toggled via setVisible()
// Pre-warmed hidden after the Sidebar loads so opening is instant; closing hides it so running
// sessions and the live issues stream stay warm; bounds persist in `context-window.json`.
import {
  app,
  BaseWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  shell as electronShell,
  WebContentsView,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type Rectangle,
  type WebContents,
} from "electron";
import { join } from "node:path";
import type {
  ContextOverlayBounds,
  ContextOverlayEvent,
  ContextOverlayPresented,
  ContextOverlayRectBounds,
  ContextOverlayUpdate,
} from "$shared/context-overlay";
import type { ContextAgentNotification, ContextOpenTarget } from "$shared/ipc";
import { recordBreadcrumb, watchRenderer } from "./diag.js";
import { guardWidgetSubframeNavigations } from "./pages.js";
import { SessionStore } from "./session.js";

const WIDTH = 1120;
const HEIGHT = 760;
const OVERLAY_REVEAL_FALLBACK_MS = 50;

interface Kept {
  bounds?: Rectangle;
  shown?: boolean;
  focused?: boolean;
}

const surfaceColor = () => (nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa");

const CONTEXT_OPEN_KINDS = new Set([
  "focus",
  "outliner",
  "canvas",
  "browser",
  "extensions",
  "providers",
  "thread",
  "draft",
  "issues",
]);

function isTogglePinInput(input: Electron.Input): boolean {
  return input.type === "keyDown" && input.meta && input.shift && !input.alt && input.key.toLowerCase() === "p";
}

function isContextOpenTarget(value: unknown): value is ContextOpenTarget {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  return typeof value.kind === "string" && CONTEXT_OPEN_KINDS.has(value.kind);
}

function isAgentNotification(value: unknown): value is ContextAgentNotification {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.key === "string" &&
    typeof r.environmentId === "string" &&
    typeof r.threadId === "string" &&
    typeof r.title === "string" &&
    typeof r.body === "string"
  );
}

function parseSafeWebUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

function parseMailtoAddress(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "mailto:") return null;
    const address = decodeURIComponent(parsed.pathname).trim();
    return address.length > 0 ? address : null;
  } catch {
    return null;
  }
}

function buildShellContextMenu(wc: WebContents, params: ContextMenuParams): MenuItemConstructorOptions[] {
  const template: MenuItemConstructorOptions[] = [];

  if (params.misspelledWord) {
    for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
      template.push({
        label: suggestion,
        click: () => {
          if (!wc.isDestroyed()) wc.replaceMisspelling(suggestion);
        },
      });
    }
    if (params.dictionarySuggestions.length === 0) {
      template.push({ label: "No suggestions", enabled: false });
    }
    template.push({ type: "separator" });
  }

  const safeLinkUrl = parseSafeWebUrl(params.linkURL);
  if (safeLinkUrl) {
    template.push(
      {
        label: "Copy Link",
        click: () => {
          void clipboard.writeText(safeLinkUrl);
        },
      },
      { type: "separator" },
    );
  }

  const mailtoAddress = parseMailtoAddress(params.linkURL);
  if (mailtoAddress) {
    template.push(
      {
        label: "Copy Email Address",
        click: () => {
          void clipboard.writeText(mailtoAddress);
        },
      },
      { type: "separator" },
    );
  }

  if (params.mediaType === "image") {
    template.push(
      {
        label: "Copy Image",
        click: () => {
          if (!wc.isDestroyed()) wc.copyImageAt(params.x, params.y);
        },
      },
      { type: "separator" },
    );
  }

  template.push(
    { role: "cut", label: "Cut", enabled: params.editFlags.canCut },
    { role: "copy", label: "Copy", enabled: params.editFlags.canCopy },
    { role: "paste", label: "Paste", enabled: params.editFlags.canPaste },
    { role: "selectAll", label: "Select All", enabled: params.editFlags.canSelectAll },
  );

  return template;
}

function isOverlayRectBounds(value: unknown): value is ContextOverlayRectBounds {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  const r = value as Record<string, unknown>;
  return (
    r.kind === "rect" &&
    typeof r.x === "number" &&
    typeof r.y === "number" &&
    typeof r.width === "number" &&
    typeof r.height === "number"
  );
}

function isOverlayBounds(value: unknown): value is ContextOverlayBounds {
  if (typeof value !== "object" || value === null || !("kind" in value)) return false;
  return (value as Record<string, unknown>).kind === "full" || isOverlayRectBounds(value);
}

function isOverlayUpdate(value: unknown): value is ContextOverlayUpdate {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  if (
    typeof r.seq !== "number" ||
    typeof r.focus !== "boolean" ||
    !isOverlayBounds(r.bounds) ||
    typeof r.surface !== "object" ||
    r.surface === null
  ) {
    return false;
  }
  const kind = (r.surface as Record<string, unknown>).kind;
  if (typeof kind !== "string") return false;
  if (kind !== "none" && !r.focus && !isOverlayRectBounds(r.bounds)) return false;
  return true;
}

function isOverlayPresented(value: unknown): value is ContextOverlayPresented {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.seq === "number" && typeof r.visible === "boolean" && (r.bounds === undefined || isOverlayBounds(r.bounds))
  );
}

function isOverlayEvent(value: unknown): value is ContextOverlayEvent {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return typeof r.target === "string";
}

function computeOverlayRect(win: BaseWindow, bounds: ContextOverlayBounds): Rectangle {
  const { width, height } = win.getContentBounds();
  if (bounds.kind === "full") return { x: 0, y: 0, width, height };
  const x = Math.max(0, Math.min(Math.round(bounds.x), Math.max(0, width - 1)));
  const y = Math.max(0, Math.min(Math.round(bounds.y), Math.max(0, height - 1)));
  const w = Math.max(1, Math.min(Math.round(bounds.width), Math.max(1, width - x)));
  const h = Math.max(1, Math.min(Math.round(bounds.height), Math.max(1, height - y)));
  return { x, y, width: w, height: h };
}

function sameRect(a: Rectangle | null, b: Rectangle): boolean {
  return a !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export class ContextWindow {
  private win: BaseWindow | null = null;
  private shell: WebContentsView | null = null;
  private overlay: WebContentsView | null = null;
  private bounds: Rectangle | undefined;
  private keptShown = false;
  private keptFocused = false;
  /** Optional float-on-top toggle (⌘⇧P). Defaults to false so Context behaves like a normal macOS window. */
  private pinned = false;
  private minimized = false;
  private pending: ContextOpenTarget | null = null;
  private readyToShow = false;
  private rendererReady = false;
  private overlayReady = false;
  private showWhenReady: "focus" | "inactive" | false = false;
  private quitting = false;
  private overlayVisible = false;
  private overlayFocused = false;
  private overlayBrowserActive = false;
  private overlayBounds: ContextOverlayBounds = { kind: "full" };
  private lastOverlayRect: Rectangle | null = null;
  private overlayShellUpdate: ContextOverlayUpdate | null = null;
  private overlayRevealTimer: ReturnType<typeof setTimeout> | null = null;
  private overlayFocusListener: ((focused: boolean) => boolean) | null = null;
  private readonly activeNotifications = new Map<string, { readonly note: Notification; readonly title: string }>();
  private readonly session: SessionStore<Kept>;

  constructor(
    private readonly o: {
      preload: string;
      page: string;
      dir: string;
      onVisibilityChange: () => void;
      onWindowCreated?: (win: BaseWindow) => void;
      onBeforeInput?: (event: Electron.Event, input: Electron.Input) => boolean;
      onClearNotifications?: (title?: string) => void;
    },
  ) {
    this.session = new SessionStore(join(o.dir, "context-window.json"), "context", () => this.snapshot());
    this.loadState();
    app.on("before-quit", (e) => {
      if (!e.defaultPrevented) {
        this.quitting = true;
        this.dismissAllNotifications();
      }
    });
    ipcMain.on("context:open", (_e, target: unknown) => {
      this.show(isContextOpenTarget(target) ? target : { kind: "focus" });
    });
    ipcMain.on("context:notify", (_e, payload: unknown) => {
      if (!Notification.isSupported() || !isAgentNotification(payload)) return;
      this.dismissNotification(payload.key, payload.title);
      const n = new Notification({ title: payload.title, body: payload.body });
      this.activeNotifications.set(payload.key, { note: n, title: payload.title });
      n.on("close", () => {
        if (this.activeNotifications.get(payload.key)?.note === n) this.activeNotifications.delete(payload.key);
      });
      n.on("click", () => {
        this.dismissNotification(payload.key, payload.title);
        this.show({ kind: "thread", environmentId: payload.environmentId, threadId: payload.threadId });
      });
      n.show();
    });
    ipcMain.on("context:notify-dismiss", (_e, key: unknown, title: unknown) => {
      if (typeof key !== "string" || key.length === 0) return;
      this.dismissNotification(key, typeof title === "string" && title.length > 0 ? title : undefined);
    });
    ipcMain.on("context:ready", (e) => {
      const wc = this.shellWebContents();
      if (this.win && !this.win.isDestroyed() && wc && e.sender === wc) {
        this.onRendererReady(this.win);
      }
    });
    ipcMain.on("context-overlay:ready", (e) => {
      const wc = this.overlayWebContents();
      if (wc && e.sender === wc) {
        this.overlayReady = true;
        if (this.overlayShellUpdate) {
          wc.setBackgroundThrottling(false);
          wc.send("context-overlay:update", this.overlayShellUpdate);
        } else if (!this.overlayVisible && !this.overlayBrowserActive) {
          wc.setBackgroundThrottling(true);
        }
      }
    });
    ipcMain.on("context-overlay:update", (e, payload: unknown) => {
      const wc = this.shellWebContents();
      if (!wc || e.sender !== wc || !isOverlayUpdate(payload)) return;
      this.handleShellOverlayUpdate(payload);
    });
    ipcMain.on("context-overlay:presented", (e, payload: unknown) => {
      const wc = this.overlayWebContents();
      if (!wc || e.sender !== wc || !isOverlayPresented(payload)) return;
      this.handleOverlayPresented(payload);
    });
    ipcMain.on("context-overlay:event", (e, payload: unknown) => {
      const wc = this.overlayWebContents();
      if (!wc || e.sender !== wc || !isOverlayEvent(payload)) return;
      this.shellWebContents()?.send("context-overlay:event", payload);
    });
  }

  baseWindow(): BaseWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  shellView(): WebContentsView | null {
    return this.win && !this.win.isDestroyed() && this.shell && !this.shell.webContents.isDestroyed()
      ? this.shell
      : null;
  }

  shellWebContents(): WebContents | null {
    return this.shellView()?.webContents ?? null;
  }

  overlayView(): WebContentsView | null {
    return this.win && !this.win.isDestroyed() && this.overlay && !this.overlay.webContents.isDestroyed()
      ? this.overlay
      : null;
  }

  overlayWebContents(): WebContents | null {
    return this.overlayView()?.webContents ?? null;
  }

  isOverlayVisible(): boolean {
    return this.overlayVisible;
  }

  isOverlayFocused(): boolean {
    return this.overlayVisible && this.overlayFocused;
  }

  setOverlayFocusListener(listener: ((focused: boolean) => boolean) | null): void {
    this.overlayFocusListener = listener;
  }

  setBrowserOverlayActive(active: boolean, focus = true): void {
    this.overlayBrowserActive = active;
    if (active) {
      this.clearOverlayRevealTimer();
      this.showOverlayView({ kind: "full" }, focus);
      return;
    }
    const shell = this.overlayShellUpdate;
    if (shell && shell.surface.kind !== "none") {
      this.showOverlayView(shell.bounds, shell.focus);
      return;
    }
    this.hideOverlayView();
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  isMinimized(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && (this.minimized || this.win.isMinimized()));
  }

  send(channel: string, payload: unknown): void {
    this.shellWebContents()?.send(channel, payload);
  }

  sendOverlay(channel: string, payload: unknown): void {
    this.overlayWebContents()?.send(channel, payload);
  }

  togglePin(): void {
    this.pinned = !this.pinned;
    if (this.win && !this.win.isDestroyed()) this.win.setAlwaysOnTop(this.pinned, "floating");
  }

  /** Reopen the window as it was before restart (focused or inactive). Returns true if restored. */
  restore(): boolean {
    if (!this.keptShown) return false;
    const win = this.window();
    this.setThrottling(false);
    const mode = this.keptFocused ? "focus" : "inactive";
    if (this.readyToShow) {
      if (mode === "focus") this.raise(win);
      else this.showInactive(win);
    } else {
      this.showWhenReady = mode;
    }
    return true;
  }

  /** Pre-create the hidden window in the background so the first `gi` / `ga` opens immediately. */
  warm(): void {
    if (this.win && !this.win.isDestroyed()) return;
    this.window();
  }

  show(target: ContextOpenTarget = { kind: "focus" }): void {
    const win = this.window();
    this.setThrottling(false);
    if (this.rendererReady) this.navigate(target);
    else if (target.kind !== "focus") this.pending = target;
    if (this.readyToShow) this.raise(win);
    else this.showWhenReady = "focus";
  }

  private setThrottling(throttled: boolean): void {
    this.shellWebContents()?.setBackgroundThrottling(throttled);
    const keepOverlayAwake =
      !throttled && (this.overlayVisible || this.overlayBrowserActive || this.overlayShellUpdate !== null);
    this.overlayWebContents()?.setBackgroundThrottling(!keepOverlayAwake);
  }

  private clearOverlayRevealTimer(): void {
    if (!this.overlayRevealTimer) return;
    clearTimeout(this.overlayRevealTimer);
    this.overlayRevealTimer = null;
  }

  private handleShellOverlayUpdate(update: ContextOverlayUpdate): void {
    if (update.surface.kind === "none") {
      this.overlayShellUpdate = null;
      this.clearOverlayRevealTimer();
      this.overlayWebContents()?.send("context-overlay:update", update);
      if (!this.overlayBrowserActive) this.hideOverlayView();
      return;
    }
    const prev = this.overlayShellUpdate;
    this.overlayShellUpdate = update;
    if (this.overlayReady) {
      const wc = this.overlayWebContents();
      wc?.setBackgroundThrottling(false);
      wc?.send("context-overlay:update", update);
    }
    if (this.overlayBrowserActive) return;
    // Wait for `#overlay`'s post-render `presented` ack on initial reveal AND on in-place updates
    // to a rect-bounded surface so estimated shell bounds never ping-pong against measured DOM bounds.
    const sameRectSurface =
      this.overlayVisible && prev?.surface.kind === update.surface.kind && update.bounds.kind === "rect";
    if (this.overlayVisible && !sameRectSurface) {
      this.clearOverlayRevealTimer();
      this.showOverlayView(update.bounds, update.focus);
      return;
    }
    this.clearOverlayRevealTimer();
    this.overlayRevealTimer = setTimeout(() => {
      this.overlayRevealTimer = null;
      const current = this.overlayShellUpdate;
      if (current && current.surface.kind !== "none" && !this.overlayBrowserActive) {
        this.showOverlayView(current.bounds, current.focus);
      }
    }, OVERLAY_REVEAL_FALLBACK_MS);
  }

  private handleOverlayPresented(ack: ContextOverlayPresented): void {
    this.clearOverlayRevealTimer();
    if (this.overlayBrowserActive) {
      this.showOverlayView({ kind: "full" }, true);
      return;
    }
    const current = this.overlayShellUpdate;
    if (!current || current.surface.kind === "none" || ack.seq < current.seq) return;
    if (!ack.visible) {
      this.hideOverlayView();
      return;
    }
    const resolvedBounds = ack.bounds && (current.focus || ack.bounds.kind === "rect") ? ack.bounds : current.bounds;
    this.showOverlayView(resolvedBounds, current.focus);
  }

  private showOverlayView(bounds: ContextOverlayBounds, focus: boolean): void {
    const win = this.baseWindow();
    const overlay = this.overlayView();
    if (!win || !overlay) return;
    overlay.webContents.setBackgroundThrottling(false);
    this.overlayBounds = bounds;
    const rect = computeOverlayRect(win, bounds);
    if (!sameRect(this.lastOverlayRect, rect)) {
      overlay.setBounds(rect);
      this.lastOverlayRect = rect;
    }
    if (!this.overlayVisible) {
      overlay.setVisible(true);
      this.overlayVisible = true;
    }
    const wasFocused = this.overlayFocused;
    this.overlayFocused = focus;
    if (focus && win.isFocused() && !overlay.webContents.isFocused()) {
      overlay.webContents.focus();
    }
    if (wasFocused !== focus) {
      this.overlayFocusListener?.(focus);
    }
  }

  private hideOverlayView(): void {
    this.clearOverlayRevealTimer();
    const overlay = this.overlayView();
    if (overlay && this.overlayVisible) {
      overlay.setVisible(false);
    }
    overlay?.webContents.setBackgroundThrottling(true);
    this.overlayVisible = false;
    const wasFocused = this.overlayFocused || Boolean(overlay?.webContents.isFocused());
    this.overlayFocused = false;
    if (wasFocused) {
      const restoredBrowser = this.overlayFocusListener?.(false) ?? false;
      const win = this.baseWindow();
      if (!restoredBrowser && win?.isFocused()) {
        this.shellWebContents()?.focus();
      }
    }
  }

  private navigate(target: ContextOpenTarget): void {
    if (target.kind !== "focus") this.shellWebContents()?.send("context:navigate", target);
  }

  private onReadyToShow(win: BaseWindow): void {
    this.readyToShow = true;
    const mode = this.showWhenReady;
    this.showWhenReady = false;
    if (mode === "focus") this.raise(win);
    else if (mode === "inactive") this.showInactive(win);
    else this.maybeThrottleHidden(win);
  }

  private onRendererReady(win: BaseWindow): void {
    this.rendererReady = true;
    if (this.pending) this.navigate(this.pending);
    this.pending = null;
    this.maybeThrottleHidden(win);
  }

  private maybeThrottleHidden(win: BaseWindow): void {
    if (this.readyToShow && this.rendererReady && !this.showWhenReady && !win.isVisible() && !win.isDestroyed()) {
      this.setThrottling(true);
    }
  }

  private resetWindow(): void {
    this.clearOverlayRevealTimer();
    this.win = null;
    this.shell = null;
    this.overlay = null;
    this.minimized = false;
    this.readyToShow = false;
    this.rendererReady = false;
    this.overlayReady = false;
    this.showWhenReady = false;
    this.pending = null;
    this.overlayVisible = false;
    this.overlayFocused = false;
    this.overlayBrowserActive = false;
    this.overlayBounds = { kind: "full" };
    this.lastOverlayRect = null;
    this.overlayShellUpdate = null;
  }

  private showInactive(win: BaseWindow): void {
    if (win.isDestroyed()) return;
    this.setThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    win.showInactive();
  }

  private raise(win: BaseWindow): void {
    if (win.isDestroyed()) return;
    this.setThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    if (win.isMinimized()) win.restore();
    win.show();
    if (process.platform === "darwin") app.focus({ steal: true });
    win.focus();
    this.shellWebContents()?.focus();
  }

  private syncViewBounds(win: BaseWindow, shell: WebContentsView, overlay: WebContentsView): void {
    if (win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    shell.setBounds({ x: 0, y: 0, width, height });
    const nextBounds: ContextOverlayBounds = this.overlayBrowserActive ? { kind: "full" } : this.overlayBounds;
    const overlayRect = computeOverlayRect(win, nextBounds);
    if (!sameRect(this.lastOverlayRect, overlayRect)) {
      overlay.setBounds(overlayRect);
      this.lastOverlayRect = overlayRect;
    }
  }

  private window(): BaseWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.readyToShow = false;
    this.rendererReady = false;
    this.overlayReady = false;
    this.showWhenReady = false;
    const win = new BaseWindow({
      ...(this.bounds ?? { width: WIDTH, height: HEIGHT }),
      minWidth: 680,
      minHeight: 420,
      title: "Context",
      backgroundColor: surfaceColor(),
      show: false,
      acceptFirstMouse: true,
      alwaysOnTop: this.pinned,
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 12, y: 11 },
    });
    const shell = new WebContentsView({
      // Keep unthrottled while loading hidden so pre-warm finishes at full speed; re-throttled once idle.
      webPreferences: { preload: this.o.preload, sandbox: false, backgroundThrottling: false },
    });
    shell.setBackgroundColor(surfaceColor());
    win.contentView.addChildView(shell);

    const overlay = new WebContentsView({
      webPreferences: { preload: this.o.preload, sandbox: false, backgroundThrottling: false },
    });
    overlay.setBackgroundColor("#00000000");
    overlay.setVisible(false);
    win.contentView.addChildView(overlay);

    this.syncViewBounds(win, shell, overlay);
    if (this.pinned) win.setAlwaysOnTop(true, "floating");
    const onTheme = () => {
      const bg = surfaceColor();
      if (!win.isDestroyed()) win.setBackgroundColor(bg);
      if (!shell.webContents.isDestroyed()) shell.setBackgroundColor(bg);
    };
    nativeTheme.on("updated", onTheme);
    this.watch(win, shell, overlay, onTheme);
    this.o.onWindowCreated?.(win);
    void shell.webContents.loadURL(`${this.o.page}#context`).catch(() => undefined);
    void overlay.webContents.loadURL(`${this.o.page}#overlay`).catch(() => undefined);
    this.win = win;
    this.shell = shell;
    this.overlay = overlay;
    return win;
  }

  private watchOverlay(win: BaseWindow, overlay: WebContentsView): void {
    const wc = overlay.webContents;
    watchRenderer(wc, "context-overlay", () => {
      if (this.win === win) this.overlayReady = false;
    });
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(({ url }) => {
      const safeUrl = parseSafeWebUrl(url);
      if (safeUrl) void electronShell.openExternal(safeUrl);
      return { action: "deny" };
    });
    guardWidgetSubframeNavigations(wc, this.o.page, { allowHttpSubframes: false });
    wc.on("did-start-navigation", (_e, _url, isInPlace) => {
      if (!isInPlace && this.win === win) this.overlayReady = false;
    });
    wc.on("before-input-event", (e, input) => {
      if (this.o.onBeforeInput?.(e, input)) return;
      if (isTogglePinInput(input)) {
        e.preventDefault();
        this.togglePin();
      }
    });
  }

  private watch(win: BaseWindow, shell: WebContentsView, overlay: WebContentsView, onTheme: () => void): void {
    const wc = shell.webContents;
    watchRenderer(wc, "context", () => {
      if (this.win === win) this.rendererReady = false;
    });
    recordBreadcrumb("context-window", "created");
    wc.on("will-navigate", (e) => e.preventDefault());
    wc.setWindowOpenHandler(({ url }) => {
      const safeUrl = parseSafeWebUrl(url);
      if (safeUrl) void electronShell.openExternal(safeUrl);
      return { action: "deny" };
    });
    // Chromium asks this before handing a navigation to an OS protocol handler, and grants it
    // when nothing answers. External links are opened explicitly via `electronShell.openExternal`.
    wc.session.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission !== "openExternal");
    });
    wc.on("context-menu", (event, params) => {
      event.preventDefault();
      if (wc.isDestroyed() || win.isDestroyed()) return;
      wc.focus();
      Menu.buildFromTemplate(buildShellContextMenu(wc, params)).popup({
        window: win,
        ...(params.frame ? { frame: params.frame } : {}),
        sourceType: params.menuSourceType,
      });
    });
    guardWidgetSubframeNavigations(wc, this.o.page, { allowHttpSubframes: true });
    wc.on("did-start-navigation", (_e, _url, isInPlace) => {
      if (!isInPlace && this.win === win) this.rendererReady = false;
    });
    wc.once("did-finish-load", () => {
      if (!win.isDestroyed() && this.win === win) this.onReadyToShow(win);
    });
    wc.on("before-input-event", (e, input) => {
      if (this.o.onBeforeInput?.(e, input)) return;
      if (isTogglePinInput(input)) {
        e.preventDefault();
        this.togglePin();
      }
    });
    this.watchOverlay(win, overlay);
    win.on("resize", () => this.syncViewBounds(win, shell, overlay));
    win.on("close", (e) => {
      if (this.quitting) return;
      e.preventDefault();
      this.minimized = false;
      win.hide();
    });
    win.on("closed", () => {
      nativeTheme.removeListener("updated", onTheme);
      if (this.win === win) this.resetWindow();
    });
    win.on("minimize", () => {
      this.minimized = true;
      this.o.onVisibilityChange();
    });
    win.on("restore", () => {
      this.minimized = false;
      this.o.onVisibilityChange();
    });
    win.on("show", () => {
      this.minimized = false;
      this.o.onVisibilityChange();
    });
    win.on("hide", () => {
      this.setThrottling(true);
      this.o.onVisibilityChange();
    });
    this.session.watchWindow(win);
  }

  /** Close every active notification and clear macOS Notification Center entries on shutdown/restart. */
  dismissAllNotifications(): void {
    for (const entry of this.activeNotifications.values()) entry.note.close();
    this.activeNotifications.clear();
    this.o.onClearNotifications?.();
  }

  private dismissNotification(key: string, title?: string): void {
    const existing = this.activeNotifications.get(key);
    if (existing) {
      this.activeNotifications.delete(key);
      existing.note.close();
    }
    const matchTitle = title ?? existing?.title;
    if (matchTitle) this.o.onClearNotifications?.(matchTitle);
  }

  private loadState(): void {
    const raw = this.session.readRaw();
    if (typeof raw !== "object" || raw === null) return;
    const kept = raw as Kept;
    if (kept.bounds) this.bounds = kept.bounds;
    if (typeof kept.shown === "boolean") this.keptShown = kept.shown;
    if (typeof kept.focused === "boolean") this.keptFocused = kept.focused;
  }

  private snapshot(): Kept {
    const win = this.win && !this.win.isDestroyed() ? this.win : null;
    if (win) this.bounds = win.getBounds();
    const shown = Boolean(win?.isVisible());
    const focused = shown && Boolean(win?.isFocused());
    return { ...(this.bounds ? { bounds: this.bounds } : {}), shown, focused };
  }
}
