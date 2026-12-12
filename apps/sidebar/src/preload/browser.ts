import { ipcRenderer } from "electron";
import type { BrowserCommands, BrowserPushes, BrowserRequests } from "../shared/browser-ipc";

type InvokeApi<R, M extends Record<string, keyof R>> = {
  [K in keyof M]: R[M[K]] extends { args: infer A extends unknown[]; result: infer Res }
    ? (...args: A) => Promise<Res>
    : never;
};
type SendApi<C, M extends Record<string, keyof C>> = {
  [K in keyof M]: C[M[K]] extends infer A extends unknown[] ? (...args: A) => void : never;
};
type OnApi<P, M extends Record<string, keyof P>> = {
  [K in keyof M]: (cb: (payload: P[M[K]]) => void) => void;
};
type ListenApi<P, M extends Record<string, keyof P>> = {
  [K in keyof M]: (cb: (payload: P[M[K]]) => void) => () => void;
};

export function ipcListen<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

function bind(
  out: Record<string, unknown>,
  entries: Record<string, unknown> | undefined,
  make: (channel: string) => unknown,
): void {
  if (!entries) return;
  for (const [name, ch] of Object.entries(entries)) out[name] = make(ch as string);
}

export function buildPreloadBridge<R, C, P>() {
  return <
    const I extends Record<string, keyof R> = Record<never, never>,
    const S extends Record<string, keyof C> = Record<never, never>,
    const O extends Record<string, keyof P> = Record<never, never>,
    const L extends Record<string, keyof P> = Record<never, never>,
  >(spec: {
    invoke?: I;
    send?: S;
    on?: O;
    listen?: L;
  }): InvokeApi<R, I> & SendApi<C, S> & OnApi<P, O> & ListenApi<P, L> => {
    const out: Record<string, unknown> = {};
    bind(
      out,
      spec.invoke,
      (ch) =>
        (...args: unknown[]) =>
          ipcRenderer.invoke(ch, ...args),
    );
    bind(
      out,
      spec.send,
      (ch) =>
        (...args: unknown[]) =>
          ipcRenderer.send(ch, ...args),
    );
    bind(out, spec.on, (ch) => (cb: (payload: unknown) => void) => {
      ipcRenderer.on(ch, (_e, payload: unknown) => cb(payload));
    });
    bind(out, spec.listen, (ch) => (cb: (payload: unknown) => void) => ipcListen(ch, cb));
    return out as InvokeApi<R, I> & SendApi<C, S> & OnApi<P, O> & ListenApi<P, L>;
  };
}

const BROWSER_INVOKE = {
  getState: "browser:state",
  newTab: "browser:new-tab",
  setTabPartition: "browser:set-tab-partition",
  setPrivateTabs: "browser:set-private-tabs",
  clearPartitionData: "browser:clear-partition-data",
  selectTab: "browser:select-tab",
  closeTab: "browser:close-tab",
  reopenTab: "browser:reopen-tab",
  discardTab: "browser:discard-tab",
  toggleMute: "browser:toggle-mute",
  togglePinTab: "browser:toggle-pin-tab",
  resetPinnedTab: "browser:reset-pinned-tab",
  duplicateTab: "browser:duplicate-tab",
  openTabMenu: "browser:tab-menu",
  openHistoryMenu: "browser:history-menu",
  selectionText: "browser:selection-text",
  stepTab: "browser:step-tab",
  jumpTab: "browser:jump-tab",
  navigate: "browser:navigate",
  nav: "browser:nav",
  zoom: "browser:zoom",
  find: "browser:find",
  stopFind: "browser:stop-find",
  print: "browser:print",
  savePage: "browser:save-page",
  savePdf: "browser:save-pdf",
  copyUrl: "browser:copy-url",
  devtools: "browser:devtools",
  downloadAction: "browser:download-action",
  clearDownloads: "browser:clear-downloads",
  openOverlay: "browser:open-overlay",
  closeOverlay: "browser:close-overlay",
  getOverlayState: "browser:overlay-state",
  overlayAction: "browser:overlay-action",
  extLoadUnpacked: "browser:ext-load-unpacked",
  extReload: "browser:ext-reload",
  extRemove: "browser:ext-remove",
  extToggle: "browser:ext-toggle",
  extWatch: "browser:ext-watch",
  extInstallId: "browser:ext-install-id",
  extStartSw: "browser:ext-start-sw",
  extInspectSw: "browser:ext-inspect-sw",
  extOpenOptions: "browser:ext-open-options",
  extOpenPopup: "browser:ext-open-popup",
  extRevealPath: "browser:ext-reveal-path",
  extClearLogs: "browser:ext-clear-logs",
  setDefaultBrowser: "browser:set-default-browser",
  searchHistory: "browser:history-search",
  listHistory: "browser:history-list",
  deleteHistory: "browser:history-delete",
  clearHistory: "browser:history-clear",
  openHistory: "browser:open-history",
  openNavOffset: "browser:open-nav-offset",
  viewSource: "browser:view-source",
  suggestSearch: "browser:suggest",
  chromeProfiles: "browser:chrome-profiles",
  chromePreview: "browser:chrome-preview",
  chromeImport: "browser:chrome-import",
  openChromeImport: "browser:open-chrome-import",
} as const satisfies Record<string, keyof BrowserRequests>;

const BROWSER_LISTEN = {
  onTabs: "browser:tabs",
  onTabEvent: "browser:tab-event",
  onDownloads: "browser:downloads",
  onExtensions: "browser:extensions",
  onExtLogs: "browser:ext-logs",
  onExtLogAppend: "browser:ext-log-append",
  onFindResult: "browser:find-result",
  onOverlayState: "browser:overlay-state",
  onHostCommand: "browser:host-command",
} as const satisfies Record<string, keyof BrowserPushes>;

export function buildBrowserPreloadApi() {
  return buildPreloadBridge<BrowserRequests, BrowserCommands, BrowserPushes>()({
    invoke: BROWSER_INVOKE,
    send: { setLayout: "browser:layout" },
    listen: BROWSER_LISTEN,
  });
}
