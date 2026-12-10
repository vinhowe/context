import type { SurfacePaletteItem, SurfacePaletteProvider } from "@context/agents";
import type { BrowserStore } from "./browser.svelte";

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com";

export interface BrowserPaletteOptions {
  readonly store: BrowserStore;
  readonly isBrowserActive: () => boolean;
  readonly onOpenTab: (id: number) => void;
  readonly onNewTab: (url?: string) => void;
  readonly onReopenTab: () => void;
  readonly onOpenExtensions: () => void;
}

const URL_HINT = /^(?:[a-z][a-z0-9+.-]*:\/\/|localhost(?::\d+)?(?:\/|$)|[^\s/]+\.[a-z]{2,}(?::\d+)?(?:\/|$))/i;

function browserCommand(key: string, title: string, keywords: string, run: () => void) {
  return { kind: "command" as const, key, title, surface: "Browser", keywords, run };
}

function browserPaletteCommands(opts: BrowserPaletteOptions) {
  const active = opts.store.activeTab;
  return [
    browserCommand("browser:new-tab", "New browser tab", "web chrome open tab", () => opts.onNewTab()),
    ...(active
      ? [
          browserCommand(
            "browser:toggle-pin-tab",
            active.pinned ? "Unpin current URL" : "Pin current URL",
            "pin unpin favorite bookmark tab url",
            () => opts.store.togglePinTab(active.id),
          ),
        ]
      : []),
    ...(opts.store.snapshot.canReopenClosed
      ? [browserCommand("browser:reopen-tab", "Reopen closed browser tab", "undo reopen closed tab", opts.onReopenTab)]
      : []),
    browserCommand(
      "browser:extensions",
      "Extensions & Debug",
      "chrome extensions unpacked service worker debug",
      opts.onOpenExtensions,
    ),
    browserCommand("browser:load-unpacked", "Load unpacked Chrome extension", "extension manifest unpacked dev", () => {
      opts.onOpenExtensions();
      void opts.store.loadUnpacked();
    }),
    browserCommand("browser:web-store", "Open Chrome Web Store", "install extension webstore", () =>
      opts.onNewTab(CHROME_WEB_STORE_URL),
    ),
    browserCommand(
      "browser:import-chrome",
      "Import from Chrome",
      "chrome import cookies extensions bookmarks history permissions migrate profile",
      () => opts.store.openChromeImport(),
    ),
    browserCommand("browser:history", "Browser History", "history visited urls recent pages", () =>
      opts.store.openHistory(),
    ),
    ...(!opts.store.snapshot.isDefaultBrowser
      ? [
          browserCommand(
            "browser:set-default-browser",
            "Set Context as default browser",
            "default browser http https macos links",
            () => {
              void opts.store.setDefaultBrowser();
            },
          ),
        ]
      : []),
  ];
}

function browserQueryItem(query: string, onNewTab: (url?: string) => void): SurfacePaletteItem {
  const trimmed = query.trim();
  const isUrl = URL_HINT.test(trimmed);
  return {
    kind: "surface_item",
    key: "browser:open-query",
    title: isUrl ? `Open ${trimmed}` : `Search web for "${trimmed}"`,
    subtitle: "New browser tab",
    badge: "Browser",
    keywords: trimmed,
    run: () => onNewTab(trimmed),
  };
}

async function searchBrowserPalette(query: string, opts: BrowserPaletteOptions): Promise<SurfacePaletteItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const openUrls = new Set(opts.store.snapshot.tabs.map((t) => t.url));
  const history = await opts.store.searchHistory(trimmed, 6).catch(() => []);
  const historyItems: SurfacePaletteItem[] = history
    .filter((entry) => !openUrls.has(entry.url))
    .map((entry) => ({
      kind: "surface_item" as const,
      key: `browser-history:${entry.url}`,
      title: entry.title || entry.url,
      subtitle: entry.url,
      badge: "History",
      keywords: `history ${entry.title} ${entry.url}`,
      run: () => opts.onNewTab(entry.url),
    }));
  return [...historyItems, browserQueryItem(trimmed, opts.onNewTab)];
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
    search: (query) => searchBrowserPalette(query, opts),
  };
}
