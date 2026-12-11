// The sidebar window: where it sits, whether it's pinned, hidden, or out of the way of another
// app's fullscreen Space, and handing the keyboard over and back.
import {
  app,
  BrowserWindow,
  nativeTheme,
  systemPreferences,
  type BaseWindow,
  type Rectangle,
  type WebContents,
} from "electron";
import type { LayoutChange, Pushes, SidebarStatus, SummonTarget } from "$shared/ipc";
import { clearOfBanners } from "./banners.js";
import { watchRenderer } from "./diag.js";
import { timed } from "./busy.js";
import { summonReached } from "./latency.js";
import { startReached } from "./startup.js";
import { guardWidgetSubframeNavigations } from "./pages.js";
import { usedMain } from "./usage.js";
import type { PrefsStore } from "./prefs.js";
import { AppStripGuard } from "./strip-guard.js";
import { computeLayout, sidebarDisplay, widened, type Layout, type NativeWM } from "./wm.js";

const TRUST_POLL_MS = 2000;
const FULLSCREEN_POLL_MS = 1000;
/** A Space reports its new type only once its transition is over, so look again over a few seconds. */
const FULLSCREEN_RECHECK_MS = [0, 250, 750, 1500, 3000];
/** Concentric macOS 26 window corner radius: 8pt pod inset (px-2 pt-2) + 14pt --radius-pod = 22pt. */
const SIDEBAR_CORNER_RADIUS = 22;

/** Tier 0 --color-background: oklch(0.985 0 0) light, oklch(0.165 0 0) dark. */
const surfaceColor = () => (nativeTheme.shouldUseDarkColors ? "#0e0e0e" : "#fafafa");

export interface WindowOptions {
  prefs: PrefsStore;
  native: NativeWM | null;
  preload: string;
  /** Dev server URL, or the built index.html. */
  /** The page (pages.ts). */
  page: string;
  /** While true, losing focus doesn't put a floating sidebar away (⌥Tab is showing). */
  holdOpen: () => boolean;
}

/** The app is quitting: then the sidebar's window may close. */
let quitting = false;
app.on("before-quit", (e) => {
  if (!e.defaultPrevented) quitting = true;
});

export class SidebarWindow {
  readonly win: BrowserWindow;
  layout: Layout;
  /** Another app's fullscreen Space is showing on the sidebar's display. */
  private underFullscreen = false;
  /** The renderer's DOM focus: Electron's isFocused() misses a click-keyed non-activating
   *  panel, and AppKit's isKeyWindow can stay true after the keyboard has gone elsewhere. */
  private domFocused = false;
  /** Notification banners on screen now (banners.ts). */
  private banners: Rectangle[] = [];
  private trustPoll: NodeJS.Timeout | null = null;
  /** How many panes wide the window is (one: the strip). */
  private columns = 1;
  private readonly stripGuard: AppStripGuard;

  constructor(private readonly o: WindowOptions) {
    const prefs = o.prefs.get();
    this.layout = computeLayout(sidebarDisplay(), prefs.side, prefs.width);
    this.win = this.create();
    const native = o.native;
    this.stripGuard = new AppStripGuard(
      this.win,
      native && "mouseDown" in native ? () => Boolean(native.mouseDown?.()) : undefined,
    );
  }

  private get native(): NativeWM | null {
    return this.o.native;
  }

  /** A request came from the sidebar's own page (not a window of its own: popout.ts). */
  owns(sender: WebContents): boolean {
    return !this.win.isDestroyed() && sender === this.win.webContents;
  }

  push<K extends keyof Pushes>(channel: K, payload: Pushes[K]): void {
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  isHidden(): boolean {
    return this.o.prefs.get().hidden;
  }

  status(): SidebarStatus {
    const { pinned, side } = this.o.prefs.get();
    return { pinned, side, native: Boolean(this.native), trusted: this.native?.trusted(false) ?? false };
  }

  debug(): unknown {
    return {
      status: this.native?.status(),
      layout: this.layout,
      underFullscreen: this.underFullscreen,
      self: this.native?.keyState(),
      windows: this.native?.windows() ?? [],
    };
  }

  // ---- the window itself

  private create(): BrowserWindow {
    const w = new BrowserWindow({
      ...this.layout.panel,
      show: false,
      frame: false,
      backgroundColor: surfaceColor(),
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: true,
      roundedCorners: true,
      // Part of the screen, not a window you manage: Mission Control / Exposé leave it out.
      hiddenInMissionControl: true,
      // Non-activating panel: typing here never activates the app or yanks you across Spaces.
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      // Never throttled as a background page: it's on screen while another app is active, which is
      // most of the time, and a key from there must paint at once.
      webPreferences: { preload: this.o.preload, sandbox: false, backgroundThrottling: false },
    });
    // Follows the system appearance, matching --color-background in each theme (no flash on load).
    nativeTheme.on("updated", () => {
      if (!w.isDestroyed()) w.setBackgroundColor(surfaceColor());
    });
    w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
    w.setHiddenInMissionControl(true);
    // Out of screen captures until its page says it isn't in a private thread (ipc.ts).
    w.setContentProtection(true);
    w.setAlwaysOnTop(true, "floating");
    this.native?.panelBehavior(w.getNativeWindowHandle());
    this.native?.setWindowCornerRadius?.(w.getNativeWindowHandle(), SIDEBAR_CORNER_RADIUS);
    watchRenderer(w.webContents, "sidebar");
    // ⌘W (the default menu's Close Window) would destroy it for good: it's part of the screen, so
    // it never closes, except as the app quits.
    w.on("close", (event) => {
      if (!quitting) event.preventDefault();
    });
    // Never navigate away from the app (a link dropped on the window would, by default).
    w.webContents.on("will-navigate", (event) => {
      event.preventDefault();
    });
    guardWidgetSubframeNavigations(w.webContents, this.o.page);
    w.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && this.globalKey(w, input)) event.preventDefault();
    });
    // Floating: it's a drawer, so losing focus puts it away (unless ⌥Tab is showing).
    w.on("focus", () => {
      summonReached("window");
    });
    w.on("blur", () => {
      if (!this.o.prefs.get().pinned && !this.o.holdOpen()) w.hide();
    });
    void w.loadURL(this.o.page);
    w.webContents.on("did-finish-load", () => {
      startReached("page");
      this.push("wm:changed", this.status());
    });
    w.once("ready-to-show", () => {
      this.applyLayout();
    });
    return w;
  }

  /** Keys caught before the page, so no editor can swallow them. True when handled. */
  private globalKey(w: BrowserWindow, input: Electron.Input): boolean {
    // ⇧Esc: back to your app from anywhere (any editor, any vim mode, any popup).
    if (input.shift && input.code === "Escape" && !input.meta && !input.control && !input.alt) {
      usedMain("yield", "⇧Esc");
      this.yieldFocus();
      return true;
    }
    if (input.meta && input.alt && input.code === "KeyI") {
      usedMain("app.devtools", "⌘⌥I");
      if (w.webContents.isDevToolsOpened()) w.webContents.closeDevTools();
      else w.webContents.openDevTools({ mode: "detach" });
      return true;
    }
    return false;
  }

  /** Electron's always-on-top setter re-adds "Managed" (it keeps floating windows in Mission
   *  Control on purpose); reassert the panel behavior after anything that might touch it. */
  private assertPanel(): void {
    if (!this.win.isDestroyed()) this.native?.panelBehavior(this.win.getNativeWindowHandle());
  }

  /** The window floats inset inside its strip; what's in it starts below any notification banner
   *  over it (banners.ts), the panel's own color above, so a banner never covers what you're
   *  working in (the user's call, 2026-10-21). */
  private place(): void {
    if (this.win.isDestroyed()) return;
    const panel = widened(this.layout.panel, this.o.prefs.get().side, this.columns);
    this.win.setBounds(panel);
    this.push("win:inset", clearOfBanners(panel, this.banners).y - panel.y);
  }

  /** The renderer's panes on screen: the window as wide as they are, over what's beside it. */
  setColumns(n: number): void {
    if (n === this.columns) return;
    this.columns = n;
    // (At once: macOS's animated resize stretches the window's old picture rather than drawing it.)
    this.place();
  }

  /** Where notification banners are now (native/banners.m). */
  setBanners(banners: Rectangle[]): void {
    const said = (bs: Rectangle[]) =>
      bs.map((r) => [r.x, r.y, r.width, r.height].map((n) => Math.round(n)).join(",")).join("; ");
    if (said(banners) !== said(this.banners)) console.log(`[wm] banners: ${said(banners) || "none"}`);
    this.banners = banners;
    this.place();
  }

  /** On screen, where it belongs, without taking the keyboard. */
  reveal(): void {
    if (this.o.prefs.get().hidden) this.setLayout({ hidden: false });
    if (this.win.isVisible()) return;
    this.place();
    this.win.showInactive();
    this.assertPanel();
  }

  // ---- layout and pinning

  applyLayout(): void {
    const prefs = this.o.prefs.get();
    this.layout = computeLayout(sidebarDisplay(), prefs.side, prefs.width);
    this.place();
    if (prefs.hidden) {
      this.win.hide(); // gone first; giving windows back their space happens after, in the background
      this.unpin(true);
    } else if (prefs.pinned) this.applyPinned();
    else this.unpin(true);
    this.push("wm:changed", this.status());
  }

  /** Register a BaseWindow (e.g. ContextWindow) with strip enforcement on creation. */
  watchWindow(win: BaseWindow): void {
    this.stripGuard.watch(win);
  }

  unpin(restore = true, quitting = false): void {
    this.stripGuard.unpin(restore);
    this.native?.unpin(restore, quitting);
  }

  private applyPinned(): void {
    this.win.setAlwaysOnTop(true, "floating");
    if (!this.underFullscreen && !this.win.isVisible()) this.win.showInactive();
    if (this.underFullscreen && this.win.isVisible() && !this.hasKeyboard()) this.win.hide();
    this.assertPanel();
    const rects = { strip: this.layout.strip, usable: this.layout.usable };
    this.stripGuard.pin(rects);
    if (!this.native) return;
    // Queued natively (one task per app), so showing the sidebar never waits on other apps.
    if (this.native.trusted(false)) this.native.pin(rects);
    else this.waitForTrust(this.native);
  }

  /** Prompt for Accessibility once, then poll until granted and pin for real. */
  private waitForTrust(native: NativeWM): void {
    if (this.trustPoll) return;
    native.trusted(true);
    this.trustPoll = setInterval(() => {
      if (!native.trusted(false) || !this.trustPoll) return;
      clearInterval(this.trustPoll);
      this.trustPoll = null;
      this.applyLayout();
    }, TRUST_POLL_MS);
  }

  setLayout(change: LayoutChange): SidebarStatus {
    const prefs = this.o.prefs.update(change);
    this.applyLayout();
    if (!prefs.pinned && this.win.isVisible() && !this.win.isFocused()) this.win.hide();
    return this.status();
  }

  // ---- keyboard

  hasKeyboard(): boolean {
    return this.domFocused;
  }

  setDomFocus(focused: boolean): void {
    const was = this.domFocused;
    this.domFocused = focused;
    if (focused !== was) this.place();
    if (focused) summonReached("page");
  }

  summon(target: SummonTarget): void {
    this.reveal();
    this.win.focus();
    this.win.webContents.focus();
    this.push("win:summon", target);
  }

  /** Hand the keyboard back to whatever app you were in. */
  yieldFocus(): void {
    if (!this.hasKeyboard()) return;
    this.push("win:yielding", null); // the renderer settles editors so coming back lands in normal mode
    if (this.transient()) {
      this.win.hide(); // floating, or summoned over a fullscreen app: putting it away is the point
      return;
    }
    // Pinned: never order the window out (that shows as a blink); deactivating hands the keyboard
    // back to the app you were in.
    if (this.native) {
      this.native.yieldKey();
      return;
    }
    this.win.hide();
    this.win.showInactive();
    this.assertPanel();
  }

  /** Shown only while in use: floating, or summoned over a fullscreen app. */
  transient(): boolean {
    return !this.o.prefs.get().pinned || this.underFullscreen;
  }

  // ---- fullscreen: out of the way of another app's fullscreen Space
  // While the sidebar's display shows a fullscreen app, the sidebar is put away; it comes back when
  // that Space isn't showing any more (the app leaves fullscreen, or you swipe to a desktop). Only
  // the window goes: windows on the desktop keep their places, so nothing shuffles on the way in
  // or out. Right ⌘ twice (or ⌥Tab) still brings it up over the fullscreen app; ⇧Esc puts it away again.

  checkFullscreen(): void {
    if (!this.native) return;
    const native = this.native;
    const now = timed("fullscreen check", () => native.fullscreenSpace(this.layout.display.id).fullscreen);
    if (now === this.underFullscreen) return;
    this.underFullscreen = now;
    if (now) usedMain("auto.fullscreen");
    console.log(
      `[wm] ${(Date.now() / 1000).toFixed(3)} ${now ? "fullscreen Space showing: out of the way" : "fullscreen Space gone: back"}`,
    );
    this.applyLayout();
  }

  watchFullscreen(): void {
    if (process.platform !== "darwin" || !this.native) return;
    systemPreferences.subscribeWorkspaceNotification("NSWorkspaceActiveSpaceDidChangeNotification", () => {
      for (const ms of FULLSCREEN_RECHECK_MS) setTimeout(() => this.checkFullscreen(), ms);
    });
    // And while out of the way, keep checking, so a late or missed notification can't strand it.
    setInterval(() => {
      if (this.underFullscreen) this.checkFullscreen();
    }, FULLSCREEN_POLL_MS);
    this.checkFullscreen();
  }
}
