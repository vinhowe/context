import { ipcRenderer } from "electron";
import type {
  BrowserActionResult,
  BrowserDownloadAction,
  BrowserFindResult,
  BrowserStateSnapshot,
  BrowserViewportLayout,
} from "../shared/browser-ipc";

export function buildBrowserPreloadApi() {
  return {
    getState: () => ipcRenderer.invoke("browser:state") as Promise<BrowserStateSnapshot>,
    newTab: (url?: string) => ipcRenderer.invoke("browser:new-tab", url) as Promise<number | null>,
    selectTab: (id: number) => ipcRenderer.invoke("browser:select-tab", id) as Promise<void>,
    closeTab: (id: number) => ipcRenderer.invoke("browser:close-tab", id) as Promise<void>,
    navigate: (input: string) => ipcRenderer.invoke("browser:navigate", input) as Promise<void>,
    nav: (action: "back" | "forward" | "reload" | "stop") => ipcRenderer.invoke("browser:nav", action) as Promise<void>,
    zoom: (delta: "in" | "out" | "reset") => ipcRenderer.invoke("browser:zoom", delta) as Promise<void>,
    find: (text: string, forward: boolean, findNext: boolean) =>
      ipcRenderer.invoke("browser:find", text, forward, findNext) as Promise<void>,
    stopFind: () => ipcRenderer.invoke("browser:stop-find") as Promise<void>,
    print: () => ipcRenderer.invoke("browser:print") as Promise<void>,
    savePdf: () => ipcRenderer.invoke("browser:save-pdf") as Promise<BrowserActionResult>,
    devtools: () => ipcRenderer.invoke("browser:devtools") as Promise<void>,
    downloadAction: (id: string, action: BrowserDownloadAction) =>
      ipcRenderer.invoke("browser:download-action", id, action) as Promise<void>,
    clearDownloads: () => ipcRenderer.invoke("browser:clear-downloads") as Promise<void>,
    setLayout: (layout: BrowserViewportLayout) => {
      ipcRenderer.send("browser:layout", layout);
    },
    extLoadUnpacked: () => ipcRenderer.invoke("browser:ext-load-unpacked") as Promise<BrowserActionResult>,
    extReload: (id: string) => ipcRenderer.invoke("browser:ext-reload", id) as Promise<BrowserActionResult>,
    extRemove: (id: string) => ipcRenderer.invoke("browser:ext-remove", id) as Promise<BrowserActionResult>,
    extInstallId: (input: string) =>
      ipcRenderer.invoke("browser:ext-install-id", input) as Promise<BrowserActionResult>,
    extStartSw: (id: string) => ipcRenderer.invoke("browser:ext-start-sw", id) as Promise<BrowserActionResult>,
    extInspectSw: (id: string) => ipcRenderer.invoke("browser:ext-inspect-sw", id) as Promise<BrowserActionResult>,
    extOpenOptions: (id: string) => ipcRenderer.invoke("browser:ext-open-options", id) as Promise<BrowserActionResult>,
    extOpenPopup: (id: string, devtools = false) =>
      ipcRenderer.invoke("browser:ext-open-popup", id, devtools) as Promise<BrowserActionResult>,
    extRevealPath: (id: string) => ipcRenderer.invoke("browser:ext-reveal-path", id) as Promise<BrowserActionResult>,
    extClearLogs: (id?: string) => ipcRenderer.invoke("browser:ext-clear-logs", id) as Promise<void>,
    onState: (cb: (state: BrowserStateSnapshot) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, state: BrowserStateSnapshot) => cb(state);
      ipcRenderer.on("browser:state", handler);
      return () => ipcRenderer.removeListener("browser:state", handler);
    },
    onFindResult: (cb: (res: BrowserFindResult) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, res: BrowserFindResult) => cb(res);
      ipcRenderer.on("browser:find-result", handler);
      return () => ipcRenderer.removeListener("browser:find-result", handler);
    },
    onDownloadsOpen: (cb: (open: boolean) => void): (() => void) => {
      const handler = (_e: Electron.IpcRendererEvent, open: boolean) => cb(open);
      ipcRenderer.on("browser:downloads-open", handler);
      return () => ipcRenderer.removeListener("browser:downloads-open", handler);
    },
  };
}
