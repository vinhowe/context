import type {
  BrowserActionResult,
  BrowserFindResult,
  BrowserHostCommand,
  BrowserRequests,
  BrowserStateSnapshot,
  BrowserTabEvent,
  BrowserTabSummary,
  BrowserViewportLayout,
} from "$shared/browser-ipc";
import type { BrowserOverlayAction, BrowserOverlaySpec, OverlayRect } from "$shared/browser-overlay";
import type {
  BrowserHistoryEntry,
  ChromeImportReport,
  ChromeImportRequest,
  ChromeProfilePreview,
  ChromeProfileSummary,
} from "$shared/chrome-import";

const EMPTY_SNAPSHOT: BrowserStateSnapshot = {
  tabs: [],
  activeTabUid: null,
  canReopenClosed: false,
  downloads: [],
  extensions: [],
  extensionLogs: [],
  versions: { electron: "", chrome: "" },
  partition: "persist:browser",
  isDefaultBrowser: false,
};

interface TabFindState {
  readonly open: boolean;
  readonly query: string;
  readonly result: BrowserFindResult;
}

const EMPTY_FIND: TabFindState = { open: false, query: "", result: { activeMatchOrdinal: 0, matches: 0 } };
const MAX_RENDERER_LOGS = 400;
const COPIED_BADGE_MS = 1500;
const browserApi = () => window.sidebar.browser;

/** Reactive browser & extensions state for the Context window. */
export class BrowserStore {
  snapshot = $state<BrowserStateSnapshot>(EMPTY_SNAPSHOT);
  hydrated = $state(false);
  private findByTab = $state<Record<string, TabFindState>>({});
  focusAddressSeq = $state(0);
  focusFindSeq = $state(0);
  urlCopied = $state(false);
  overlay = $state<BrowserOverlaySpec>({ kind: "none" });
  actionError = $state<string | null>(null);

  private unsubs: (() => void)[] = [];
  private connected = false;
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  get activeTab(): BrowserTabSummary | null {
    const uid = this.snapshot.activeTabUid;
    return uid === null ? null : (this.snapshot.tabs.find((t) => t.uid === uid) ?? null);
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
    const uid = this.snapshot.activeTabUid;
    return uid !== null ? (this.findByTab[uid] ?? EMPTY_FIND) : EMPTY_FIND;
  }

  private patchActiveFind(patch: Partial<TabFindState>): void {
    const uid = this.snapshot.activeTabUid;
    if (uid === null) return;
    const prev = this.findByTab[uid] ?? EMPTY_FIND;
    this.findByTab = { ...this.findByTab, [uid]: { ...prev, ...patch } };
  }

  get activeDownloadCount(): number {
    return this.snapshot.downloads.filter((d) => d.status === "progressing" || d.status === "paused").length;
  }

  connect(opts?: {
    readonly onHostCommand?: (cmd: BrowserHostCommand) => void;
    readonly onTabEvent?: (event: BrowserTabEvent) => void;
    readonly onHydrated?: (snapshot: BrowserStateSnapshot) => void;
  }): () => void {
    if (this.connected) return () => undefined;
    this.connected = true;
    const api = browserApi();
    const markHydrated = () => {
      if (this.hydrated) return;
      this.hydrated = true;
      opts?.onHydrated?.(this.snapshot);
    };
    void api.getState().then((next) => {
      this.snapshot = next;
      markHydrated();
    });
    void api.getOverlayState().then((spec) => (this.overlay = spec));
    this.unsubs = [
      api.onTabs((payload) => {
        this.snapshot = {
          ...this.snapshot,
          tabs: payload.tabs,
          activeTabUid: payload.activeTabUid,
          canReopenClosed: payload.canReopenClosed,
        };
        markHydrated();
      }),
      ...(opts?.onTabEvent ? [api.onTabEvent(opts.onTabEvent)] : []),
      api.onDownloads((downloads) => (this.snapshot = { ...this.snapshot, downloads })),
      api.onExtensions((extensions) => (this.snapshot = { ...this.snapshot, extensions })),
      api.onExtLogs((extensionLogs) => (this.snapshot = { ...this.snapshot, extensionLogs })),
      api.onExtLogAppend((entry) => {
        const next = [...this.snapshot.extensionLogs, entry];
        const trimmed = next.length > MAX_RENDERER_LOGS ? next.slice(next.length - MAX_RENDERER_LOGS) : next;
        this.snapshot = { ...this.snapshot, extensionLogs: trimmed };
      }),
      api.onFindResult((res) => this.patchActiveFind({ result: res })),
      api.onOverlayState((spec) => (this.overlay = spec)),
      ...(opts?.onHostCommand ? [api.onHostCommand(opts.onHostCommand)] : []),
    ];
    return () => {
      if (this.copiedTimer) clearTimeout(this.copiedTimer);
      for (const stop of this.unsubs) stop();
      this.unsubs = [];
      this.connected = false;
    };
  }

  async refreshState(): Promise<BrowserStateSnapshot> {
    const next = await browserApi().getState();
    this.snapshot = next;
    this.hydrated = true;
    return next;
  }

  openTab = (url?: string, partition?: string): Promise<string | null> =>
    browserApi().newTab(url, partition ? { partition } : undefined);
  setTabPartition = (uids: readonly string[], partition: string): Promise<undefined> =>
    browserApi().setTabPartition(uids, partition);
  setPrivateTabs = (uids: readonly string[]): void => void browserApi().setPrivateTabs(uids);
  clearPartitionData = (partition: string): Promise<BrowserActionResult> =>
    this.runExtAction(browserApi().clearPartitionData(partition));
  reopenTab = (): Promise<string | null> => browserApi().reopenTab();
  selectTab = (uid: string): void => void browserApi().selectTab(uid);
  closeTab = (uid: string): void => void browserApi().closeTab(uid);
  toggleMute = (uid: string): void => void browserApi().toggleMute(uid);
  togglePinTab = (uid: string): void => void browserApi().togglePinTab(uid);
  resetPinnedTab = (uid: string): void => void browserApi().resetPinnedTab(uid);
  openTabMenu = (uid: string): void => void browserApi().openTabMenu(uid);
  openHistoryMenu = (direction: "back" | "forward"): void => void browserApi().openHistoryMenu(direction);
  stepTab = (delta: -1 | 1): void => void browserApi().stepTab(delta);
  jumpTab = (index: number): void => void browserApi().jumpTab(index);
  navigate = (input: string): void => void browserApi().navigate(input);
  nav = (action: BrowserRequests["browser:nav"]["args"][0]): void => void browserApi().nav(action);
  zoom = (delta: "in" | "out" | "reset"): void => void browserApi().zoom(delta);
  setLayout = (layout: BrowserViewportLayout): void => browserApi().setLayout(layout);
  openOverlay = (kind: "downloads" | "site-info", anchor: OverlayRect): void =>
    void browserApi().openOverlay(kind, anchor);
  openChromeImport = (): void => void browserApi().openChromeImport();
  openHistory = (): void => void browserApi().openHistory();
  openNavOffset = (offset: -1 | 0 | 1): Promise<string | null> => browserApi().openNavOffset(offset);
  viewSource = (): void => void browserApi().viewSource();
  closeOverlay = (): void => void browserApi().closeOverlay();
  overlayAction = (action: BrowserOverlayAction): void => void browserApi().overlayAction(action);
  searchHistory = (query: string, limit?: number): Promise<readonly BrowserHistoryEntry[]> =>
    browserApi().searchHistory(query, limit);
  listHistory = (query?: string, limit?: number): Promise<readonly BrowserHistoryEntry[]> =>
    browserApi().listHistory(query, limit);
  deleteHistory = (url: string): Promise<undefined> => browserApi().deleteHistory(url);
  clearHistory = (sinceMs: number): Promise<undefined> => browserApi().clearHistory(sinceMs);
  suggestSearch = (query: string): Promise<readonly string[]> => browserApi().suggestSearch(query);
  listChromeProfiles = (): Promise<readonly ChromeProfileSummary[]> => browserApi().chromeProfiles();
  previewChromeProfile = (profileId: string): Promise<ChromeProfilePreview | null> =>
    browserApi().chromePreview(profileId);
  importFromChrome = (req: ChromeImportRequest): Promise<ChromeImportReport> => browserApi().chromeImport(req);
  print = (): void => void browserApi().print();
  copyUrl = (): void => void browserApi().copyUrl();
  devtools = (): void => void browserApi().devtools();
  revealExtensionPath = (id: string): void => void browserApi().extRevealPath(id);
  clearLogs = (id?: string): void => void browserApi().extClearLogs(id);

  focusAddress(): void {
    this.focusAddressSeq += 1;
  }

  toggleFind(open?: boolean): void {
    const next = open ?? !this.findOpen;
    if (!next) {
      this.patchActiveFind({ open: false, query: "", result: { activeMatchOrdinal: 0, matches: 0 } });
      void browserApi().stopFind();
      return;
    }
    this.patchActiveFind({ open: true });
    this.focusFindSeq += 1;
  }

  runFind(text: string, forward = true, findNext = false): void {
    this.patchActiveFind({ open: true, query: text });
    void browserApi().find(text, forward, findNext);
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
    const selected = await browserApi().selectionText();
    if (selected) this.runFind(selected, true, false);
  }

  markUrlCopied(): void {
    this.urlCopied = true;
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.urlCopied = false;
      this.copiedTimer = null;
    }, COPIED_BADGE_MS);
  }

  private async runExtAction(call: Promise<BrowserActionResult>, ignoreCancel = false): Promise<BrowserActionResult> {
    const res = await call;
    if (!ignoreCancel || res.error !== "cancelled") {
      this.actionError = res.ok ? null : (res.error ?? "Action failed");
    }
    return res;
  }

  savePage = (): Promise<BrowserActionResult> => this.runExtAction(browserApi().savePage(), true);
  loadUnpacked = (): Promise<BrowserActionResult> => this.runExtAction(browserApi().extLoadUnpacked(), true);
  reloadExtension = (id: string): Promise<BrowserActionResult> => this.runExtAction(browserApi().extReload(id));
  removeExtension = (id: string): Promise<BrowserActionResult> => this.runExtAction(browserApi().extRemove(id));
  toggleExtension = (id: string, enabled: boolean): Promise<BrowserActionResult> =>
    this.runExtAction(browserApi().extToggle(id, enabled));
  watchExtension = (id: string, watching: boolean): Promise<BrowserActionResult> =>
    this.runExtAction(browserApi().extWatch(id, watching));
  installByIdOrUrl = (input: string): Promise<BrowserActionResult> =>
    this.runExtAction(browserApi().extInstallId(input));
  startServiceWorker = (id: string): Promise<BrowserActionResult> => this.runExtAction(browserApi().extStartSw(id));
  inspectServiceWorker = (id: string): Promise<BrowserActionResult> => this.runExtAction(browserApi().extInspectSw(id));
  openOptions = (id: string): Promise<BrowserActionResult> => this.runExtAction(browserApi().extOpenOptions(id));
  openPopup = (id: string, devtools = false): Promise<BrowserActionResult> =>
    this.runExtAction(browserApi().extOpenPopup(id, devtools));

  async setDefaultBrowser(): Promise<BrowserActionResult> {
    const res = await browserApi().setDefaultBrowser();
    this.snapshot = { ...this.snapshot, isDefaultBrowser: res.isDefault };
    this.actionError = res.ok ? null : (res.error ?? "Could not set default browser");
    return res;
  }
}
