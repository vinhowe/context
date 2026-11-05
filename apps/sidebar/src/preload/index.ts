// The renderer's window onto main: `window.sidebar`, typed by the contract in $shared/ipc.
import { contextBridge, ipcRenderer } from "electron";
import type { Commands, Pushes, Requests } from "../shared/ipc";

const invoke = <K extends keyof Requests>(channel: K, ...args: Requests[K]["args"]) =>
  ipcRenderer.invoke(channel, ...args) as Promise<Requests[K]["result"]>;
const tell = <K extends keyof Commands>(channel: K, ...args: Commands[K]) => {
  ipcRenderer.send(channel, ...args);
};
const on =
  <K extends keyof Pushes>(channel: K) =>
  (cb: (payload: Pushes[K]) => void) => {
    ipcRenderer.on(channel, (_e, payload: Pushes[K]) => {
      cb(payload);
    });
  };

const api = {
  load: () => invoke("store:load"),
  topWindows: (tasks: Requests["attention:tops"]["args"][0]) => invoke("attention:tops", tasks),
  linkTitle: (url: string) => invoke("link:title", url),
  linkIcon: (url: string) => invoke("link:icon", url),
  append: (drafts: Requests["store:append"]["args"][0]) => invoke("store:append", drafts),
  onEvents: on("store:events"),
  syncStatus: () => invoke("sync:status"),
  onSync: on("sync:changed"),
  useServer: (server: Requests["server:use"]["args"][0]) => invoke("server:use", server),

  capture: (request: Requests["capture:region"]["args"][0]) => invoke("capture:region", request),
  storeAsset: (bytes: Uint8Array, ext: string) => invoke("asset:store", bytes, ext),
  onCaptured: on("capture:done"),

  yieldFocus: () => tell("win:yield"),
  takeKeyboard: () => tell("win:take-keyboard"),
  onYielding: on("win:yielding"),
  onSummon: on("win:summon"),
  onWritingOpen: on("write:open"),
  onWritingTabs: on("write:tabs"),
  onWritingCloseTab: on("write:close-tab"),
  writingTab: (to: Commands["write:tab"][0]) => tell("write:tab", to),
  writingTabClosed: (entry: Commands["write:tab-closed"][0]) => tell("write:tab-closed", entry),
  cohereOpen: (report: Commands["cohere:open"][0] = null) => tell("cohere:open", report),
  cohereClose: () => tell("cohere:close"),
  onCohereOpen: on("cohere:open"),
  onWarm: on("win:warm"),
  onPedal: on("pedal"),
  onBoxAnswer: on("box:answer"),
  openBox: (show: Commands["box:open"][0]) => tell("box:open", show),
  showTask: (task: Commands["task:shown"][0]) => tell("task:shown", task),
  openWriting: (entry: Commands["write:open"][0]) => tell("write:open", entry),
  inPrivate: (on: boolean) => tell("attention:private", on),
  onInset: on("win:inset"),
  reportFocus: (focused: boolean) => tell("win:dom-focus", focused),
  summonDrawn: () => tell("win:summon-drawn"),
  onCycle: on("win:cycle"),

  setLayout: (change: Requests["wm:set"]["args"][0]) => invoke("wm:set", change),
  status: () => invoke("wm:status"),
  onStatus: on("wm:changed"),
  debug: () => invoke("wm:debug"),

  report: (problem: Commands["diag:report"][0]) => tell("diag:report", problem),
  openExternal: (url: string) => tell("open:external", url),
  openAsset: (name: string) => tell("open:asset", name),
  copy: (text: string) => tell("clipboard:write", text),
  recordUsage: (counts: Commands["usage:record"][0]) => tell("usage:record", counts),
};

contextBridge.exposeInMainWorld("sidebar", api);

export type SidebarApi = typeof api;
