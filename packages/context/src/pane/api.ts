// The sidebar's window onto main (`window.sidebar`, preload/index.ts), stood in for in a Chrome side
// panel, where there's no main. The log is the sidebar's own store (LiveStore, docs/livestore.md):
// kept in the extension's storage, its leader shared by every pane (as the Mac's windows share
// theirs), synced with the hub, so a pane is a client like any other. Links open in a tab, their
// icons and titles from the hub's previews (preview.ts), pictures pasted are kept there (assets.ts);
// what's the Mac's alone (the screen, the window, notifications) is quietly nothing.
import type { SidebarApi } from "../../../../apps/sidebar/src/preload/index";
import type { Pushes, SidebarStatus, StoreOptions } from "$shared/ipc";
import { HUB_HTTP_URL, HUB_WS_URL } from "../config";
import { storeAsset } from "./assets";
import { previewOf } from "./preview";

const HUB = HUB_HTTP_URL;

/** The real store ("prod", as the Mac's is named), this browser's own copy of it. */
const STORE: StoreOptions = {
  device: "chrome-panel",
  store: "prod",
  hub: HUB_WS_URL,
  storage: "opfs",
};

const on =
  <K extends keyof Pushes>(_channel: K) =>
  (_cb: (payload: Pushes[K]) => void): void =>
    undefined; // (nothing pushes: there's no main)

const nothing = (): void => undefined;
const unsub = (): (() => void) => nothing;
const unsupportedBrowserAction = () => Promise.resolve({ ok: false, error: "unsupported" });
const status: SidebarStatus = { pinned: true, side: "right", native: false, trusted: false };
const browserApi: SidebarApi["browser"] = {
  getState: () =>
    Promise.resolve({
      tabs: [],
      activeTabId: null,
      canReopenClosed: false,
      downloads: [],
      extensions: [],
      extensionLogs: [],
      versions: { electron: "", chrome: "" },
      partition: "persist:browser",
    }),
  newTab: () => Promise.resolve(null),
  selectTab: () => Promise.resolve(undefined),
  closeTab: () => Promise.resolve(undefined),
  reopenTab: () => Promise.resolve(null),
  discardTab: () => Promise.resolve(undefined),
  toggleMute: () => Promise.resolve(undefined),
  duplicateTab: () => Promise.resolve(null),
  openTabMenu: () => Promise.resolve(undefined),
  openHistoryMenu: () => Promise.resolve(undefined),
  selectionText: () => Promise.resolve(""),
  stepTab: () => Promise.resolve(undefined),
  jumpTab: () => Promise.resolve(undefined),
  navigate: () => Promise.resolve(undefined),
  nav: () => Promise.resolve(undefined),
  zoom: () => Promise.resolve(undefined),
  find: () => Promise.resolve(undefined),
  stopFind: () => Promise.resolve(undefined),
  print: () => Promise.resolve(undefined),
  savePage: unsupportedBrowserAction,
  savePdf: unsupportedBrowserAction,
  copyUrl: () => Promise.resolve(false),
  devtools: () => Promise.resolve(undefined),
  downloadAction: () => Promise.resolve(undefined),
  clearDownloads: () => Promise.resolve(undefined),
  openOverlay: () => Promise.resolve(undefined),
  closeOverlay: () => Promise.resolve(undefined),
  getOverlayState: () => Promise.resolve({ kind: "none" }),
  overlayAction: () => Promise.resolve(undefined),
  setLayout: nothing,
  extLoadUnpacked: unsupportedBrowserAction,
  extReload: unsupportedBrowserAction,
  extRemove: unsupportedBrowserAction,
  extToggle: unsupportedBrowserAction,
  extWatch: unsupportedBrowserAction,
  extInstallId: unsupportedBrowserAction,
  extStartSw: unsupportedBrowserAction,
  extInspectSw: unsupportedBrowserAction,
  extOpenOptions: unsupportedBrowserAction,
  extOpenPopup: unsupportedBrowserAction,
  extRevealPath: unsupportedBrowserAction,
  extClearLogs: () => Promise.resolve(undefined),
  onTabs: unsub,
  onDownloads: unsub,
  onExtensions: unsub,
  onExtLogs: unsub,
  onExtLogAppend: unsub,
  onFindResult: unsub,
  onOverlayState: unsub,
  onHostCommand: unsub,
};

export const panelApi: SidebarApi = {
  storeOptions: () => Promise.resolve(STORE),
  linkTitle: async (url) => (await previewOf(url)).title ?? null,
  linkIcon: async (url) => (await previewOf(url)).icon ?? null,
  capture: () => Promise.resolve({ cancelled: true }),
  remindUp: nothing, // (reminders are the Mac's notifications)
  onRemindSaid: on("remind:said"),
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
  openContext: nothing,
  contextReady: nothing,
  onContextNavigate: on("context:navigate"),
  popOut: nothing, // (a pane in the browser panel has no windows of its own)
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
  reviewLoad: () => Promise.resolve({ pins: [], copy: {} }),
  reviewCreate: () => Promise.resolve(null),
  reviewDismiss: () => Promise.resolve(false),
  reviewCopy: () => Promise.resolve(null),
  reviewCapture: () => Promise.resolve(null),
  reviewBuildInfo: () => Promise.resolve(null),
  report: nothing,
  reportStall: nothing, // (a pane's frames aren't the Mac's)
  openExternal: (url) => void chrome.tabs.create({ url }),
  openAsset: (name) => void chrome.tabs.create({ url: `${HUB}/assets/${encodeURIComponent(name)}` }),
  copy: (text) => void navigator.clipboard.writeText(text),
  recordUsage: nothing,
  pendingUpdate: () => Promise.resolve(null),
  buildInfo: () => Promise.resolve({ runningSha: null, stagedSha: null }),
  onUpdateChanged: on("update:changed"),
  restartToUpdate: nothing,
  canvasFramesSync: nothing,
  canvasFramesInput: nothing,
  canvasFramesReload: nothing,
  canvasFramesDispose: nothing,
  canvasFramesSnapshot: () => Promise.resolve(null),
  canvasFramesInspect: () => Promise.resolve(null),
  onCanvasFrameStatus: () => nothing,
  onCanvasFrameVideo: () => nothing,
  browser: browserApi,
};
