// Main's side of the IPC contract ($shared/ipc): every request and command the renderer can make.
import { join } from "node:path";
import { BrowserWindow, clipboard, ipcMain, shell, type WebContents } from "electron";
import { ASSET_NAME, assetName } from "@note-agent/hub/protocol";
import type { Commands, Requests, Server } from "$shared/ipc";
import { MAX_ASSET, storeAsset } from "./assets.js";
import { captureInto } from "./capture.js";
import { report } from "./diag.js";
import type { TaskBorder } from "./border.js";
import type { PedalBox } from "./box.js";
import type { WindowHistory } from "./attention.js";
import type { Holds } from "./holds.js";
import { pageTitle, type Icons } from "./links.js";
import { summonReached } from "./latency.js";
import { startReached } from "./startup.js";
import { restartOn } from "./server.js";
import type { EventLog } from "./store.js";
import type { SyncClient } from "./sync.js";
import type { UsageLog } from "./usage.js";
import type { SidebarWindow } from "./window.js";

type Handler<K extends keyof Requests> = (
  ...args: Requests[K]["args"]
) => Requests[K]["result"] | Promise<Requests[K]["result"]>;

/** A request only the sidebar's own page acts on; from a window of its own (popout.ts), `elsewise`. */
interface Only<K extends keyof Requests> {
  from: (sender: WebContents) => boolean;
  elsewise: Handler<K>;
}

function answer<K extends keyof Requests>(channel: K, fn: Handler<K>, only?: Only<K>): void {
  ipcMain.handle(channel, (e, ...args: unknown[]) =>
    (only && !only.from(e.sender) ? only.elsewise : fn)(...(args as Requests[K]["args"])),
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
    fn(...(args as Commands[K]));
  });
}

/** The current task, shown around the screen (border.ts). */
export function registerTaskIpc(border: TaskBorder, box: PedalBox): void {
  obey("task:shown", (strip) => {
    border.show(strip);
  });
  obey("box:open", (show) => {
    box.show(show);
  });
}

/** What was in front during tasks (attention.ts). */
export function registerAttentionIpc(history: WindowHistory | null, holds: Holds): void {
  answer("attention:tops", (tasks) => history?.tops(tasks) ?? tasks.map(() => ({ windows: [], ms: 0 })));
  // A private thread on a page: nothing of the screen kept meanwhile (and see registerCaptureIpc).
  obey("attention:private", (on: unknown) => {
    holds.set("private", on === true);
  });
}

/** Links' titles and icons (links.ts). */
export function registerLinkIpc(icons: Icons): void {
  answer("link:title", (url) => pageTitle(url));
  answer("link:icon", (url) => icons.of(url));
}

/** :dev and :prod (server.ts), on this Mac's hub `on` (null: a test's data dir). */
export function registerServerIpc(on: Server | null): void {
  answer("server:use", (server) => {
    if (on === null) return "test";
    if (server === on) return "there";
    restartOn(server);
    return "restarting";
  });
}

/** A window with a private thread on its page is out of any screenshot or screen share; otherwise
 *  it can be captured, so the user can send screenshots (2026-11-23). Each window as its own page
 *  says. Always on: not only with the pedals (registerAttentionIpc). */
function registerCaptureIpc(): void {
  ipcMain.on("attention:private", (e, on: unknown) => {
    BrowserWindow.fromWebContents(e.sender)?.setContentProtection(on === true);
  });
}

/** The sidebar's own window: its layout, the keyboard, its width, its focus. Its page's alone, not a
 *  window of its own's (popout.ts). */
function registerWindowIpc(sidebar: SidebarWindow): void {
  const mine = (sender: WebContents): boolean => sidebar.owns(sender);
  answer("wm:set", (change) => sidebar.setLayout(change), { from: mine, elsewise: () => sidebar.status() });
  answer("wm:status", () => sidebar.status());
  answer("wm:debug", () => sidebar.debug());

  obey(
    "win:take-keyboard",
    () => {
      sidebar.summon({ kind: "composer" });
    },
    mine,
  );
  obey(
    "win:yield",
    () => {
      sidebar.yieldFocus();
    },
    mine,
  );
  obey(
    "win:columns",
    (n) => {
      sidebar.setColumns(n);
    },
    mine,
  );
  obey(
    "win:dom-focus",
    (focused) => {
      sidebar.setDomFocus(focused);
    },
    mine,
  );
  obey(
    "win:summon-drawn",
    () => {
      summonReached("drawn");
    },
    mine,
  );
}

export function registerIpc(log: EventLog, sync: SyncClient | null, sidebar: SidebarWindow, usage: UsageLog): void {
  answer("store:load", () => {
    startReached("log");
    return log.events;
  });
  answer("store:append", (drafts) => log.append(drafts).map((e) => e.id));
  answer("sync:status", () => sync?.status ?? { state: "off" as const, pending: 0 });
  answer("capture:region", async ({ thread, caption }) => {
    const res = await captureInto(log, thread);
    // The capture UI takes the keyboard away; come back to caption it.
    if (res.entry && caption) sidebar.summon({ kind: "caption", entry: res.entry });
    return res;
  });
  answer("asset:store", (bytes, ext) => {
    if (!/^[a-z0-9]{1,8}$/.test(ext) || !(bytes instanceof Uint8Array) || bytes.length > MAX_ASSET) return null;
    return assetName(storeAsset(log.assetsDir, Buffer.from(bytes), ext));
  });
  registerWindowIpc(sidebar);
  registerCaptureIpc();
  obey("diag:report", (problem) => {
    report({ ...problem, source: "renderer" });
  });
  obey("open:external", (url) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
  });
  obey("open:asset", (name) => {
    if (ASSET_NAME.test(name)) void shell.openPath(join(log.assetsDir, name));
  });
  obey("clipboard:write", (text) => {
    clipboard.writeText(text);
  });
  obey("usage:record", (counts: unknown) => {
    usage.take(counts);
  });
}
