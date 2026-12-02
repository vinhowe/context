import type {
  BrowserActionResult,
  BrowserDownloadAction,
  BrowserFindResult,
  BrowserHostCommand,
  BrowserRequests,
  BrowserStateSnapshot,
  BrowserTabSummary,
  BrowserViewportLayout,
} from "$shared/browser-ipc";
import type { BrowserOverlayAction, BrowserOverlaySpec, OverlayRect } from "$shared/browser-overlay";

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
  overlay = $state<BrowserOverlaySpec>({ kind: "none" });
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

  connect(onHostCommand?: (cmd: BrowserHostCommand) => void): () => void {
    if (this.connected) return () => undefined;
    this.connected = true;
    const api = window.sidebar.browser;
    void api.getState().then((next) => {
      this.snapshot = next;
    });
    void api.getOverlayState().then((spec) => {
      this.overlay = spec;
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
      api.onOverlayState((spec) => {
        this.overlay = spec;
      }),
      ...(onHostCommand ? [api.onHostCommand(onHostCommand)] : []),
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

  stepTab(delta: -1 | 1): void {
    void window.sidebar.browser.stepTab(delta);
  }

  jumpTab(index: number): void {
    void window.sidebar.browser.jumpTab(index);
  }

  navigate(input: string): void {
    void window.sidebar.browser.navigate(input);
  }

  nav(action: BrowserRequests["browser:nav"]["args"][0]): void {
    void window.sidebar.browser.nav(action);
  }

  zoom(delta: "in" | "out" | "reset"): void {
    void window.sidebar.browser.zoom(delta);
  }

  setLayout(layout: BrowserViewportLayout): void {
    window.sidebar.browser.setLayout(layout);
  }

  openOverlay(kind: "downloads" | "site-info", anchor: OverlayRect): void {
    void window.sidebar.browser.openOverlay(kind, anchor);
  }

  closeOverlay(): void {
    void window.sidebar.browser.closeOverlay();
  }

  overlayAction(action: BrowserOverlayAction): void {
    void window.sidebar.browser.overlayAction(action);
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

  async savePage(): Promise<void> {
    const res = await window.sidebar.browser.savePage();
    if (res.error !== "cancelled") this.recordResult(res);
  }

  copyUrl(): void {
    void window.sidebar.browser.copyUrl();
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
