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

interface TabFindState {
  readonly open: boolean;
  readonly query: string;
  readonly result: BrowserFindResult;
}

const EMPTY_FIND: TabFindState = { open: false, query: "", result: { activeMatchOrdinal: 0, matches: 0 } };
const MAX_RENDERER_LOGS = 400;
const COPIED_BADGE_MS = 1500;

/** Reactive browser & extensions state for the Context window. */
export class BrowserStore {
  snapshot = $state<BrowserStateSnapshot>(EMPTY_SNAPSHOT);
  private findByTab = $state<Record<number, TabFindState>>({});
  focusAddressSeq = $state(0);
  urlCopied = $state(false);
  overlay = $state<BrowserOverlaySpec>({ kind: "none" });
  actionError = $state<string | null>(null);

  private unsubs: (() => void)[] = [];
  private connected = false;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  get activeTab(): BrowserTabSummary | null {
    const id = this.snapshot.activeTabId;
    if (id === null) return null;
    return this.snapshot.tabs.find((t) => t.id === id) ?? null;
  }

  get findOpen(): boolean {
    return this.activeFindState().open;
  }

  get findQuery(): string {
    return this.activeFindState().query;
  }

  get findResult(): BrowserFindResult {
    return this.activeFindState().result;
  }

  private activeFindState(): TabFindState {
    const id = this.snapshot.activeTabId;
    return id !== null ? (this.findByTab[id] ?? EMPTY_FIND) : EMPTY_FIND;
  }

  private patchActiveFind(patch: Partial<TabFindState>): void {
    const id = this.snapshot.activeTabId;
    if (id === null) return;
    const prev = this.findByTab[id] ?? EMPTY_FIND;
    this.findByTab = { ...this.findByTab, [id]: { ...prev, ...patch } };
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
        this.patchActiveFind({ result: res });
      }),
      api.onOverlayState((spec) => {
        this.overlay = spec;
      }),
      ...(onHostCommand ? [api.onHostCommand(onHostCommand)] : []),
    ];
    return () => {
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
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

  toggleMute(id: number): void {
    void window.sidebar.browser.toggleMute(id);
  }

  openTabMenu(id: number): void {
    void window.sidebar.browser.openTabMenu(id);
  }

  openHistoryMenu(direction: "back" | "forward"): void {
    void window.sidebar.browser.openHistoryMenu(direction);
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
    const next = open ?? !this.findOpen;
    if (!next) {
      this.patchActiveFind({ open: false, query: "", result: { activeMatchOrdinal: 0, matches: 0 } });
      void window.sidebar.browser.stopFind();
      return;
    }
    this.patchActiveFind({ open: true });
  }

  runFind(text: string, forward = true, findNext = false): void {
    this.patchActiveFind({ open: true, query: text });
    void window.sidebar.browser.find(text, forward, findNext);
  }

  findStep(forward: boolean): void {
    const query = this.findQuery;
    if (!query) {
      this.toggleFind(true);
      return;
    }
    this.runFind(query, forward, true);
  }

  async useSelectionForFind(): Promise<void> {
    const selected = await window.sidebar.browser.selectionText();
    if (!selected) return;
    this.runFind(selected, true, false);
  }

  markUrlCopied(): void {
    this.urlCopied = true;
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.urlCopied = false;
      this.copiedTimer = null;
    }, COPIED_BADGE_MS);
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
