import type { SurfacePaletteProvider } from "@context/agents";
import type {
  BrowserActionResult,
  BrowserDownloadAction,
  BrowserFindResult,
  BrowserStateSnapshot,
  BrowserTabSummary,
  BrowserViewportLayout,
} from "$shared/browser-ipc";
import type { OverlayRect } from "$shared/browser-overlay";

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com";

const EMPTY_SNAPSHOT: BrowserStateSnapshot = {
  tabs: [],
  activeTabId: null,
  canReopenClosed: false,
  downloads: [],
  extensions: [],
  extensionLogs: [],
  versions: { electron: "", chrome: "" },
  partition: "persist:browser",
};

const MAX_RENDERER_LOGS = 400;

/** Reactive browser & extensions state for the Context window. */
export class BrowserStore {
  snapshot = $state<BrowserStateSnapshot>(EMPTY_SNAPSHOT);
  findOpen = $state(false);
  findQuery = $state("");
  findResult = $state<BrowserFindResult>({ activeMatchOrdinal: 0, matches: 0 });
  focusAddressSeq = $state(0);
  backdrop = $state<string | null>(null);
  actionError = $state<string | null>(null);

  private unsubs: (() => void)[] = [];
  private connected = false;

  get activeTab(): BrowserTabSummary | null {
    const id = this.snapshot.activeTabId;
    if (id === null) return null;
    return this.snapshot.tabs.find((t) => t.id === id) ?? null;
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
      api.onTabs((payload) => {
        this.snapshot = {
          ...this.snapshot,
          tabs: payload.tabs,
          activeTabId: payload.activeTabId,
          canReopenClosed: payload.canReopenClosed,
        };
      }),
      api.onDownloads((downloads) => {
        this.snapshot = { ...this.snapshot, downloads };
      }),
      api.onExtensions((extensions) => {
        this.snapshot = { ...this.snapshot, extensions };
      }),
      api.onExtLogs((extensionLogs) => {
        this.snapshot = { ...this.snapshot, extensionLogs };
      }),
      api.onExtLogAppend((entry) => {
        const next = [...this.snapshot.extensionLogs, entry];
        const trimmed = next.length > MAX_RENDERER_LOGS ? next.slice(next.length - MAX_RENDERER_LOGS) : next;
        this.snapshot = { ...this.snapshot, extensionLogs: trimmed };
      }),
      api.onFindResult((res) => {
        this.findResult = res;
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

  async reopenTab(): Promise<number | null> {
    return window.sidebar.browser.reopenTab();
  }

  selectTab(id: number): void {
    void window.sidebar.browser.selectTab(id);
  }

  closeTab(id: number): void {
    void window.sidebar.browser.closeTab(id);
  }

  discardTab(id: number): void {
    void window.sidebar.browser.discardTab(id);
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

  async captureBackdrop(): Promise<void> {
    this.backdrop = await window.sidebar.browser.captureBackdrop();
  }

  clearBackdrop(): void {
    this.backdrop = null;
  }

  openOverlay(kind: "downloads" | "site-info", anchor: OverlayRect): void {
    void window.sidebar.browser.openOverlay(kind, anchor);
  }

  closeOverlay(): void {
    void window.sidebar.browser.closeOverlay();
  }

  focusAddress(): void {
    this.focusAddressSeq += 1;
  }

  toggleFind(open?: boolean): void {
    this.findOpen = open ?? !this.findOpen;
    if (!this.findOpen) {
      this.findQuery = "";
      this.findResult = { activeMatchOrdinal: 0, matches: 0 };
      void window.sidebar.browser.stopFind();
    }
  }

  runFind(text: string, forward = true, findNext = false): void {
    this.findQuery = text;
    void window.sidebar.browser.find(text, forward, findNext);
  }

  print(): void {
    void window.sidebar.browser.print();
  }

  async savePdf(): Promise<void> {
    this.recordResult(await window.sidebar.browser.savePdf());
  }

  devtools(): void {
    void window.sidebar.browser.devtools();
  }

  downloadAction(id: string, action: BrowserDownloadAction): void {
    void window.sidebar.browser.downloadAction(id, action);
  }

  clearDownloads(): void {
    void window.sidebar.browser.clearDownloads();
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

  async toggleExtension(id: string, enabled: boolean): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extToggle(id, enabled);
    this.recordResult(res);
    return res;
  }

  async watchExtension(id: string, watching: boolean): Promise<BrowserActionResult> {
    const res = await window.sidebar.browser.extWatch(id, watching);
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

  clearLogs(id?: string): void {
    void window.sidebar.browser.extClearLogs(id);
  }

  private recordResult(res: BrowserActionResult): void {
    this.actionError = res.ok ? null : (res.error ?? "Action failed");
  }
}

interface BrowserPaletteOptions {
  store: BrowserStore;
  isBrowserActive: () => boolean;
  onOpenTab: (id: number) => void;
  onNewTab: (url?: string) => void;
  onReopenTab: () => void;
  onOpenExtensions: () => void;
}

function browserPaletteCommands(opts: BrowserPaletteOptions) {
  return [
    {
      kind: "command" as const,
      key: "browser:new-tab",
      title: "New browser tab",
      surface: "Browser",
      keywords: "web chrome open tab",
      run: () => opts.onNewTab(),
    },
    ...(opts.store.snapshot.canReopenClosed
      ? [
          {
            kind: "command" as const,
            key: "browser:reopen-tab",
            title: "Reopen closed browser tab",
            surface: "Browser",
            keywords: "undo reopen closed tab",
            run: () => opts.onReopenTab(),
          },
        ]
      : []),
    {
      kind: "command" as const,
      key: "browser:extensions",
      title: "Extensions & Debug",
      surface: "Browser",
      keywords: "chrome extensions unpacked service worker debug",
      run: () => opts.onOpenExtensions(),
    },
    {
      kind: "command" as const,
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
      kind: "command" as const,
      key: "browser:web-store",
      title: "Open Chrome Web Store",
      surface: "Browser",
      keywords: "install extension webstore",
      run: () => opts.onNewTab(CHROME_WEB_STORE_URL),
    },
  ];
}

export function createBrowserPaletteProvider(opts: BrowserPaletteOptions): SurfacePaletteProvider {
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
    getCommands: () => browserPaletteCommands(opts),
  };
}
