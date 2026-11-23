// The sidebar's main process: startup wiring. The window and its placement live in window.ts,
// ⌥Tab in cycle.ts, the away rule in away.ts, IPC in ipc.ts, the log in store.ts, sync in sync.ts.
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, globalShortcut, net, powerMonitor, protocol, screen } from "electron";
import { ASSET_NAME } from "@note-agent/hub/protocol";
import type { Feature } from "$shared/features";
import type { PedalAct } from "$shared/ipc";
import { timeTracking } from "$shared/timetracking";
import { watchAway } from "./away.js";
import { captureInto } from "./capture.js";
import { Cycle } from "./cycle.js";
import { initDiagnostics } from "./diag.js";
import { registerAttentionIpc, registerIpc, registerLinkIpc, registerServerIpc, registerTaskIpc } from "./ipc.js";
import { WindowHistory } from "./attention.js";
import { TaskBorder } from "./border.js";
import { PedalBox } from "./box.js";
import { Holds } from "./holds.js";
import { pedalPresses } from "./pedals.js";
import { Icons } from "./links.js";
import { PrefsStore } from "./prefs.js";
import { EventLog } from "./store.js";
import { watchMainStalls } from "./stalls.js";
import { startReached } from "./startup.js";
import { UsageLog, usedMain } from "./usage.js";
import { summonStarted } from "./latency.js";
import { SidebarWindow } from "./window.js";
import type { Id } from "$shared/model";
import { dockUp } from "./dock.js";
import { WritingWindows } from "./writing.js";
import { PopOuts } from "./popout.js";
import { watchReminders } from "./remind.js";
import { restarted, restarting } from "./restart.js";
import { chosen, placeOf, startSync } from "./server.js";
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
    sidebar.summon({ kind: "outline" });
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

/** What was in front during tasks, kept on this Mac (with the native module): the window history. */
function startAttention(data: string): { history: WindowHistory | null; holds: Holds } {
  const front = native?.frontWindow.bind(native);
  const history = front ? new WindowHistory(join(data, "attention", "windows"), front) : null;
  history?.start();
  const holds = new Holds((on) => {
    history?.hold(on);
  });
  const away = (on: boolean) => () => {
    holds.set("away", on);
  };
  powerMonitor.on("lock-screen", away(true));
  powerMonitor.on("suspend", away(true));
  powerMonitor.on("unlock-screen", away(false));
  powerMonitor.on("resume", away(false));
  return { history, holds };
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
function watchPedals(sidebar: SidebarWindow, data: string): (via: string) => void {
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
  const { history, holds } = startAttention(data);
  const box = new PedalBox({
    preloadDir: join(here, "../preload"),
    display: sidebarDisplay,
    answer: (a) => {
      sidebar.push("box:answer", a);
    },
    preview: (spans) => {
      const front = history?.tops([spans])[0];
      return Promise.resolve({ windows: front?.windows ?? [], ms: front?.ms ?? 0 });
    },
    held: (on) => {
      holds.set("box", on);
    },
    yieldKey: () => native?.yieldKey(),
  });
  registerTaskIpc(border, box);
  registerAttentionIpc(history, holds);
  sidebar.onLayout(border.relayout.bind(border));
  const presses = (via?: string) =>
    pedalPresses(
      () => box.kind(),
      ({ close, act }) => {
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

/** A reminder's notification, clicked: the sidebar at it, its answer line open. */
function answerAt(sidebar: SidebarWindow, entry: Id): void {
  sidebar.summon({ kind: "answer", entry });
}

/** Which features get used, on this device (usage.ts); dev and test data keep their own. */
let usage: UsageLog | null = null;

function startUsage(dir: string, device: string): UsageLog {
  const u = new UsageLog(dir, device);
  u.start();
  setInterval(() => {
    u.flush();
  }, USAGE_WRITE_MS);
  return u;
}

/** Windows of their own (popout.ts): the same page as the sidebar's, given the log's events. */
function startPopOuts(log: EventLog): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  const popOuts = new PopOuts({
    preload: join(here, "../preload/index.mjs"),
    page: devUrl ? { url: devUrl } : { file: join(here, "../renderer/index.html") },
  });
  log.onChange((evs) => {
    popOuts.push("store:events", evs);
  });
}

function start(): void {
  startReached("ready");
  watchMainStalls();
  if (process.platform === "darwin") app.setActivationPolicy("accessory");
  // Never App Napped: it's never the active app, so macOS would slow it down between uses, and
  // the first key after a while would wait on it (a frame held back for seconds).
  native?.noNap();
  const place = placeOf(chosen(), { userData: app.getPath("userData"), logs: app.getPath("logs") });
  const log = new EventLog(place.data);
  usage = startUsage(place.usage, log.device);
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
  const writing = new WritingWindows({
    preload: join(here, "../preload/index.mjs"),
    page: devUrl ? { url: devUrl } : { file: join(here, "../renderer/index.html") },
    dir: app.getPath("userData"),
    changed: (entries) => {
      sidebar.push("write:open", entries);
    },
  });
  startPopOuts(log);
  watchReminders(log, (entry) => answerAt(sidebar, entry));
  log.onChange((evs) => {
    sidebar.push("store:events", evs);
    writing.push("store:events", evs);
  });
  registerIpc(log, startSync(log, place, sidebar), sidebar, usage);
  writing.restore(); // the writing windows that were open, back where they were
  registerServerIpc(place.server);
  registerLinkIpc(new Icons(join(app.getPath("userData"), "icons")));
  // (The pedals and their tasks, only with time tracking on: timetracking.ts.)
  const pedal16 = timeTracking() ? watchPedals(sidebar, place.data) : () => undefined;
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
