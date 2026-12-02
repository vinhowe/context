import type { SurfacePaletteProvider } from "@context/agents";
import {
  BROWSER_PARTITION,
  type BrowserActionResult,
  type BrowserDownloadAction,
  type BrowserExtensionInfo,
  type BrowserFindResult,
  type BrowserStateSnapshot,
  type BrowserTabSummary,
  type BrowserViewportLayout,
} from "$shared/browser-ipc";

const EMPTY_STATE: BrowserStateSnapshot = {
  tabs: [],
  activeTabId: null,
  downloads: [],
  extensions: [],
  extensionLogs: [],
  versions: { electron: "", chrome: "" },
  partition: BROWSER_PARTITION,
};

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com";

export class BrowserStore {
  snapshot = $state<BrowserStateSnapshot>(EMPTY_STATE);
  findOpen = $state(false);
  findQuery = $state("");
  findResult = $state<BrowserFindResult>({ activeMatchOrdinal: 0, matches: 0 });
  downloadsOpen = $state(false);
  actionError = $state<string | null>(null);
  focusAddressSeq = $state(0);

  private connected = false;
  private unsubs: (() => void)[] = [];

  get activeTab(): BrowserTabSummary | null {
    const id = this.snapshot.activeTabId;
    if (id === null) return null;
    return this.snapshot.tabs.find((t) => t.id === id) ?? null;
  }

  get extensionErrorCount(): number {
    return this.snapshot.extensions.reduce((sum, e) => sum + e.errorCount, 0);
  }

  get extensionWarningCount(): number {
    return this.snapshot.extensions.reduce((sum, e) => sum + e.warningCount, 0);
  }

  get activeDownloadCount(): number {
    return this.snapshot.downloads.filter((d) => d.status === "progressing" || d.status === "paused").length;
  }

  connect(): () => void {
    if (this.connected) return () => undefined;
    this.connected = true;
    const api = window.sidebar.browser;
    void api.getState().then((next) => {
      this.snapshot = next;
    });
    this.unsubs = [
      api.onState((next) => {
        this.snapshot = next;
      }),
      api.onFindResult((res) => {
        this.findResult = res;
      }),
      api.onDownloadsOpen((open) => {
        if (open) this.downloadsOpen = true;
      }),
    ];
    return () => {
      for (const stop of this.unsubs) stop();
      this.unsubs = [];
      this.connected = false;
    };
  }

  async openTab(url?: string): Promise<number | null> {
    return window.sidebar.browser.newTab(url);
  }

  selectTab(id: number): void {
    void window.sidebar.browser.selectTab(id);
  }

  closeTab(id: number): void {
    void window.sidebar.browser.closeTab(id);
  }

  navigate(input: string): void {
    void window.sidebar.browser.navigate(input);
  }

  nav(action: "back" | "forward" | "reload" | "stop"): void {
    void window.sidebar.browser.nav(action);
  }

  zoom(delta: "in" | "out" | "reset"): void {
    void window.sidebar.browser.zoom(delta);
  }

  setLayout(layout: BrowserViewportLayout): void {
    window.sidebar.browser.setLayout(layout);
  }

  focusAddress(): void {
    this.focusAddressSeq += 1;
  }

  toggleFind(force?: boolean): void {
    const next = force ?? !this.findOpen;
    this.findOpen = next;
    if (!next) {
      this.findQuery = "";
      this.findResult = { activeMatchOrdinal: 0, matches: 0 };
      void window.sidebar.browser.stopFind();
    }
  }

  runFind(query: string, forward = true, findNext = false): void {
    this.findQuery = query;
    void window.sidebar.browser.find(query, forward, findNext);
  }

  toggleDownloads(force?: boolean): void {
    this.downloadsOpen = force ?? !this.downloadsOpen;
  }

  downloadAction(id: string, action: BrowserDownloadAction): void {
    void window.sidebar.browser.downloadAction(id, action);
  }

  clearDownloads(): void {
    void window.sidebar.browser.clearDownloads();
  }

  print(): void {
    void window.sidebar.browser.print();
  }

  async savePdf(): Promise<void> {
    const res = await window.sidebar.browser.savePdf();
    this.recordResult(res);
  }

  devtools(): void {
    void window.sidebar.browser.devtools();
  }

  async loadUnpacked(): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extLoadUnpacked();
    if (res.error !== "cancelled") this.recordResult(res);
    return res;
  }

  async reloadExtension(id: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extReload(id);
    this.recordResult(res);
    return res;
  }

  async removeExtension(id: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extRemove(id);
    this.recordResult(res);
    return res;
  }

  async installByIdOrUrl(input: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extInstallId(input);
    this.recordResult(res);
    return res;
  }

  async startServiceWorker(id: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extStartSw(id);
    this.recordResult(res);
    return res;
  }

  async inspectServiceWorker(id: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extInspectSw(id);
    this.recordResult(res);
    return res;
  }

  async openOptions(id: string): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extOpenOptions(id);
    this.recordResult(res);
    return res;
  }

  async openPopup(id: string, devtools = false): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extOpenPopup(id, devtools);
    this.recordResult(res);
    return res;
  }

  revealExtensionPath(id: string): void {
    void window.sidebar.browser.extRevealPath(id);
  }

  clearLogs(extensionId?: string): void {
    void window.sidebar.browser.extClearLogs(extensionId);
  }

  extensionById(id: string): BrowserExtensionInfo | undefined {
    return this.snapshot.extensions.find((e) => e.id === id);
  }

  private recordResult(res: BrowserActionResult): void {
    this.actionError = res.ok ? null : (res.error ?? "Action failed");
  }
}

export function createBrowserPaletteProvider(opts: {
  store: BrowserStore;
  isBrowserActive: () => boolean;
  onOpenTab: (id: number) => void;
  onNewTab: (url?: string) => void;
  onOpenExtensions: () => void;
}): SurfacePaletteProvider {
  return {
    id: "browser",
    label: "Browser",
    isActive: opts.isBrowserActive,
    getItems: () =>
      opts.store.snapshot.tabs.map((tab) => ({
        kind: "surface_item",
        key: `browser-tab:${tab.id}`,
        title: tab.title,
        subtitle: tab.url,
        isCurrent: opts.isBrowserActive() && opts.store.snapshot.activeTabId === tab.id,
        keywords: `browser tab web ${tab.title} ${tab.url}`,
        run: () => opts.onOpenTab(tab.id),
      })),
    getCommands: () => [
      {
        kind: "command",
        key: "browser:new-tab",
        title: "New browser tab",
        surface: "Browser",
        keywords: "web chrome open tab",
        run: () => opts.onNewTab(),
      },
      {
        kind: "command",
        key: "browser:extensions",
        title: "Extensions & Debug",
        surface: "Browser",
        keywords: "chrome extensions unpacked service worker debug",
        run: () => opts.onOpenExtensions(),
      },
      {
        kind: "command",
        key: "browser:load-unpacked",
        title: "Load unpacked Chrome extension",
        surface: "Browser",
        keywords: "extension manifest unpacked dev",
        run: () => {
          opts.onOpenExtensions();
          void opts.store.loadUnpacked();
        },
      },
      {
        kind: "command",
        key: "browser:web-store",
        title: "Open Chrome Web Store",
        surface: "Browser",
        keywords: "install extension webstore",
        run: () => opts.onNewTab(CHROME_WEB_STORE_URL),
      },
    ],
  };
}
