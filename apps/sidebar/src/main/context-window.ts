// The primary Context window: a real, resizable macOS BaseWindow hosting the Context shell in a
// transparent WebContentsView (`shellView`) so embedded browser tabs can sit below or above the
// shell in z-order with 0ms flips and zero screenshot capture.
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
import type { ContextAgentNotification, ContextOpenTarget } from "$shared/ipc";
import { recordBreadcrumb, watchRenderer } from "./diag.js";
import { guardWidgetSubframeNavigations } from "./pages.js";
import { SessionStore } from "./session.js";

const WIDTH = 1120;
const HEIGHT = 760;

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

export class ContextWindow {
  private win: BaseWindow | null = null;
  private shell: WebContentsView | null = null;
  private bounds: Rectangle | undefined;
  private keptShown = false;
  private keptFocused = false;
  /** Optional float-on-top toggle (⌘⇧P). Defaults to false so Context behaves like a normal macOS window. */
  private pinned = false;
  private minimized = false;
  private pending: ContextOpenTarget | null = null;
  private readyToShow = false;
  private rendererReady = false;
  private showWhenReady: "focus" | "inactive" | false = false;
  private quitting = false;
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

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  isMinimized(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && (this.minimized || this.win.isMinimized()));
  }

  send(channel: string, payload: unknown): void {
    this.shellWebContents()?.send(channel, payload);
  }

  togglePin(): void {
    this.pinned = !this.pinned;
    if (this.win && !this.win.isDestroyed()) this.win.setAlwaysOnTop(this.pinned, "floating");
  }

  /** Reopen the window as it was before restart (focused or inactive). Returns true if restored. */
  restore(): boolean {
    if (!this.keptShown) return false;
    const win = this.window();
    this.shellWebContents()?.setBackgroundThrottling(false);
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
    this.shellWebContents()?.setBackgroundThrottling(false);
    if (this.rendererReady) this.navigate(target);
    else if (target.kind !== "focus") this.pending = target;
    if (this.readyToShow) this.raise(win);
    else this.showWhenReady = "focus";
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
      this.shellWebContents()?.setBackgroundThrottling(true);
    }
  }

  private resetWindow(): void {
    this.win = null;
    this.shell = null;
    this.minimized = false;
    this.readyToShow = false;
    this.rendererReady = false;
    this.showWhenReady = false;
    this.pending = null;
  }

  private showInactive(win: BaseWindow): void {
    if (win.isDestroyed()) return;
    this.shellWebContents()?.setBackgroundThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    win.showInactive();
  }

  private raise(win: BaseWindow): void {
    if (win.isDestroyed()) return;
    this.shellWebContents()?.setBackgroundThrottling(false);
    win.setAlwaysOnTop(this.pinned, "floating");
    if (win.isMinimized()) win.restore();
    win.show();
    if (process.platform === "darwin") app.focus({ steal: true });
    win.focus();
    this.shellWebContents()?.focus();
  }

  private syncShellBounds(win: BaseWindow, shell: WebContentsView): void {
    if (win.isDestroyed()) return;
    const { width, height } = win.getContentBounds();
    shell.setBounds({ x: 0, y: 0, width, height });
  }

  private window(): BaseWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.readyToShow = false;
    this.rendererReady = false;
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
    shell.setBackgroundColor("#00000000");
    win.contentView.addChildView(shell);
    this.syncShellBounds(win, shell);
    if (this.pinned) win.setAlwaysOnTop(true, "floating");
    const onTheme = () => {
      if (!win.isDestroyed()) win.setBackgroundColor(surfaceColor());
    };
    nativeTheme.on("updated", onTheme);
    this.watch(win, shell, onTheme);
    this.o.onWindowCreated?.(win);
    void shell.webContents.loadURL(`${this.o.page}#context`).catch(() => undefined);
    this.win = win;
    this.shell = shell;
    return win;
  }

  private watch(win: BaseWindow, shell: WebContentsView, onTheme: () => void): void {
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
    win.on("resize", () => this.syncShellBounds(win, shell));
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
      if (!wc.isDestroyed()) wc.setBackgroundThrottling(true);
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
