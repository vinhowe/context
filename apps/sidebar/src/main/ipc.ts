// Main's side of the IPC contract ($shared/ipc): every request and command the renderer can make.
import { join } from "node:path";
import { clipboard, ipcMain, shell } from "electron";
import { ASSET_NAME, assetName } from "@note-agent/hub/protocol";
import type { Commands, Requests, Server } from "$shared/ipc";
import { MAX_ASSET, storeAsset } from "./assets.js";
import { captureInto } from "./capture.js";
import { report } from "./diag.js";
import type { TaskBorder } from "./border.js";
import type { PedalBox } from "./box.js";
import type { WindowHistory } from "./attention.js";
import type { Screenshots } from "./shots.js";
import type { Holds } from "./holds.js";
import { isSpans } from "$shared/attention";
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

function answer<K extends keyof Requests>(channel: K, fn: Handler<K>): void {
  ipcMain.handle(channel, (_e, ...args: unknown[]) => fn(...(args as Requests[K]["args"])));
}

function obey<K extends keyof Commands>(channel: K, fn: (...args: Commands[K]) => void): void {
  ipcMain.on(channel, (_e, ...args: unknown[]) => {
    fn(...(args as Commands[K]));
  });
}

/** The current task, shown around the screen (border.ts). */
export function registerTaskIpc(border: TaskBorder, box: PedalBox, shots: Screenshots): void {
  obey("task:shown", (strip) => {
    border.show(strip);
    shots.follow(strip?.current?.id ?? null);
  });
  obey("box:open", (show) => {
    box.show(show);
  });
  obey("task:replay", (spans: unknown, color: unknown) => {
    const want = isSpans(spans) && typeof color === "string" ? spans : null;
    void (want ? shots.around(want) : Promise.resolve({ near: [] })).then(({ near }) => {
      border.replay(near, typeof color === "string" ? color : "");
    });
  });
}

/** What was in front during tasks (attention.ts). */
export function registerAttentionIpc(history: WindowHistory | null, holds: Holds): void {
  answer("attention:tops", (tasks) => history?.tops(tasks) ?? tasks.map(() => ({ windows: [], ms: 0 })));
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
  answer("wm:set", (change) => sidebar.setLayout(change));
  answer("wm:status", () => sidebar.status());
  answer("wm:debug", () => sidebar.debug());

  obey("win:take-keyboard", () => {
    sidebar.summon({ kind: "composer" });
  });
  obey("win:yield", () => {
    sidebar.yieldFocus();
  });
  obey("win:dom-focus", (focused) => {
    sidebar.setDomFocus(focused);
  });
  obey("win:summon-drawn", () => {
    summonReached("drawn");
  });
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
