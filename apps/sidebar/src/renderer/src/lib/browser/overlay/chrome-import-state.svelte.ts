// Reactive state controller for the granular Chrome profile import modal.
import { SvelteSet } from "svelte/reactivity";
import type {
  ChromeBookmarkImportMode,
  ChromeCookieConflictMode,
  ChromeHistoryWindowDays,
  ChromeImportPermissionItem,
  ChromeImportReport,
  ChromeImportRequest,
  ChromeProfilePreview,
  ChromeProfileSummary,
} from "$shared/chrome-import";
import type { BrowserStore } from "../browser.svelte";

export type ChromeImportTab = "extensions" | "cookies" | "bookmarks" | "history" | "permissions";
export type HistoryWindowKey = "d7" | "d30" | "d90" | "all";

export const HISTORY_WINDOWS: readonly { readonly key: HistoryWindowKey; readonly days: ChromeHistoryWindowDays }[] = [
  { key: "d7", days: 7 },
  { key: "d30", days: 30 },
  { key: "d90", days: 90 },
  { key: "all", days: 0 },
];

export function permissionKey(item: Pick<ChromeImportPermissionItem, "origin" | "permission">): string {
  return `${item.origin}|${item.permission}`;
}

class SelectionSet {
  private readonly items = new SvelteSet<string>();

  get size(): number {
    return this.items.size;
  }

  has(key: string): boolean {
    return this.items.has(key);
  }

  toggle(key: string): void {
    if (this.items.has(key)) this.items.delete(key);
    else this.items.add(key);
  }

  addAll(keys: Iterable<string>): void {
    for (const key of keys) this.items.add(key);
  }

  removeAll(keys: Iterable<string>): void {
    for (const key of keys) this.items.delete(key);
  }

  replace(keys: Iterable<string>): void {
    this.items.clear();
    this.addAll(keys);
  }

  clear(): void {
    this.items.clear();
  }

  toggleGroup(keys: readonly string[]): void {
    if (keys.length > 0 && keys.every((k) => this.items.has(k))) this.removeAll(keys);
    else this.addAll(keys);
  }

  values(): string[] {
    return [...this.items];
  }
}

export class ChromeImportController {
  profiles = $state.raw<readonly ChromeProfileSummary[]>([]);
  selectedProfileId = $state<string | null>(null);
  preview = $state.raw<ChromeProfilePreview | null>(null);
  loading = $state(false);
  importing = $state(false);
  loadError = $state<string | null>(null);
  importError = $state<string | null>(null);
  report = $state.raw<ChromeImportReport | null>(null);

  activeTab = $state<ChromeImportTab>("extensions");

  readonly selectedExtIds = new SelectionSet();
  copyExtStorage = $state(true);
  extFilter = $state("");

  readonly selectedCookieDomains = new SelectionSet();
  cookieConflict = $state<ChromeCookieConflictMode>("skip");
  cookieFilter = $state("");

  readonly selectedBookmarkUrls = new SelectionSet();
  readonly expandedFolders = new SelectionSet();
  bookmarkMode = $state<ChromeBookmarkImportMode>("pin");

  historyEnabled = $state(true);
  historyWindow = $state<HistoryWindowKey>("d30");

  readonly selectedPermKeys = new SelectionSet();
  overwritePerms = $state(false);

  private loadSeq = 0;

  constructor(private readonly getStore: () => BrowserStore) {}

  get selectedCookieCount(): number {
    if (!this.preview) return 0;
    let total = 0;
    for (const d of this.preview.cookies) {
      if (this.selectedCookieDomains.has(d.domain)) total += d.cookieCount;
    }
    return total;
  }

  historyWindowCount(key: HistoryWindowKey): number {
    const h = this.preview?.history;
    if (!h) return 0;
    if (key === "d7") return h.last7Days;
    if (key === "d30") return h.last30Days;
    if (key === "d90") return h.last90Days;
    return h.totalUrls;
  }

  get selectedHistoryCount(): number {
    return this.historyEnabled ? this.historyWindowCount(this.historyWindow) : 0;
  }

  get hasSelection(): boolean {
    return (
      this.selectedExtIds.size > 0 ||
      this.selectedCookieDomains.size > 0 ||
      this.selectedBookmarkUrls.size > 0 ||
      this.selectedHistoryCount > 0 ||
      this.selectedPermKeys.size > 0
    );
  }

  tabBadge(tab: ChromeImportTab): number {
    if (tab === "extensions") return this.selectedExtIds.size;
    if (tab === "cookies") return this.selectedCookieDomains.size;
    if (tab === "bookmarks") return this.selectedBookmarkUrls.size;
    if (tab === "history") return this.selectedHistoryCount;
    return this.selectedPermKeys.size;
  }

  async init(): Promise<void> {
    this.loading = true;
    this.loadError = null;
    try {
      const list = await this.getStore().listChromeProfiles();
      this.profiles = list;
      const first = list[0]?.id ?? null;
      if (first) await this.selectProfile(first);
      else this.loading = false;
    } catch (err) {
      this.loadError = err instanceof Error ? err.message : String(err);
      this.loading = false;
    }
  }

  async selectProfile(profileId: string): Promise<void> {
    const seq = ++this.loadSeq;
    this.selectedProfileId = profileId;
    this.report = null;
    this.importError = null;
    this.loading = true;
    this.loadError = null;
    try {
      const next = await this.getStore().previewChromeProfile(profileId);
      if (seq !== this.loadSeq) return;
      this.preview = next;
      if (next) this.applyDefaultSelection(next);
    } catch (err) {
      if (seq !== this.loadSeq) return;
      this.loadError = err instanceof Error ? err.message : String(err);
    } finally {
      if (seq === this.loadSeq) this.loading = false;
    }
  }

  private applyDefaultSelection(p: ChromeProfilePreview): void {
    this.selectedExtIds.replace(p.extensions.filter((e) => !e.alreadyInstalled).map((e) => e.id));
    this.selectedCookieDomains.replace(p.cookies.map((c) => c.domain));
    this.selectedBookmarkUrls.clear();
    this.expandedFolders.replace(p.bookmarkFolders.slice(0, 1).map((f) => f.id));
    this.historyEnabled = p.history.totalUrls > 0;
    this.historyWindow = "d30";
    this.selectedPermKeys.replace(p.permissions.map(permissionKey));
  }

  buildRequest(): ChromeImportRequest | null {
    if (!this.selectedProfileId || !this.preview) return null;
    const days: ChromeHistoryWindowDays = HISTORY_WINDOWS.find((w) => w.key === this.historyWindow)?.days ?? 30;
    const chosenPerms = this.preview.permissions
      .filter((p) => this.selectedPermKeys.has(permissionKey(p)))
      .map((p) => ({ origin: p.origin, permission: p.permission, decision: p.decision }));
    return {
      profileId: this.selectedProfileId,
      cookies: {
        enabled: this.selectedCookieDomains.size > 0,
        domains: this.selectedCookieDomains.values(),
        conflict: this.cookieConflict,
      },
      extensions: {
        enabled: this.selectedExtIds.size > 0,
        ids: this.selectedExtIds.values(),
        copyStorage: this.copyExtStorage,
      },
      bookmarks: {
        enabled: this.selectedBookmarkUrls.size > 0,
        urls: this.selectedBookmarkUrls.values(),
        mode: this.bookmarkMode,
      },
      history: {
        enabled: this.selectedHistoryCount > 0,
        days,
        maxEntries: 2500,
      },
      permissions: {
        enabled: chosenPerms.length > 0,
        items: chosenPerms,
        overwrite: this.overwritePerms,
      },
    };
  }

  async runImport(): Promise<void> {
    const req = this.buildRequest();
    if (!req || this.importing) return;
    this.importing = true;
    this.importError = null;
    try {
      this.report = await this.getStore().importFromChrome(req);
    } catch (err) {
      this.importError = err instanceof Error ? err.message : String(err);
    } finally {
      this.importing = false;
    }
  }
}
