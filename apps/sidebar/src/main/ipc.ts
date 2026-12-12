// Main's side of the IPC contract ($shared/ipc): every request and command the renderer can make.
import { BaseWindow, BrowserWindow, clipboard, ipcMain, session, shell, type WebContents } from "electron";
import { ASSET_NAME, assetName } from "@context/hub/protocol";
import type { Commands, Requests, StoreOptions } from "$shared/ipc";
import { MAX_ASSET, type Assets } from "./assets.js";
import { capture } from "./capture.js";
import { timed } from "./busy.js";
import { report } from "./diag.js";
import { pageTitle, type Icons } from "./links.js";
import type { LiveFrameManager } from "./live-frames.js";
import type { ReviewSync } from "./issues.js";
import { summonReached } from "./latency.js";
import { pageStall } from "./stalls.js";
import { startReached } from "./startup.js";
import type { StatsService } from "./stats.js";
import type { TaskManagerService, TaskManagerWindow } from "./task-manager.js";
import type { UsageLog } from "./usage.js";
import type { SidebarWindow } from "./window.js";

type Handler<K extends keyof Requests> = (
  ...args: Requests[K]["args"]
) => Requests[K]["result"] | Promise<Requests[K]["result"]>;

export type IpcHandlerMap<R extends { [K in keyof R]: { args: unknown[]; result: unknown } }> = {
  [K in keyof R]: (
    ...args: R[K]["args"]
  ) => (R[K]["result"] extends undefined ? void : R[K]["result"]) | Promise<R[K]["result"]>;
};

export function registerIpcHandlers<R extends { [K in keyof R]: { args: unknown[]; result: unknown } }>(
  handlers: Partial<IpcHandlerMap<R>>,
  opts?: { readonly before?: () => Promise<void> | void },
): void {
  for (const [channel, fn] of Object.entries(handlers)) {
    if (!fn) continue;
    const invoke = fn as (...args: unknown[]) => unknown;
    ipcMain.handle(channel, async (_e, ...args: unknown[]) => {
      if (opts?.before) await opts.before();
      return invoke(...args);
    });
  }
}

/** A request only the sidebar's own page acts on; from a window of its own (popout.ts), `elsewise`. */
interface Only<K extends keyof Requests> {
  from: (sender: WebContents) => boolean;
  elsewise: Handler<K>;
}

function answer<K extends keyof Requests>(channel: K, fn: Handler<K>, only?: Only<K>): void {
  ipcMain.handle(channel, (e, ...args: unknown[]) =>
    timed(channel, () => (only && !only.from(e.sender) ? only.elsewise : fn)(...(args as Requests[K]["args"]))),
  );
}

/** `only`: a command about the sidebar's own window, which another window's page doesn't give. */
function obey<K extends keyof Commands>(
  channel: K,
  fn: (...args: Commands[K]) => void,
  only?: (sender: WebContents) => boolean,
): void {
  ipcMain.on(channel, (e, ...args: unknown[]) => {
    if (only && !only(e.sender)) return;
    timed(channel, () => {
      fn(...(args as Commands[K]));
    });
  });
}

/** Links' titles and icons (links.ts). */
export function registerLinkIpc(icons: Icons): void {
  answer("link:title", (url) => pageTitle(url));
  answer("link:icon", (url) => icons.of(url));
}

/** Sidebar bottom micro-dashboard stats (main/stats.ts). */
export function registerStatsIpc(stats: StatsService): void {
  answer("stats:get", () => stats.snapshot());
  answer("stats:refresh", () => stats.refreshAll());
  answer("stats:set-config", (config) => stats.setConfig(config));
  obey("stats:usage-limits", (plans) => stats.setUsageLimits(plans));
}

/** Context Task Manager IPC (main/task-manager.ts). */
export function registerTaskManagerIpc(service: TaskManagerService, win: TaskManagerWindow): void {
  answer("task-manager:get", () => service.getLatestSnapshot() ?? service.refresh());
  answer("task-manager:refresh", () => service.refresh());
  answer("task-manager:action", (action) => service.performAction(action));
  obey("task-manager:open", () => win.show());
}

/** Electron offscreen Live App Frames for Canvas (`main/live-frames.ts`). */
export function registerLiveFrameIpc(frames: LiveFrameManager): void {
  ipcMain.on("canvas-frame:sync", (e, specs: Commands["canvas-frame:sync"][0]) => {
    if (Array.isArray(specs)) frames.syncFrames(e.sender, specs);
  });
  ipcMain.on("canvas-frame:input", (_e, frameId: unknown, event: unknown) => {
    if (typeof frameId === "string" && typeof event === "object" && event !== null) {
      frames.sendInput(frameId, event as Commands["canvas-frame:input"][1]);
    }
  });
  ipcMain.on("canvas-frame:reload", (_e, frameId: string) => {
    if (typeof frameId === "string") frames.reload(frameId);
  });
  ipcMain.on("canvas-frame:dispose", (e) => {
    frames.disposeOwner(e.sender);
  });
  answer("canvas-frame:snapshot", (frameId) => frames.captureSnapshot(frameId));
  answer("canvas-frame:inspect", (frameId) => frames.inspectDesign(frameId));
}

const OWN_PAGE_ORIGIN = /^(?:app:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$))/;

/** Zero-picker WebContents capture for own top-level Electron windows (area video issues). */
function registerDisplayMediaCapture(): void {
  session.defaultSession.setDisplayMediaRequestHandler((request, callback) => {
    const frame = request.frame;
    if (!frame || frame.isDestroyed() || frame !== frame.top || !OWN_PAGE_ORIGIN.test(frame.url)) {
      callback({});
      return;
    }
    callback({ video: frame });
  });
}

/** Offline-first issue pins & copy approvals (issues.ts). */
export function registerReviewIpc(review: ReviewSync): void {
  registerDisplayMediaCapture();
  answer("review:load", () => review.load());
  answer("review:create", (input) => review.createPin(input));
  answer("review:dismiss", (id) => review.dismissPin(id));
  answer("review:copy", (update) => review.saveCopy(update));
  answer("review:build-info", (sha, app) => review.fetchBuildInfo(sha, app));
  ipcMain.handle("review:capture", async (e, rect?: { x: number; y: number; width: number; height: number }) => {
    if (e.sender.isDestroyed()) return null;
    const img = rect ? await e.sender.capturePage(rect) : await e.sender.capturePage();
    if (img.isEmpty()) return null;
    return { bytes: new Uint8Array(img.toPNG()), ext: "png" };
  });
}

function windowForSender(sender: WebContents): BaseWindow | null {
  const bw = BrowserWindow.fromWebContents(sender);
  if (bw) return bw;
  for (const win of BaseWindow.getAllWindows()) {
    if (win.contentView.children.some((c) => "webContents" in c && c.webContents === sender)) return win;
  }
  return null;
}

/** A window with a private thread on its page is out of any screenshot or screen share; otherwise
 *  it can be captured, so the user can send screenshots (2026-11-23). Each window as its own page
 *  says. */
function registerCaptureIpc(): void {
  ipcMain.on("attention:private", (e, on: unknown) => {
    windowForSender(e.sender)?.setContentProtection(on === true);
  });
}

/** The sidebar's own window: its layout, the keyboard, its width, its focus. Its page's alone, not a
 *  window of its own's (popout.ts). */
function registerWindowIpc(sidebar: SidebarWindow): void {
  const mine = (sender: WebContents): boolean => sidebar.owns(sender);
  answer("wm:set", (change) => sidebar.setLayout(change), { from: mine, elsewise: () => sidebar.status() });
  answer("wm:status", () => sidebar.status());
  answer("wm:debug", () => sidebar.debug());

  obey("win:take-keyboard", () => sidebar.summon({ kind: "composer" }), mine);
  obey("win:yield", () => sidebar.yieldFocus(), mine);
  obey("win:columns", (n) => sidebar.setColumns(n), mine);
  obey("win:dom-focus", (focused) => sidebar.setDomFocus(focused), mine);
  obey("win:summon-drawn", () => summonReached("drawn"), mine);
}

export function registerIpc(assets: Assets, store: StoreOptions, sidebar: SidebarWindow, usage: UsageLog): void {
  answer("store:options", () => {
    startReached("log");
    return store;
  });
  answer("capture:region", async (caption) => {
    const res = await capture(assets);
    // The capture UI takes the keyboard away; come back to caption it.
    if ("attachment" in res && caption) sidebar.summon({ kind: "outline" });
    return res;
  });
  answer("asset:store", (bytes, ext) => {
    if (!/^[a-z0-9]{1,8}$/.test(ext) || !(bytes instanceof Uint8Array) || bytes.length > MAX_ASSET) return null;
    return assetName(assets.store(Buffer.from(bytes), ext));
  });
  registerWindowIpc(sidebar);
  registerCaptureIpc();
  obey("diag:report", (problem) => report({ ...problem, source: "renderer" }));
  obey("diag:stall", (ms: unknown, message: unknown) => pageStall(ms, message));
  obey("open:external", (url) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  obey("open:asset", (name) => {
    if (ASSET_NAME.test(name)) void shell.openPath(assets.path(name));
  });
  obey("clipboard:write", (text) => void clipboard.writeText(text));
  obey("usage:record", (counts: unknown) => usage.take(counts));
}
