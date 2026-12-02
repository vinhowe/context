import { ipcRenderer } from "electron";
import type { BrowserCommands, BrowserPushes, BrowserRequests } from "../shared/browser-ipc";

function invokeBrowser<K extends keyof BrowserRequests>(
  channel: K,
  ...args: BrowserRequests[K]["args"]
): Promise<BrowserRequests[K]["result"]> {
  return ipcRenderer.invoke(channel, ...args) as Promise<BrowserRequests[K]["result"]>;
}

function sendBrowser<K extends keyof BrowserCommands>(channel: K, ...args: BrowserCommands[K]): void {
  ipcRenderer.send(channel, ...args);
}

function listenBrowser<K extends keyof BrowserPushes>(channel: K, cb: (payload: BrowserPushes[K]) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, payload: BrowserPushes[K]) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function buildExtensionPreloadApi() {
  return {
    extLoadUnpacked: () => invokeBrowser("browser:ext-load-unpacked"),
    extReload: (id: string) => invokeBrowser("browser:ext-reload", id),
    extRemove: (id: string) => invokeBrowser("browser:ext-remove", id),
    extToggle: (id: string, enabled: boolean) => invokeBrowser("browser:ext-toggle", id, enabled),
    extWatch: (id: string, watching: boolean) => invokeBrowser("browser:ext-watch", id, watching),
    extInstallId: (input: string) => invokeBrowser("browser:ext-install-id", input),
    extStartSw: (id: string) => invokeBrowser("browser:ext-start-sw", id),
    extInspectSw: (id: string) => invokeBrowser("browser:ext-inspect-sw", id),
    extOpenOptions: (id: string) => invokeBrowser("browser:ext-open-options", id),
    extOpenPopup: (id: string, devtools = false) => invokeBrowser("browser:ext-open-popup", id, devtools),
    extRevealPath: (id: string) => invokeBrowser("browser:ext-reveal-path", id),
    extClearLogs: (id?: string) => invokeBrowser("browser:ext-clear-logs", id),
  };
}

export function buildBrowserPreloadApi() {
  return {
    getState: () => invokeBrowser("browser:state"),
    newTab: (url?: string) => invokeBrowser("browser:new-tab", url),
    selectTab: (id: number) => invokeBrowser("browser:select-tab", id),
    closeTab: (id: number) => invokeBrowser("browser:close-tab", id),
    reopenTab: () => invokeBrowser("browser:reopen-tab"),
    discardTab: (id: number) => invokeBrowser("browser:discard-tab", id),
    toggleMute: (id: number) => invokeBrowser("browser:toggle-mute", id),
    duplicateTab: (id: number) => invokeBrowser("browser:duplicate-tab", id),
    openTabMenu: (id: number) => invokeBrowser("browser:tab-menu", id),
    openHistoryMenu: (direction: "back" | "forward") => invokeBrowser("browser:history-menu", direction),
    selectionText: () => invokeBrowser("browser:selection-text"),
    stepTab: (delta: -1 | 1) => invokeBrowser("browser:step-tab", delta),
    jumpTab: (index: number) => invokeBrowser("browser:jump-tab", index),
    navigate: (input: string) => invokeBrowser("browser:navigate", input),
    nav: (action: BrowserRequests["browser:nav"]["args"][0]) => invokeBrowser("browser:nav", action),
    zoom: (delta: "in" | "out" | "reset") => invokeBrowser("browser:zoom", delta),
    find: (text: string, forward: boolean, findNext: boolean) => invokeBrowser("browser:find", text, forward, findNext),
    stopFind: () => invokeBrowser("browser:stop-find"),
    print: () => invokeBrowser("browser:print"),
    savePage: () => invokeBrowser("browser:save-page"),
    savePdf: () => invokeBrowser("browser:save-pdf"),
    copyUrl: () => invokeBrowser("browser:copy-url"),
    devtools: () => invokeBrowser("browser:devtools"),
    downloadAction: (id: string, action: BrowserRequests["browser:download-action"]["args"][1]) =>
      invokeBrowser("browser:download-action", id, action),
    clearDownloads: () => invokeBrowser("browser:clear-downloads"),
    openOverlay: (
      kind: BrowserRequests["browser:open-overlay"]["args"][0],
      anchor: BrowserRequests["browser:open-overlay"]["args"][1],
    ) => invokeBrowser("browser:open-overlay", kind, anchor),
    closeOverlay: () => invokeBrowser("browser:close-overlay"),
    getOverlayState: () => invokeBrowser("browser:overlay-state"),
    overlayAction: (action: BrowserRequests["browser:overlay-action"]["args"][0]) =>
      invokeBrowser("browser:overlay-action", action),
    setLayout: (layout: BrowserCommands["browser:layout"][0]) => sendBrowser("browser:layout", layout),
    ...buildExtensionPreloadApi(),
    onTabs: (cb: (payload: BrowserPushes["browser:tabs"]) => void) => listenBrowser("browser:tabs", cb),
    onDownloads: (cb: (payload: BrowserPushes["browser:downloads"]) => void) => listenBrowser("browser:downloads", cb),
    onExtensions: (cb: (payload: BrowserPushes["browser:extensions"]) => void) =>
      listenBrowser("browser:extensions", cb),
    onExtLogs: (cb: (payload: BrowserPushes["browser:ext-logs"]) => void) => listenBrowser("browser:ext-logs", cb),
    onExtLogAppend: (cb: (payload: BrowserPushes["browser:ext-log-append"]) => void) =>
      listenBrowser("browser:ext-log-append", cb),
    onFindResult: (cb: (payload: BrowserPushes["browser:find-result"]) => void) =>
      listenBrowser("browser:find-result", cb),
    onOverlayState: (cb: (payload: BrowserPushes["browser:overlay-state"]) => void) =>
      listenBrowser("browser:overlay-state", cb),
    onHostCommand: (cb: (payload: BrowserPushes["browser:host-command"]) => void) =>
      listenBrowser("browser:host-command", cb),
  };
}
