// The sidebar's main process: startup wiring. The window and its placement live in window.ts,
// ⌥Tab in cycle.ts, the away rule in away.ts, IPC in ipc.ts, the log in store.ts, sync in sync.ts.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, globalShortcut, net, powerMonitor, protocol, screen } from "electron";
import { ASSET_NAME } from "@note-agent/hub/protocol";
import type { Feature } from "$shared/features";
import type { PedalAct } from "$shared/ipc";
import { watchAway } from "./away.js";
import { captureInto } from "./capture.js";
import { Cycle } from "./cycle.js";
import { initDiagnostics, report } from "./diag.js";
import { registerAttentionIpc, registerIpc, registerLinkIpc, registerTaskIpc } from "./ipc.js";
import { WindowHistory } from "./attention.js";
import { Screenshots, type Pointer } from "./shots.js";
import { TaskBorder } from "./border.js";
import { PedalBox } from "./box.js";
import { Holds } from "./holds.js";
import { pedalPresses } from "./pedals.js";
import { Icons } from "./links.js";
import { PrefsStore } from "./prefs.js";
import { EventLog } from "./store.js";
import { watchMainStalls } from "./stalls.js";
import { startReached } from "./startup.js";
import { SyncClient } from "./sync.js";
import { UsageLog, usedMain } from "./usage.js";
import { summonStarted } from "./latency.js";
import { SidebarWindow } from "./window.js";
import { dockUp } from "./dock.js";
import { restarted, restarting } from "./restart.js";
import { watchKeyTaps } from "./keytaps.js";
import { loadNative, sidebarDisplay } from "./wm.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const DISPLAY_SETTLE_MS = 250;
const NATIVE_LOG_MS = 1500;
const USAGE_WRITE_MS = 60_000;
/** How often the page goes over what a key will need, so macOS keeps it in memory (warm.ts). */
const WARM_MS = 5000;

// Own name ⇒ own userData dir and single-instance lock, independent of the overlay.
startReached("modules");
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
startReached("native");

/** Sync with the hub on neutron. A test data dir (SIDEBAR_DATA) stays local unless a hub is
 *  named for it too, so experiments never reach the real log. */
function startSync(log: EventLog, sidebar: SidebarWindow): SyncClient | null {
  const hub = process.env.SIDEBAR_HUB ?? (process.env.SIDEBAR_DATA ? "" : "ws://neutron:9330/sync");
  if (!hub) return null;
  const sync = new SyncClient({
    url: hub,
    log,
    onStatus: (s) => {
      sidebar.push("sync:changed", s);
    },
    onProblem: (message) => {
      report({ source: "main", level: "warn", message: `sync: ${message}` });
    },
  });
  sync.start();
  powerMonitor.on("resume", () => {
    sync.kick();
  });
  powerMonitor.on("unlock-screen", () => {
    sync.kick();
  });
  return sync;
}

/** A global shortcut, counted as used (usage.ts) by its keys as macOS writes them
 *  ("Alt+Shift+Tab" is ⌥⇧Tab). */
function bind(accel: string, f: Feature, fn: () => void): void {
  const via = accel.replace("Alt+", "⌥").replace("Shift+", "⇧");
  const run = () => {
    usedMain(f, via);
    fn();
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
function bindSummon(sidebar: SidebarWindow, pick: () => void): void {
  const summon = () => {
    sidebar.summon({ kind: "composer" });
  };
  const watching = watchKeyTaps(native, {
    summon: (heard) => {
      usedMain("summon", "right ⌘⌘");
      summonStarted(heard);
      summon();
    },
    pick,
  });
  console.log(
    `[keys] summon: ${watching ? "right ⌘ twice; right ⌥ once picks a task" : "⌥Space (no native module or no Accessibility)"}`,
  );
  if (!watching) bind("Alt+Space", "summon", summon);
}

/** Where the pointer is on the main display, for the screenshots' crops (shots.ts). */
function pointerNow(): Pointer {
  const d = screen.getPrimaryDisplay();
  const p = screen.getCursorScreenPoint();
  const { x, y, width, height } = d.bounds;
  return { x: p.x - x, y: p.y - y, width, height };
}

/** What was in front during tasks, kept on this Mac: screenshots, and (with the native module)
 *  the window history. */
function startAttention(changed: () => void): { shots: Screenshots; history: WindowHistory | null; holds: Holds } {
  const data = process.env.SIDEBAR_DATA ?? app.getPath("userData");
  const shots = new Screenshots(join(data, "attention", "screenshots"), pointerNow);
  const front = native?.frontWindow.bind(native);
  const history = front ? new WindowHistory(join(data, "attention", "windows"), front, changed) : null;
  history?.start();
  const holds = new Holds((on) => {
    history?.hold(on);
    shots.hold(on);
  });
  const away = (on: boolean) => () => {
    holds.set("away", on);
  };
  powerMonitor.on("lock-screen", away(true));
  powerMonitor.on("suspend", away(true));
  powerMonitor.on("unlock-screen", away(false));
  powerMonitor.on("resume", away(false));
  return { shots, history, holds };
}

const PEDAL_USE: Record<PedalAct, Feature> = {
  new: "pedal.new",
  unnamed: "pedal.unnamed",
  pick: "pedal.pick",
  untask: "pedal.untask",
};

/** The pedals, F13 and F16, taken from every app: to the page, which records what they mean; and
 *  the current task around the screen (border.ts). Returns a press of F16 from elsewhere (right
 *  ⌥, keytaps.ts), with how it was pressed. */
function watchPedals(sidebar: SidebarWindow): (via: string) => void {
  const border = new TaskBorder({
    preloadDir: join(here, "../preload"),
    display: sidebarDisplay,
    pick: (task) => {
      sidebar.push("box:answer", { kind: "pick", task });
    },
    openPicker: () => {
      presses("click")(16, true);
    },
    name: (task, color) => {
      box.expect("name");
      box.show({ kind: "name", task, color, items: [] });
    },
    away: () => sidebar.away(),
    ...(native ? { dockUp: dockUp(native, sidebarDisplay) } : {}),
  });
  const { shots, history, holds } = startAttention(() => {
    border.flash();
  });
  const box = new PedalBox({
    preloadDir: join(here, "../preload"),
    display: sidebarDisplay,
    answer: (a) => {
      sidebar.push("box:answer", a);
    },
    preview: async (spans) => {
      const front = history?.tops([spans])[0];
      return { ...(await shots.around(spans)), windows: front?.windows ?? [], ms: front?.ms ?? 0 };
    },
    held: (on) => {
      holds.set("box", on);
    },
    yieldKey: () => native?.yieldKey(),
  });
  registerTaskIpc(border, box, shots);
  registerAttentionIpc(history, holds);
  sidebar.onLayout(border.relayout.bind(border));
  const presses = (via?: string) =>
    pedalPresses(
      () => box.kind(),
      ({ close, act }) => {
        shots.press();
        usedMain(PEDAL_USE[act], via ?? (act === "new" || act === "unnamed" ? "F13" : "F16"));
        if (close) box.dismiss();
        if (act === "new") box.expect("name");
        if (act === "pick") box.expect("pick");
        if (act !== "unnamed") sidebar.push("pedal", act);
      },
    );
  const on = native?.watchPedals(presses());
  console.log(
    `[keys] pedals: ${on ? "F13 and F16, taken from every app" : "not available (no native module or no Accessibility)"}`,
  );
  return (via) => {
    presses(via)(16, true);
  };
}

function registerShortcuts(log: EventLog, sidebar: SidebarWindow, cycle: Cycle, pick: () => void): void {
  bindSummon(sidebar, pick);
  bind("Alt+Tab", "cycle.step", () => {
    cycle.step(1);
  });
  bind("Alt+Shift+Tab", "cycle.step", () => {
    cycle.step(-1);
  });
  bind("Alt+S", "capture", () => {
    void captureInto(log, undefined).then((r) => {
      if (r.entry) sidebar.push("capture:done", r.entry);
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

/** Which features get used, on this device (usage.ts); test data keeps its own. */
let usage: UsageLog | null = null;

function startUsage(device: string): UsageLog {
  const u = new UsageLog(join(process.env.SIDEBAR_DATA ?? app.getPath("logs"), "usage"), device);
  u.start();
  setInterval(() => {
    u.flush();
  }, USAGE_WRITE_MS);
  return u;
}

function start(): void {
  startReached("ready");
  watchMainStalls();
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  // Never App Napped: it's never the active app, so macOS would slow it down between uses, and
  // the first key after a while would wait on it (a frame held back for seconds).
  native?.noNap();
  const log = new EventLog(process.env.SIDEBAR_DATA ?? app.getPath("userData"));
  usage = startUsage(log.device);
  protocol.handle("asset", (req) => {
    const name = new URL(req.url).hostname;
    if (!ASSET_NAME.test(name)) return new Response("bad asset", { status: 400 });
    return net.fetch(pathToFileURL(join(log.assetsDir, name)).toString());
  });

  let cycle: Cycle | null = null;
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const sidebar = new SidebarWindow({
    prefs: new PrefsStore(app.getPath("userData")),
    native,
    preload: join(here, "../preload/index.mjs"),
    page: devUrl ? { url: devUrl } : { file: join(here, "../renderer/index.html") },
    holdOpen: () => cycle?.active ?? false,
  });
  cycle = new Cycle(sidebar, native);
  log.onChange((evs) => {
    sidebar.push("store:events", evs);
  });
  registerIpc(log, startSync(log, sidebar), sidebar, usage);
  registerLinkIpc(new Icons(join(app.getPath("userData"), "icons")));
  const pedal16 = watchPedals(sidebar);
  registerShortcuts(log, sidebar, cycle, () => {
    pedal16("right ⌥");
  });
  watchAway(log);
  sidebar.watchFullscreen();
  watchDisplays(sidebar);
  native?.watchBanners((banners) => {
    sidebar.setBanners(banners);
  });
  setInterval(() => {
    sidebar.push("win:warm", null);
  }, WARM_MS);
  if (native) {
    setInterval(() => {
      for (const line of native.drainLog()) console.log("[wm]", line);
    }, NATIVE_LOG_MS);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  restarted();
  void app.whenReady().then(start);
  app.on("will-quit", () => {
    usage?.flush();
    globalShortcut.unregisterAll();
    native?.unpin(!restarting(), true); // give windows back their space
  });
  // launchctl kickstart -k / kill: still give the space back before going.
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
    process.on(sig, () => {
      usage?.flush();
      native?.unpin(!restarting(), true);
      app.exit(0);
    });
  }
  app.on("window-all-closed", () => undefined); // a sidebar outlives its window being closed
}
