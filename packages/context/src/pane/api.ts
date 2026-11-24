// The sidebar's window onto main (`window.sidebar`, preload/index.ts), stood in for in a Chrome side
// panel, where there's no main: the sidebar's store keeps the log in the panel's storage and syncs it
// with the hub itself (docs/livestore.md); links in a tab, their icons and titles from the hub's
// previews (preview.ts), pictures pasted kept there (assets.ts); what's the Mac's alone (the screen,
// the window) quietly nothing. What you write is entries, stances, filings and pins: a visit or a task
// said from a pane isn't (time on X is counted by looks anyway).
import type { SidebarApi } from "../../../../apps/sidebar/src/preload/index";
import type { Pushes, SidebarStatus, StoreOptions } from "$shared/ipc";
import { storeAsset } from "./assets";
import { previewOf } from "./preview";

const HUB = "http://neutron:9330";

const store: StoreOptions = {
  device: "chrome-panel",
  store: "prod",
  hub: "ws://neutron:9330/sync",
  server: "prod",
  storage: "opfs",
  skip: ["focus", "unfocus", "track", "task", "back", "leave", "drop"],
};

const listeners: Partial<Record<string, ((payload: unknown) => void)[]>> = {};
const on =
  <K extends keyof Pushes>(channel: K) =>
  (cb: (payload: Pushes[K]) => void): void => {
    (listeners[channel] ??= []).push(cb as (payload: unknown) => void);
  };

const nothing = (): void => undefined;
const status: SidebarStatus = { pinned: true, side: "right", native: false, trusted: false };

export const panelApi: SidebarApi = {
  storeOptions: () => Promise.resolve(store),
  onCommit: on("store:commit"),
  useServer: () => Promise.resolve("there" as const), // (the panel's hub is the real one, always)
  linkTitle: async (url) => (await previewOf(url)).title ?? null,
  linkIcon: async (url) => (await previewOf(url)).icon ?? null,
  capture: () => Promise.resolve({ cancelled: true }),
  storeAsset, // (on the hub: assets.ts)
  onCaptured: on("capture:done"),
  yieldFocus: nothing,
  takeKeyboard: nothing,
  onYielding: on("win:yielding"),
  onSummon: on("win:summon"),
  onWritingOpen: on("write:open"),
  onWritingTabs: on("write:tabs"),
  onWritingCloseTab: on("write:close-tab"),
  writingTab: nothing,
  writingTabClosed: nothing,
  onWarm: on("win:warm"),
  openWriting: nothing,
  popOut: nothing, // (a pane in the browser panel has no windows of its own)
  copyLoad: () => Promise.resolve([]),
  copySay: nothing, // (copy is reviewed in the sidebar's windows)
  inPrivate: nothing,
  onInset: on("win:inset"),
  reportFocus: nothing,
  setColumns: nothing,
  summonDrawn: nothing,
  onCycle: on("win:cycle"),
  setLayout: () => Promise.resolve(status),
  status: () => Promise.resolve(status),
  onStatus: on("wm:changed"),
  debug: () => Promise.resolve({ status: { ok: true } }),
  report: nothing,
  openExternal: (url) => void chrome.tabs.create({ url }),
  openAsset: (name) => void chrome.tabs.create({ url: `${HUB}/assets/${encodeURIComponent(name)}` }),
  copy: (text) => void navigator.clipboard.writeText(text),
  recordUsage: nothing,
};
