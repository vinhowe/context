import { app, BrowserWindow, clipboard, globalShortcut, ipcMain, nativeTheme, net, powerMonitor, protocol, screen, shell, systemPreferences } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Draft, Id } from "$shared/model";
import { newId } from "$shared/ids";
import { EventLog } from "./store.js";
import { SyncClient, type SyncStatus } from "./sync.js";
import { OPTION_FLAG, computeLayout, findDisplay, loadNative, type Layout, type Side } from "./wm.js";
import { captureRegion, storeAsset } from "./capture.js";
import { initDiagnostics, report, watchRenderer, type Problem } from "./diag.js";
import type { SidebarStatus, SummonTarget } from "../preload/index.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

// Own name ⇒ own userData dir and single-instance lock, independent of the overlay.
app.setName("note-sidebar");
initDiagnostics();

protocol.registerSchemesAsPrivileged([
  { scheme: "asset", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (process.env.SIDEBAR_DEBUG) {
  app.commandLine.appendSwitch("remote-debugging-port", process.env.SIDEBAR_DEBUG_PORT ?? "9334");
  app.commandLine.appendSwitch("remote-allow-origins", "*");
}

const native = loadNative(app.getAppPath());

// ---- prefs ----------------------------------------------------------------------------

interface Prefs {
  pinned: boolean;
  /** Put away entirely: not on screen, and other windows get their space back. ⌥Space or ⌥⇧P
   *  bring it back as it was. */
  hidden?: boolean;
  side: Side;
  width: number;
  displayId?: number;
}
const prefsPath = () => join(app.getPath("userData"), "prefs.json");
let prefs: Prefs = { pinned: true, side: "right", width: 300 };
function loadPrefs(): void {
  try {
    prefs = { ...prefs, ...JSON.parse(readFileSync(prefsPath(), "utf8")) };
  } catch {
    /* first run */
  }
}
function savePrefs(): void {
  try {
    writeFileSync(prefsPath(), JSON.stringify(prefs, null, 2), "utf8");
  } catch (e) {
    console.warn("[prefs] save failed", e);
  }
}

// ---- state ----------------------------------------------------------------------------

let log: EventLog;
let sync: SyncClient | null = null;
let win: BrowserWindow | null = null;
let layout: Layout;

function send(channel: string, payload?: unknown): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function status(): SidebarStatus {
  const s = native?.status();
  return {
    pinned: prefs.pinned,
    hidden: !!prefs.hidden,
    side: prefs.side,
    width: layout?.strip.width ?? prefs.width,
    native: !!native,
    trusted: native ? native.trusted(false) : false,
    managedApps: s?.apps ?? 0,
    adjustments: s?.adjustments ?? 0,
    underFullscreen,
  };
}

// ---- layout / pinning -----------------------------------------------------------------

let trustPoll: NodeJS.Timeout | null = null;

function applyLayout(): void {
  layout = computeLayout(findDisplay(prefs.displayId), prefs.side, prefs.width);
  if (!win) return;
  win.setBounds(layout.strip);
  if (prefs.hidden) {
    win.hide(); // gone first; giving windows back their space happens after, in the background
    native?.unpin(true);
  } else if (prefs.pinned) {
    win.setAlwaysOnTop(true, "floating");
    if (underFullscreen) {
      if (win.isVisible() && !hasKeyboard()) win.hide();
    } else if (!win.isVisible()) win.showInactive();
    assertPanel();
    if (native) {
      // Queued natively (one task per app), so showing the sidebar never waits on other apps.
      if (native.trusted(false)) native.pin({ strip: layout.strip, usable: layout.usable });
      else waitForTrust();
    }
  } else {
    native?.unpin(true);
  }
  send("status", status());
}

/** Prompt for Accessibility once, then poll until granted and pin for real. */
function waitForTrust(): void {
  if (!native || trustPoll) return;
  native.trusted(true);
  trustPoll = setInterval(() => {
    if (!native.trusted(false)) return;
    clearInterval(trustPoll!);
    trustPoll = null;
    applyLayout();
  }, 2000);
}

function setLayout(next: Partial<Prefs>): SidebarStatus {
  prefs = { ...prefs, ...next };
  savePrefs();
  applyLayout();
  if (!prefs.pinned && win?.isVisible() && !win.isFocused()) win.hide();
  return status();
}

// ---- window -----------------------------------------------------------------------------

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    ...layout.strip,
    show: false,
    frame: false,
    transparent: false,
    backgroundColor: surfaceColor(),
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    roundedCorners: false,
    // Part of the screen, not a window you manage: Mission Control / Exposé leave it out
    // (NSWindowCollectionBehaviorTransient), the way Raycast's panel never shows up there.
    hiddenInMissionControl: true,
    // Non-activating panel: typing here never activates the app or yanks you across Spaces;
    // the app you were in stays frontmost underneath.
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    webPreferences: { preload: join(__dirname, "../preload/index.mjs"), sandbox: false },
  });
  // Follows the system appearance, matching shadcn's --sidebar in each theme (no flash on load).
  nativeTheme.on("updated", () => !w.isDestroyed() && w.setBackgroundColor(surfaceColor()));
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false, skipTransformProcessType: true });
  w.setHiddenInMissionControl(true);
  w.setAlwaysOnTop(true, "floating");
  native?.panelBehavior(w.getNativeWindowHandle());

  watchRenderer(w.webContents);
  w.webContents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // ⇧Esc: back to your app from anywhere (any editor, any vim mode, any popup). Caught here,
    // before the page, so no editor can swallow it.
    if (input.shift && input.code === "Escape" && !input.meta && !input.control && !input.alt) {
      event.preventDefault();
      yieldFocus();
      return;
    }
    if (input.meta && input.alt && input.code === "KeyI") {
      if (w.webContents.isDevToolsOpened()) w.webContents.closeDevTools();
      else w.webContents.openDevTools({ mode: "detach" });
      event.preventDefault();
    }
  });
  w.on("focus", () => send("win:focus", true));
  w.on("blur", () => {
    send("win:focus", false);
    // Floating mode: it's a drawer, so losing focus puts it away (unless a cycle is showing).
    if (!prefs.pinned && !cycling) w.hide();
  });

  if (process.env.ELECTRON_RENDERER_URL) w.loadURL(process.env.ELECTRON_RENDERER_URL);
  else w.loadFile(join(__dirname, "../renderer/index.html"));
  w.webContents.on("did-finish-load", () => send("status", status()));
  return w;
}

/** Electron's always-on-top setter re-adds "Managed" (it keeps floating windows in Mission
 *  Control on purpose); reassert the panel behavior after anything that might touch it. */
function assertPanel(): void {
  if (win && !win.isDestroyed()) native?.panelBehavior(win.getNativeWindowHandle());
}

/** shadcn neutral --sidebar: oklch(0.985 0 0) light, oklch(0.205 0 0) dark. */
function surfaceColor(): string {
  return nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa";
}

/** Hide (true) or bring back (false). Bringing back restores pinned/floating as it was. */
// ---- fullscreen: out of the way of another app's fullscreen Space ------------------------
// While the sidebar's display shows a fullscreen app, the sidebar is put away; it comes back when
// that Space isn't showing any more (the app leaves fullscreen, or you swipe to a desktop). Only
// the window goes: windows on the desktop keep their places, so nothing shuffles on the way in
// or out. ⌥Space (or ⌥Tab) still brings it up over the fullscreen app; ⇧Esc puts it away again.

let underFullscreen = false;

function checkFullscreen(): void {
  if (!native || !win || !layout) return;
  const now = !!native.fullscreenSpace(layout.display.id).fullscreen;
  if (now === underFullscreen) return;
  underFullscreen = now;
  console.log(`[wm] ${(Date.now() / 1000).toFixed(3)} ${now ? "fullscreen Space showing: out of the way" : "fullscreen Space gone: back"}`);
  applyLayout();
}

function watchFullscreen(): void {
  if (process.platform !== "darwin" || !native) return;
  // A Space reports its new type only once its transition animation is over, so look again
  // over the next few seconds.
  systemPreferences.subscribeWorkspaceNotification("NSWorkspaceActiveSpaceDidChangeNotification", () => {
    for (const ms of [0, 250, 750, 1500, 3000]) setTimeout(checkFullscreen, ms);
  });
  // And while out of the way, keep checking, so a late or missed notification can't strand it.
  setInterval(() => underFullscreen && checkFullscreen(), 1000);
  checkFullscreen();
}

function setHidden(hidden: boolean): void {
  if (!!prefs.hidden === hidden) return;
  setLayout({ hidden });
}

function summon(target: SummonTarget): void {
  if (!win) return;
  if (prefs.hidden) setHidden(false);
  if (!win.isVisible()) {
    win.setBounds(layout.strip);
    win.showInactive();
    assertPanel();
  }
  win.focus();
  win.webContents.focus();
  send("summon", target);
}

/** Hand the keyboard back to whatever app you were in, without the sidebar leaving the screen. */
/** Whether the sidebar has the keyboard. The renderer's DOM focus/blur is the ground truth:
 *  Electron's isFocused() misses a click-keyed non-activating panel, and AppKit's isKeyWindow
 *  can stay true after the keyboard has gone back to another app. */
let domFocused = false;
function hasKeyboard(): boolean {
  return !!win && domFocused;
}

function yieldFocus(): void {
  if (!win || !hasKeyboard()) return;
  send("yielding"); // the renderer settles editors so coming back lands in normal mode
  if (!prefs.pinned || underFullscreen) {
    win.hide(); // floating, or summoned over a fullscreen app: putting it away is the point
    return;
  }
  // Pinned: never order the window out (that shows as a blink); deactivating hands the keyboard
  // back to the app you were in.
  if (native) {
    native.yieldKey();
  } else {
    win.hide();
    win.showInactive();
    assertPanel();
  }
}

// ---- ⌥Tab: thread switcher with app-switcher semantics ------------------------------------
// Hold ⌥, tap Tab to walk the MRU stack, release ⌥ to switch. Works without focusing the
// sidebar: release is detected from the hardware modifier state, not a keyup we might miss.

let cycling = false;
let cyclePoll: NodeJS.Timeout | null = null;
let lastStep = 0;

function cycleStep(delta: number): void {
  if (!win) return;
  if (prefs.hidden) setHidden(false);
  lastStep = Date.now();
  if (!win.isVisible()) {
    win.setBounds(layout.strip);
    win.showInactive();
    assertPanel();
  }
  if (cycling) {
    send("cycle", { phase: "step", delta });
    return;
  }
  cycling = true;
  send("cycle", { phase: "start", delta });
  try {
    globalShortcut.register("Escape", () => endCycle(false));
  } catch {
    /* best effort */
  }
  cyclePoll = setInterval(() => {
    const held = native ? (native.modifierFlags() & OPTION_FLAG) !== 0 : Date.now() - lastStep < 700;
    if (!held) endCycle(true);
  }, 20);
}

function endCycle(commit: boolean): void {
  if (!cycling) return;
  cycling = false;
  if (cyclePoll) clearInterval(cyclePoll);
  cyclePoll = null;
  globalShortcut.unregister("Escape");
  send("cycle", { phase: commit ? "commit" : "cancel" });
  if (!prefs.pinned || underFullscreen) setTimeout(() => win && !hasKeyboard() && win.hide(), 900);
}

// ---- capture ------------------------------------------------------------------------------

async function captureInto(thread: Id | undefined): Promise<{ entry?: Id; cancelled?: boolean }> {
  const buf = await captureRegion();
  if (!buf) return { cancelled: true };
  const attachment = storeAsset(log.assetsDir, buf);
  const entry = newId();
  const target = thread ?? log.model.current?.id;
  const drafts: Draft[] = [{ type: "create", data: { entry, text: "", attachments: [attachment] } }];
  if (target) drafts.push({ type: "file", data: { entry, thread: target } });
  log.append(drafts);
  return { entry };
}

// ---- away: stop being "in" a thread after a long absence ---------------------------------
// 30+ minutes with no input, asleep/locked that long, or the app not running that long, and
// you're no longer in the thread you left: it gets an unfocus stamped with when you actually went
// away, so the time shown in the thread's log is time you were there.

const AWAY_MS = 30 * 60 * 1000;
let awaySince: number | null = null;

function leaveForAway(since: number): void {
  const cur = log.model.current;
  if (!cur) return;
  // Focus is the person's: this machine sitting idle only ends a focus made on this machine.
  // (In a thread from the phone, the laptop being shut doesn't take you out of it.)
  if (log.model.openVisit()?.device !== log.device) return;
  log.append([{ type: "unfocus", data: { thread: cur.id, reason: "idle", since: new Date(since).toISOString() } }]);
}

function watchAway(): void {
  // A heartbeat says when the app was last running; a long gap since then counts as away.
  const alive = join(log.dir, "alive");
  let last = 0;
  try {
    last = Number(readFileSync(alive, "utf8")) || 0;
  } catch {
    /* first run */
  }
  if (last && Date.now() - last >= AWAY_MS) leaveForAway(last);
  const beat = () => {
    try {
      writeFileSync(alive, String(Date.now()));
    } catch {
      /* not worth failing over */
    }
  };
  beat();
  setInterval(() => {
    beat();
    const idleMs = powerMonitor.getSystemIdleTime() * 1000;
    if (idleMs >= AWAY_MS) leaveForAway(Date.now() - idleMs);
  }, 60_000);
  const gone = () => (awaySince ??= Date.now());
  const back = () => {
    if (awaySince !== null && Date.now() - awaySince >= AWAY_MS) leaveForAway(awaySince);
    awaySince = null;
  };
  powerMonitor.on("suspend", gone);
  powerMonitor.on("lock-screen", gone);
  powerMonitor.on("resume", back);
  powerMonitor.on("unlock-screen", back);
}

// ---- ipc ----------------------------------------------------------------------------------

function registerIpc(): void {
  ipcMain.handle("store:load", () => ({ events: log.events, dataDir: log.dir }));
  ipcMain.handle("sync:status", (): SyncStatus => sync?.status ?? { state: "off", pending: 0 });
  ipcMain.handle("store:append", (_e, drafts: Draft[]) => log.append(drafts).map((e) => e.id));
  ipcMain.handle("capture", async (_e, opts: { thread?: Id; caption?: boolean }) => {
    const res = await captureInto(opts.thread);
    // The capture UI takes key away; come back to caption it.
    if (res.entry && opts.caption) summon({ kind: "caption", entry: res.entry });
    return res;
  });
  ipcMain.on("win:yield", () => yieldFocus());
  ipcMain.on("diag:report", (_e, p: Omit<Problem, "source">) => report({ ...p, source: "renderer" }));
  ipcMain.on("win:dom-focus", (_e, f: boolean) => (domFocused = f));
  ipcMain.handle("wm:set", (_e, next: Partial<Prefs>) => setLayout(next));
  ipcMain.handle("wm:status", () => status());
  ipcMain.handle("wm:debug", () => ({
    status: native?.status(),
    layout,
    self: native?.keyState(),
    windows: native?.windows() ?? [],
  }));
  ipcMain.on("open:external", (_e, url: string) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  ipcMain.on("open:asset", (_e, name: string) => {
    if (/^[a-f0-9]{64}\.[a-z0-9]+$/.test(name)) void shell.openPath(join(log.assetsDir, name));
  });
  ipcMain.on("clipboard:write", (_e, text: string) => clipboard.writeText(text));
}

function registerShortcuts(): void {
  const bind = (accel: string, fn: () => void) => {
    try {
      if (!globalShortcut.register(accel, fn)) console.warn(`[keys] ${accel} is taken`);
    } catch (e) {
      console.warn(`[keys] could not register ${accel}:`, (e as Error).message);
    }
  };
  // The one global trigger: write. From anywhere (including the entry box itself) it puts you in
  // the entry box in insert mode. ⇧Esc is the way back out.
  bind("Alt+Space", () => summon({ kind: "composer" }));
  bind("Alt+Tab", () => cycleStep(1));
  bind("Alt+Shift+Tab", () => cycleStep(-1));
  bind("Alt+S", () => {
    void captureInto(undefined).then((r) => r.entry && send("captured", r.entry));
  });
  bind("Alt+P", () => setLayout({ pinned: !prefs.pinned }));
  bind("Alt+Shift+P", () => setHidden(!prefs.hidden));
}

// ---- lifecycle ----------------------------------------------------------------------------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.whenReady().then(() => {
    if (process.platform === "darwin") app.setActivationPolicy("accessory");
    loadPrefs();
    log = new EventLog(process.env.SIDEBAR_DATA ?? app.getPath("userData"));
    log.onChange((evs) => send("store:events", evs));

    // Sync with the hub on neutron. A test data dir (SIDEBAR_DATA) stays local unless a hub is
    // named for it too, so experiments never reach the real log.
    const hub = process.env.SIDEBAR_HUB ?? (process.env.SIDEBAR_DATA ? "" : "ws://neutron:9330/sync");
    if (hub) {
      sync = new SyncClient({
        url: hub,
        log,
        onStatus: (s) => send("sync:status", s),
        onProblem: (message) => report({ source: "main", level: "warn", message: `sync: ${message}` }),
      });
      sync.start();
      powerMonitor.on("resume", () => sync?.kick());
      powerMonitor.on("unlock-screen", () => sync?.kick());
    }

    protocol.handle("asset", (req) => {
      const name = new URL(req.url).hostname;
      if (!/^[a-f0-9]{64}\.[a-z0-9]+$/.test(name)) return new Response("bad asset", { status: 400 });
      return net.fetch(pathToFileURL(join(log.assetsDir, name)).toString());
    });

    layout = computeLayout(findDisplay(prefs.displayId), prefs.side, prefs.width);
    registerIpc();
    win = createWindow();
    win.once("ready-to-show", () => {
      applyLayout();
      if (!prefs.hidden && (prefs.pinned || process.env.SIDEBAR_DEBUG)) win?.showInactive();
      assertPanel();
    });
    registerShortcuts();
    watchAway();
    watchFullscreen();

    let relayout: NodeJS.Timeout | null = null;
    const onDisplays = () => {
      if (relayout) clearTimeout(relayout);
      relayout = setTimeout(() => {
        applyLayout();
        checkFullscreen();
      }, 250);
    };
    screen.on("display-metrics-changed", onDisplays);
    screen.on("display-added", onDisplays);
    screen.on("display-removed", onDisplays);

    if (native) {
      setInterval(() => {
        for (const line of native.drainLog()) console.log("[wm]", line);
      }, 1500);
    }
  });

  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    native?.unpin(true); // give windows back their space
  });
  // launchctl kickstart -k / kill: still give the space back before going.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      native?.unpin(true);
      app.exit(0);
    });
  }
  app.on("window-all-closed", () => {});
}
