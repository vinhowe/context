// The sidebar's main process: startup wiring. The window and its placement live in window.ts,
// ⌥Tab in cycle.ts, IPC in ipc.ts, pictures in assets.ts (the log is the renderer's: docs/livestore.md).
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { app, globalShortcut, ipcMain, protocol, screen, session } from "electron";
import { ElectronChromeExtensions } from "electron-chrome-extensions";
import { ASSET_NAME } from "@context/hub/protocol";
import { assetMimeType } from "@context/issues";
import type { Feature } from "$shared/features";
import { Assets, httpOf } from "./assets.js";
import { capture } from "./capture.js";
import { Cycle } from "./cycle.js";
import { startContextDebugDaemon, type ContextDebugDaemon } from "./debug-daemon.js";
import { initDiagnostics, markCleanShutdown, recordBreadcrumb } from "./diag.js";
import {
  registerIpc,
  registerLinkIpc,
  registerLiveFrameIpc,
  registerReviewIpc,
  registerStatsIpc,
  registerTaskManagerIpc,
} from "./ipc.js";
import { ExternalUrlRouter } from "./browser/default-browser.js";
import { chromeUserAgent } from "./browser/helpers.js";
import { registerBrowserIpc } from "./browser/ipc.js";
import { BrowserManager } from "./browser/manager.js";
import { LiveFrameManager } from "./live-frames.js";
import { ReviewSync } from "./issues.js";
import { Icons } from "./links.js";
import { PrefsStore } from "./prefs.js";
import { watchMainStalls } from "./stalls.js";
import { timed } from "./busy.js";
import { startReached } from "./startup.js";
import { StatsService } from "./stats.js";
import { TaskManagerService, TaskManagerWindow } from "./task-manager.js";
import { UsageLog, usedMain } from "./usage.js";
import { summonStarted } from "./latency.js";
import { SidebarWindow } from "./window.js";
import type { Id } from "$shared/model";
import { AgentsBackend } from "./agents-backend.js";
import { ContextWindow } from "./context-window.js";
import { handleAppActivate, type ActivateTargets } from "./activate.js";
import { installAppMenu } from "./app-menu.js";
import { WritingWindows } from "./writing.js";
import { startPopOuts } from "./popout.js";
import { watchReminders } from "./remind.js";
import { restarted, restarting } from "./restart.js";
import { flushAllSessions } from "./session.js";
import { readRunningBuild, registerUpdateIpc } from "./update.js";
import { deviceName, placeOf, storeOptions } from "./server.js";
import { APP_SCHEME, pageUrl, servePages } from "./pages.js";
import { watchKeyTaps } from "./keytaps.js";
import { loadNative } from "./wm.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const sidebarRoot = resolve(here, "../..");
const DISPLAY_SETTLE_MS = 250;
const NATIVE_LOG_MS = 1500;
const USAGE_WRITE_MS = 60_000;
/** How often the page goes over what a key will need, so macOS keeps it in memory (warm.ts). */
const WARM_MS = 5000;
/** Delay after the Sidebar finishes loading before pre-warming the hidden primary Context window. */
const CONTEXT_WARM_DELAY_MS = 1500;

// Own name ⇒ own userData dir and single-instance lock, independent of the overlay.
startReached("modules");
app.setName("Context");
app.userAgentFallback = chromeUserAgent();
// Enable HTML-in-Canvas (CanvasDrawElement) on Electron 45 (on by default in Electron 46).
app.commandLine.appendSwitch("enable-blink-features", "CanvasDrawElement");
initDiagnostics({ build: readRunningBuild(here), plannedRestart: restarting() });

protocol.registerSchemesAsPrivileged([
  { scheme: "asset", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  APP_SCHEME,
  { scheme: "crx", privileges: { standard: true, secure: true, bypassCSP: true, supportFetchAPI: true } },
]);

if (process.env.SIDEBAR_DEBUG && process.env.SIDEBAR_DEBUG !== "0") {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.SIDEBAR_DEBUG_PORT ?? "9334");
  app.commandLine.appendSwitch("remote-allow-origins", "*");
}

const native = loadNative(sidebarRoot);
startReached("native");

/** A global shortcut, counted as used (usage.ts) by its keys as macOS writes them
 *  ("Alt+Shift+Tab" is ⌥⇧Tab). */
function bind(accel: string, f: Feature, fn: () => void): void {
  const via = accel.replace("Alt+", "⌥").replace("Shift+", "⇧");
  const run = () => {
    usedMain(f, via);
    timed(f, fn);
  };
  try {
    if (!globalShortcut.register(accel, run)) console.warn(`[keys] ${accel} is taken`);
  } catch (e) {
    console.warn(`[keys] could not register ${accel}:`, e instanceof Error ? e.message : e);
  }
}

/** The one global trigger, write: right ⌘ tapped twice on its own (taps.ts). From anywhere (including
 *  the entry box itself) it puts you in the entry box in insert mode; ⇧Esc is the way back out.
 *  Without the native module or Accessibility trust (needed to see keys going to other apps),
 *  ⌥Space. */
function bindSummon(sidebar: SidebarWindow): void {
  const summon = () => {
    sidebar.summon({ kind: "outline" });
  };
  const watching = watchKeyTaps(native, {
    summon: (heard) => {
      usedMain("summon", "right ⌘⌘");
      summonStarted(heard);
      summon();
    },
  });
  console.log(`[keys] summon: ${watching ? "right ⌘ twice" : "⌥Space (no native module or no Accessibility)"}`);
  if (!watching) bind("Alt+Space", "summon", summon);
}

function registerShortcuts(assets: Assets, sidebar: SidebarWindow, cycle: Cycle): void {
  bindSummon(sidebar);
  bind("Alt+Tab", "cycle.step", () => {
    cycle.step(1);
  });
  bind("Alt+Shift+Tab", "cycle.step", () => {
    cycle.step(-1);
  });
  bind("Alt+S", "capture", () => {
    void capture(assets).then((r) => {
      if ("attachment" in r) sidebar.push("capture:done", r.attachment);
    });
  });
  bind("Alt+P", "window.dock", () => sidebar.setLayout({ pinned: !sidebar.status().pinned }));
  bind("Alt+Shift+P", "window.hide", () => sidebar.setLayout({ hidden: !sidebar.isHidden() }));
}

function watchDisplays(sidebar: SidebarWindow): void {
  let settle: NodeJS.Timeout | null = null;
  const relayout = () => {
    if (settle) clearTimeout(settle);
    settle = setTimeout(() => {
      sidebar.applyLayout();
      sidebar.checkFullscreen();
    }, DISPLAY_SETTLE_MS);
  };
  screen.on("display-metrics-changed", relayout);
  screen.on("display-added", relayout);
  screen.on("display-removed", relayout);
}

/** A reminder's notification, clicked: the sidebar at it, its answer line open. */
function answerAt(sidebar: SidebarWindow, entry: Id): void {
  sidebar.summon({ kind: "answer", entry });
}

/** Which features get used, on this device (usage.ts); dev and test data keep their own. */
let usage: UsageLog | null = null;
let agentsBackend: AgentsBackend | null = null;
let sidebarWin: SidebarWindow | null = null;

function startUsage(dir: string, device: string): UsageLog {
  const u = new UsageLog(dir, device);
  u.start();
  setInterval(() => {
    timed("usage", () => {
      u.flush();
    });
  }, USAGE_WRITE_MS);
  return u;
}

function isOpenInDock(win: { isVisible(): boolean; isMinimized(): boolean } | null): boolean {
  return win !== null && (win.isVisible() || win.isMinimized());
}

/** Concentric macOS 26 corner radius for hiddenInset windows (12pt traffic-light inset + 6pt radius). */
const HIDDEN_INSET_CORNER_RADIUS = 18;

function isControlTabInput(input: Electron.Input): boolean {
  return input.type === "keyDown" && input.control && !input.meta && !input.alt && input.key === "Tab";
}

/** The primary Context window, the Writing window, the embedded browser host, and the local T3 backend. */
function startAppWindows(
  sidebar: SidebarWindow,
  test: boolean,
  cycle: Cycle,
): { writing: WritingWindows; context: ContextWindow } {
  let writing: WritingWindows | null = null;
  const syncDock = () => {
    if (process.platform !== "darwin") return;
    const anyInDock = isOpenInDock(writing) || isOpenInDock(contextWin);
    app.setActivationPolicy(anyInDock ? "regular" : "accessory");
  };
  const preload = join(here, "../preload/index.mjs");
  const dir = app.getPath("userData");
  writing = new WritingWindows({
    preload,
    page: pageUrl(),
    dir,
    changed: (entries) => sidebar.push("write:open", entries),
    onVisibilityChange: syncDock,
    onWindowCreated: (win) => native?.setWindowCornerRadius?.(win.getNativeWindowHandle(), HIDDEN_INSET_CORNER_RADIUS),
  });
  native?.clearNotifications?.();
  const context = new ContextWindow({
    preload,
    page: pageUrl(),
    dir,
    onVisibilityChange: syncDock,
    onWindowCreated: (win) => {
      sidebar.watchWindow(win);
      native?.setWindowCornerRadius?.(win.getNativeWindowHandle(), HIDDEN_INSET_CORNER_RADIUS);
    },
    onBeforeInput: (e, input) => {
      if (!isControlTabInput(input)) return false;
      e.preventDefault();
      cycle.stepControl(input.shift ? -1 : 1);
      return true;
    },
    onClearNotifications: (title) => native?.clearNotifications?.(title),
  });
  contextWin = context;
  agentsBackend = new AgentsBackend({
    userData: dir,
    enabled: !test,
    onPasswordPrompt: (req) => context.send("agents-bridge:ssh-prompt", req),
    onPasswordPromptSettled: (id) => context.send("agents-bridge:ssh-prompt-settled", id),
    onConnectionWakeup: (ev) => context.send("agents-bridge:wakeup", ev),
  });
  agentsBackend.start();
  browserManager = new BrowserManager({
    getHostWindow: () => context.baseWindow(),
    getHostWebContents: () => context.shellWebContents(),
    getShellView: () => context.shellView(),
    getOverlayView: () => context.overlayView(),
    getOverlayWebContents: () => context.overlayWebContents(),
    isOverlayFocused: () => context.isOverlayFocused(),
    onBrowserOverlayActive: (active, focus) => context.setBrowserOverlayActive(active, focus),
    onControlCycle: (delta) => cycle.stepControl(delta),
    onTogglePin: () => context.togglePin(),
  });
  context.setOverlayFocusListener((focused) => browserManager?.pool.syncOverlayFocus(focused) ?? false);
  ipcMain.on("context:cycle-end", () => cycle.clear());
  registerBrowserIpc(browserManager);
  installAppMenu({
    getContextWindow: () => context.baseWindow(),
    onCloseActiveInContext: () => browserManager?.sendHostCommand("close-active", false),
    onReopenTabInContext: () => browserManager?.sendHostCommand("reopen-tab", false),
    onTogglePinTabInContext: () => browserManager?.toggleActivePinIfVisible(),
    onSavePageInContext: () => browserManager?.saveActivePageIfVisible(),
    onPrintInContext: () => browserManager?.printActivePageIfVisible(),
    onFindInContext: () => browserManager?.sendHostCommand("toggle-find", false),
    onFindNextInContext: () => browserManager?.sendHostCommand("find-next", false),
    onFindPrevInContext: () => browserManager?.sendHostCommand("find-prev", false),
    onFindUseSelectionInContext: () => browserManager?.sendHostCommand("find-use-selection", false),
    onOpenTaskManager: () => taskManagerWin?.show(),
  });
  return { writing, context };
}

function watchActivate(targets: ActivateTargets & { context: ContextWindow }): void {
  const onActivate = () => {
    handleAppActivate(targets);
  };
  externalUrls?.attach((url) => {
    targets.context.show({ kind: "browser", url });
  });
  app.on("activate", onActivate);
  app.on("second-instance", (_e, argv) => {
    if (!externalUrls?.handleSecondInstance(argv)) onActivate();
  });
}

function startStats(
  sidebar: SidebarWindow,
  test: boolean,
  tm: TaskManagerService | null,
  context: ContextWindow,
): void {
  statsService = new StatsService({
    userData: app.getPath("userData"),
    appPath: sidebarRoot,
    enabled: !test,
    ...(tm ? { sampleAppMemory: () => tm.sampleAppSummary() } : {}),
    onRefreshUsageLimits: () => context.send("stats:refresh-usage-limits", null),
    onSnapshot: (snap) => sidebar.push("stats:snapshot", snap),
  });
  registerStatsIpc(statsService);
  statsService.start();
}

function start(): void {
  startReached("ready");
  recordBreadcrumb("lifecycle", "app-ready");
  watchMainStalls();
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  // Never App Napped: it's never the active app, so macOS would slow it down between uses, and
  // the first key after a while would wait on it (a frame held back for seconds).
  native?.noNap();
  const place = placeOf({ userData: app.getPath("userData"), logs: app.getPath("logs") });
  if (!place.test && process.env.CONTEXT_DEBUG_SOCKET !== "0") {
    debugDaemon = startContextDebugDaemon({
      userData: app.getPath("userData"),
      build: readRunningBuild(here),
    });
  }
  const device = deviceName();
  usage = startUsage(place.usage, device);
  const assets = new Assets(join(place.data, "assets"), place.hub ? httpOf(place.hub) : null);
  protocol.handle("asset", async (req) => {
    const name = new URL(req.url).hostname;
    if (!ASSET_NAME.test(name)) return new Response("bad asset", { status: 400 });
    const bytes = await assets.fetch(name);
    if (!bytes) return new Response("no such picture", { status: 404 });
    const ext = name.slice(name.lastIndexOf(".") + 1);
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": assetMimeType(ext) } });
  });

  servePages(here, place.canvasServer);
  // Register crx:// on the default session before any shell WebContentsView is created so
  // Chromium's renderer URLLoaderFactoryBundle knows the scheme for <browser-action-list> icons.
  ElectronChromeExtensions.handleCRXProtocol(session.defaultSession);
  let cycle: Cycle | null = null;
  const sidebar = new SidebarWindow({
    prefs: new PrefsStore(app.getPath("userData")),
    native,
    preload: join(here, "../preload/index.mjs"),
    page: pageUrl(),
    holdOpen: () => cycle?.active ?? false,
  });
  sidebarWin = sidebar;
  cycle = new Cycle(sidebar, native);
  const { writing, context } = startAppWindows(sidebar, place.test, cycle);
  cycle.attachContext(context);
  const popouts = startPopOuts(here, app.getPath("userData"));
  watchActivate({ context, writing, popouts, sidebar });
  watchReminders(
    (entry) => answerAt(sidebar, entry),
    (said) => sidebar.push("remind:said", said),
  );
  const hubHttp = place.hub ? httpOf(place.hub) : null;
  registerIpc(assets, storeOptions(device, place), sidebar, usage);
  const reloadShells = (): void => {
    browserManager?.overlays.close();
    const shells = [
      context.shellWebContents(),
      context.overlayWebContents(),
      sidebar.win.webContents,
      writing.webContents(),
    ];
    for (const wc of shells) {
      if (wc && !wc.isDestroyed()) wc.reloadIgnoringCache();
    }
  };
  registerUpdateIpc({
    mainDir: here,
    hub: hubHttp,
    device,
    beforeRestart: () => prepareShutdown(),
    reloadShells,
    confirmRestart: () => browserManager?.confirmUnloadForExit("restart") ?? Promise.resolve(true),
  });
  registerReviewIpc(new ReviewSync(join(place.data, "issues"), hubHttp, device, readRunningBuild(here)));
  liveFrameManager = new LiveFrameManager();
  registerLiveFrameIpc(liveFrameManager);
  writing.restore(); // the writing windows that were open, back where they were
  popouts.restore();
  if (!context.restore() && !place.test) {
    const scheduleWarm = () => {
      setTimeout(() => context.warm(), CONTEXT_WARM_DELAY_MS).unref();
    };
    if (sidebar.win.webContents.isLoading()) sidebar.win.webContents.once("did-finish-load", scheduleWarm);
    else scheduleWarm();
  }
  registerLinkIpc(new Icons(join(app.getPath("userData"), "icons")));
  taskManagerService = new TaskManagerService({
    getNative: () => native,
    getSidebar: () => sidebar,
    getContext: () => context,
    getWriting: () => writing,
    getPopouts: () => popouts,
    getBrowser: () => browserManager,
    getLiveFrames: () => liveFrameManager,
    getTaskManagerWebContents: () => taskManagerWin?.webContents() ?? null,
    onSnapshot: (snap) => taskManagerWin?.send("task-manager:snapshot", snap),
  });
  taskManagerWin = new TaskManagerWindow({
    preload: join(here, "../preload/index.mjs"),
    page: pageUrl(),
    dir: app.getPath("userData"),
    onOpenChange: (open) => taskManagerService?.setActive(open),
    onWindowCreated: (win) => native?.setWindowCornerRadius?.(win.getNativeWindowHandle(), HIDDEN_INSET_CORNER_RADIUS),
  });
  registerTaskManagerIpc(taskManagerService, taskManagerWin);
  startStats(sidebar, place.test, taskManagerService, context);
  registerShortcuts(assets, sidebar, cycle);
  sidebar.watchFullscreen();
  watchDisplays(sidebar);
  keepUp(sidebar);
}

/** What main keeps doing while it runs: the page kept warm, the native log written out, the
 *  notification banners kept clear of. */
function keepUp(sidebar: SidebarWindow): void {
  setInterval(() => {
    timed("warm", () => {
      sidebar.push("win:warm", null);
    });
  }, WARM_MS);
  if (!native) return;
  setInterval(() => {
    timed("wm log", () => {
      for (const line of native.drainLog()) console.log("[wm]", line);
    });
  }, NATIVE_LOG_MS);
  native.watchBanners((banners) => {
    timed("banners", () => {
      sidebar.setBanners(banners);
    });
  });
}

let liveFrameManager: LiveFrameManager | null = null;
let browserManager: BrowserManager | null = null;
let statsService: StatsService | null = null;
let taskManagerService: TaskManagerService | null = null;
let contextWin: ContextWindow | null = null;
let taskManagerWin: TaskManagerWindow | null = null;
let externalUrls: ExternalUrlRouter | null = null;
let debugDaemon: ContextDebugDaemon | null = null;

/** Unified clean shutdown across ⌘Q (will-quit), SIGTERM/launchctl, and Restart to update. */
async function prepareShutdown(): Promise<void> {
  markCleanShutdown();
  await debugDaemon?.stop();
  debugDaemon = null;
  contextWin?.dismissAllNotifications();
  taskManagerService?.dispose();
  taskManagerWin?.close();
  statsService?.stop();
  liveFrameManager?.disposeAll();
  browserManager?.dispose();
  flushAllSessions();
  usage?.flush();
  globalShortcut.unregisterAll();
  if (sidebarWin) sidebarWin.unpin(!restarting(), true);
  else native?.unpin(!restarting(), true); // give windows back their space (skipped on restart)
  await agentsBackend?.stop();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  restarted();
  externalUrls = new ExternalUrlRouter();
  void app.whenReady().then(start);
  let quitConfirmed = false;
  let confirmingQuit = false;
  app.prependListener("before-quit", (event: Electron.Event) => {
    if (quitConfirmed || restarting()) return;
    if (!browserManager?.hasLiveTabs()) return;
    event.preventDefault();
    if (confirmingQuit) return;
    confirmingQuit = true;
    void browserManager
      .confirmUnloadForExit("quit")
      .then((allow) => {
        confirmingQuit = false;
        if (!allow) return;
        quitConfirmed = true;
        app.quit();
      })
      .catch(() => {
        confirmingQuit = false;
      });
  });
  app.on("will-quit", () => {
    void prepareShutdown();
  });
  // launchctl kickstart -k / kill: flush sessions and give the space back before going.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      void prepareShutdown().finally(() => app.exit(0));
    });
  }
  app.on("window-all-closed", () => undefined); // a sidebar outlives its window being closed
}
