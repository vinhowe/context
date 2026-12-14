import { sidebar } from "$lib/ipc";
import type {
  BrowserActionResult,
  BrowserFindResult,
  BrowserHostCommand,
  BrowserPreloadApi,
  BrowserStateSnapshot,
  BrowserTabEvent,
  BrowserTabSummary,
} from "$shared/browser-ipc";
import type { BrowserOverlaySpec, OverlayRect } from "$shared/browser-overlay";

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

  /** Typed preload bridge (`sidebar.browser`) for direct browser IPC calls. */
  get api(): BrowserPreloadApi {
    return sidebar.browser;
  }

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

  findStateFor(tabUid?: string | null): TabFindState {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    return uid !== null ? (this.findByTab[uid] ?? EMPTY_FIND) : EMPTY_FIND;
  }

  private activeFindState(): TabFindState {
    return this.findStateFor(this.snapshot.activeTabUid);
  }

  private pruneFindByTab(tabs: readonly BrowserTabSummary[]): void {
    const keys = Object.keys(this.findByTab);
    if (keys.length === 0) return;
    const isLive = (uid: string) => tabs.some((t) => t.uid === uid);
    if (keys.every(isLive)) return;
    this.findByTab = Object.fromEntries(Object.entries(this.findByTab).filter(([k]) => isLive(k)));
  }

  private patchFindFor(tabUid: string | null | undefined, patch: Partial<TabFindState>): void {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    if (uid === null) return;
    const prev = this.findByTab[uid] ?? EMPTY_FIND;
    this.findByTab = { ...this.findByTab, [uid]: { ...prev, ...patch } };
  }

  private patchActiveFind(patch: Partial<TabFindState>): void {
    this.patchFindFor(this.snapshot.activeTabUid, patch);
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
    const { api } = this;
    const markHydrated = () => {
      if (this.hydrated) return;
      this.hydrated = true;
      opts?.onHydrated?.(this.snapshot);
    };
    void api.getState().then((next) => {
      this.snapshot = next;
      this.pruneFindByTab(next.tabs);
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
        this.pruneFindByTab(payload.tabs);
        markHydrated();
      }),
      ...(opts?.onTabEvent ? [api.onTabEvent(opts.onTabEvent)] : []),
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
    const next = await this.api.getState();
    this.snapshot = next;
    this.hydrated = true;
    return next;
  }

  // Convenience shorthands shared with timeline workspace coordination.
  openTab = (url?: string, partition?: string): Promise<string | null> =>
    this.api.newTab(url, partition ? { partition } : undefined);
  setTabPartition = (uids: readonly string[], partition: string): Promise<undefined> =>
    this.api.setTabPartition(uids, partition);
  setPrivateTabs = (uids: readonly string[]): void => void this.api.setPrivateTabs(uids);
  clearPartitionData = (partition: string): Promise<BrowserActionResult> =>
    this.runAction(this.api.clearPartitionData(partition));
  reopenTab = (): Promise<string | null> => this.api.reopenTab();
  selectTab = (uid: string): void => void this.api.selectTab(uid);
  closeTab = (uid: string): void => void this.api.closeTab(uid);
  openOverlay = (kind: "downloads" | "site-info" | "extensions", anchor: OverlayRect): void =>
    void this.api.openOverlay(kind, anchor);

  focusAddress(): void {
    this.focusAddressSeq += 1;
  }

  toggleFind(open?: boolean, tabUid?: string | null): void {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    const state = this.findStateFor(uid);
    const next = open ?? !state.open;
    if (uid !== null && uid !== this.snapshot.activeTabUid) {
      this.selectTab(uid);
    }
    if (!next) {
      this.patchFindFor(uid, { open: false, result: { activeMatchOrdinal: 0, matches: 0 } });
      void this.api.stopFind();
      return;
    }
    this.patchFindFor(uid, { open: true });
    this.focusFindSeq += 1;
    if (state.query) void this.api.find(state.query, true, false);
  }

  runFind(text: string, forward = true, findNext = false, tabUid?: string | null): void {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    if (uid !== null && uid !== this.snapshot.activeTabUid) {
      this.selectTab(uid);
    }
    this.patchFindFor(uid, { open: true, query: text });
    void this.api.find(text, forward, findNext);
  }

  findStep(forward: boolean, tabUid?: string | null): void {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    const query = this.findStateFor(uid).query;
    if (!query) {
      this.toggleFind(true, uid);
      return;
    }
    this.runFind(query, forward, true, uid);
  }

  async useSelectionForFind(tabUid?: string | null): Promise<void> {
    const uid = tabUid ?? this.snapshot.activeTabUid;
    if (uid !== null && uid !== this.snapshot.activeTabUid) {
      this.selectTab(uid);
    }
    const selected = await this.api.selectionText();
    if (selected) this.runFind(selected, true, false, uid);
  }

  markUrlCopied(): void {
    this.urlCopied = true;
    if (this.copiedTimer) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.urlCopied = false;
      this.copiedTimer = null;
    }, COPIED_BADGE_MS);
  }

  async runAction(call: Promise<BrowserActionResult>, ignoreCancel = false): Promise<BrowserActionResult> {
    const res = await call;
    if (!ignoreCancel || res.error !== "cancelled") {
      this.actionError = res.ok ? null : (res.error ?? "Action failed");
    }
    return res;
  }

  async setDefaultBrowser(): Promise<BrowserActionResult> {
    const res = await this.api.setDefaultBrowser();
    this.snapshot = { ...this.snapshot, isDefaultBrowser: res.isDefault };
    this.actionError = res.ok ? null : (res.error ?? "Could not set default browser");
    return res;
  }
}
