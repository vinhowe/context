import type { SidebarApi } from "../../src/preload/index";

/** Installed into the behavior test page via `STUB` before `installWindowApi`. */
export function installBrowserApi(): void {
  const api: SidebarApi["browser"] = {
    getState: () =>
      Promise.resolve({
        tabs: [],
        activeTabId: null,
        downloads: [],
        extensions: [],
        extensionLogs: [],
        versions: { electron: "", chrome: "" },
        partition: "persist:browser",
      }),
    newTab: () => Promise.resolve(null),
    selectTab: () => Promise.resolve(),
    closeTab: () => Promise.resolve(),
    navigate: () => Promise.resolve(),
    nav: () => Promise.resolve(),
    zoom: () => Promise.resolve(),
    find: () => Promise.resolve(),
    stopFind: () => Promise.resolve(),
    print: () => Promise.resolve(),
    savePdf: () => Promise.resolve({ ok: true }),
    devtools: () => Promise.resolve(),
    downloadAction: () => Promise.resolve(),
    clearDownloads: () => Promise.resolve(),
    setLayout: () => undefined,
    extLoadUnpacked: () => Promise.resolve({ ok: false, error: "stub" }),
    extReload: () => Promise.resolve({ ok: false, error: "stub" }),
    extRemove: () => Promise.resolve({ ok: false, error: "stub" }),
    extInstallId: () => Promise.resolve({ ok: false, error: "stub" }),
    extStartSw: () => Promise.resolve({ ok: false, error: "stub" }),
    extInspectSw: () => Promise.resolve({ ok: false, error: "stub" }),
    extOpenOptions: () => Promise.resolve({ ok: false, error: "stub" }),
    extOpenPopup: () => Promise.resolve({ ok: false, error: "stub" }),
    extRevealPath: () => Promise.resolve({ ok: false, error: "stub" }),
    extClearLogs: () => Promise.resolve(),
    onState: () => () => undefined,
    onFindResult: () => () => undefined,
    onDownloadsOpen: () => () => undefined,
  };
  (window as unknown as { __test: { browserApi?: SidebarApi["browser"] } }).__test.browserApi = api;
}
