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

function toggleKey(set: SvelteSet<string>, key: string): void {
  if (set.has(key)) set.delete(key);
  else set.add(key);
}

function replaceKeys(set: SvelteSet<string>, keys: Iterable<string>): void {
  set.clear();
  for (const key of keys) set.add(key);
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

  readonly selectedExtIds = new SvelteSet<string>();
  copyExtStorage = $state(true);
  extFilter = $state("");

  readonly selectedCookieDomains = new SvelteSet<string>();
  cookieConflict = $state<ChromeCookieConflictMode>("skip");
  cookieFilter = $state("");

  readonly selectedBookmarkUrls = new SvelteSet<string>();
  readonly expandedFolders = new SvelteSet<string>();
  bookmarkMode = $state<ChromeBookmarkImportMode>("pin");

  historyEnabled = $state(true);
  historyWindow = $state<HistoryWindowKey>("d30");

  readonly selectedPermKeys = new SvelteSet<string>();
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

  get selectedHistoryCount(): number {
    const h = this.preview?.history;
    if (!h || !this.historyEnabled) return 0;
    if (this.historyWindow === "d7") return h.last7Days;
    if (this.historyWindow === "d30") return h.last30Days;
    if (this.historyWindow === "d90") return h.last90Days;
    return h.totalUrls;
  }

  get hasSelection(): boolean {
    return (
      this.selectedExtIds.size > 0 ||
      this.selectedCookieDomains.size > 0 ||
      this.selectedBookmarkUrls.size > 0 ||
      (this.historyEnabled && this.selectedHistoryCount > 0) ||
      this.selectedPermKeys.size > 0
    );
  }

  tabBadge(tab: ChromeImportTab): number {
    if (tab === "extensions") return this.selectedExtIds.size;
    if (tab === "cookies") return this.selectedCookieDomains.size;
    if (tab === "bookmarks") return this.selectedBookmarkUrls.size;
    if (tab === "history") return this.historyEnabled ? this.selectedHistoryCount : 0;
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
    replaceKeys(
      this.selectedExtIds,
      p.extensions.filter((e) => !e.alreadyInstalled).map((e) => e.id),
    );
    replaceKeys(
      this.selectedCookieDomains,
      p.cookies.map((c) => c.domain),
    );
    this.selectedBookmarkUrls.clear();
    replaceKeys(
      this.expandedFolders,
      p.bookmarkFolders.slice(0, 1).map((f) => f.id),
    );
    this.historyEnabled = p.history.totalUrls > 0;
    this.historyWindow = "d30";
    replaceKeys(this.selectedPermKeys, p.permissions.map(permissionKey));
  }

  toggleExtension(id: string): void {
    toggleKey(this.selectedExtIds, id);
  }

  selectExtensions(mode: "all" | "new" | "none"): void {
    const exts = this.preview?.extensions ?? [];
    if (mode === "none") this.selectedExtIds.clear();
    else if (mode === "new")
      replaceKeys(
        this.selectedExtIds,
        exts.filter((e) => !e.alreadyInstalled).map((e) => e.id),
      );
    else
      replaceKeys(
        this.selectedExtIds,
        exts.map((e) => e.id),
      );
  }

  toggleCookieDomain(domain: string): void {
    toggleKey(this.selectedCookieDomains, domain);
  }

  selectCookieDomains(mode: "all" | "none", visibleDomains?: readonly string[]): void {
    if (mode === "none") {
      if (!visibleDomains) this.selectedCookieDomains.clear();
      else for (const d of visibleDomains) this.selectedCookieDomains.delete(d);
      return;
    }
    const target = visibleDomains ?? this.preview?.cookies.map((c) => c.domain) ?? [];
    for (const d of target) this.selectedCookieDomains.add(d);
  }

  toggleBookmarkUrl(url: string): void {
    toggleKey(this.selectedBookmarkUrls, url);
  }

  toggleFolderExpanded(folderId: string): void {
    toggleKey(this.expandedFolders, folderId);
  }

  toggleFolderSelection(urls: readonly string[]): void {
    const allSelected = urls.length > 0 && urls.every((u) => this.selectedBookmarkUrls.has(u));
    for (const u of urls) {
      if (allSelected) this.selectedBookmarkUrls.delete(u);
      else this.selectedBookmarkUrls.add(u);
    }
  }

  selectAllBookmarks(select: boolean): void {
    if (!select) {
      this.selectedBookmarkUrls.clear();
      return;
    }
    const urls = (this.preview?.bookmarkFolders ?? []).flatMap((f) => f.bookmarks.map((b) => b.url));
    replaceKeys(this.selectedBookmarkUrls, urls);
  }

  togglePermission(key: string): void {
    toggleKey(this.selectedPermKeys, key);
  }

  selectAllPermissions(select: boolean): void {
    if (!select) this.selectedPermKeys.clear();
    else replaceKeys(this.selectedPermKeys, (this.preview?.permissions ?? []).map(permissionKey));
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
        domains: [...this.selectedCookieDomains],
        conflict: this.cookieConflict,
      },
      extensions: {
        enabled: this.selectedExtIds.size > 0,
        ids: [...this.selectedExtIds],
        copyStorage: this.copyExtStorage,
      },
      bookmarks: {
        enabled: this.selectedBookmarkUrls.size > 0,
        urls: [...this.selectedBookmarkUrls],
        mode: this.bookmarkMode,
      },
      history: {
        enabled: this.historyEnabled && this.selectedHistoryCount > 0,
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
