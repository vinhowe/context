import { sidebar } from "$lib/ipc";
import type { SurfacePaletteItem, SurfacePaletteProvider } from "@context/agents";
import { classifyBrowserInput, normalizedUrlMatchKey } from "$shared/browser-url";
import type { BrowserStore } from "./browser.svelte";

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com";

export interface BrowserPaletteOptions {
  readonly store: BrowserStore;
  readonly isBrowserActive: () => boolean;
  readonly getHiddenTabUids?: () => ReadonlySet<string>;
  readonly onOpenTab: (uid: string, split?: boolean) => void;
  readonly onNewTab: (url?: string) => void;
  readonly onReopenTab: () => void;
  readonly onOpenExtensions: () => void;
  readonly getDestinationLabel?: () => string | null;
}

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
            () => void opts.store.api.togglePinTab(active.uid),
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
      void opts.store.runAction(opts.store.api.extLoadUnpacked(), true);
    }),
    browserCommand("browser:web-store", "Open Chrome Web Store", "install extension webstore", () =>
      opts.onNewTab(CHROME_WEB_STORE_URL),
    ),
    browserCommand(
      "browser:import-chrome",
      "Import from Chrome",
      "chrome import cookies extensions bookmarks history permissions migrate profile",
      () => void opts.store.api.openChromeImport(),
    ),
    browserCommand(
      "browser:history",
      "Browser History",
      "history visited urls recent pages",
      () => void opts.store.api.openHistory(),
    ),
    {
      kind: "command" as const,
      key: "context:task-manager",
      title: "Task Manager",
      surface: "Context",
      keywords: "memory ram leak cpu processes heap snapshot gc task manager footprint",
      run: () => sidebar.openTaskManager(),
    },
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

function buildUrlQueryItems(opts: BrowserPaletteOptions, url: string, reason: string): SurfacePaletteItem[] {
  const destLabel = opts.getDestinationLabel?.();
  const subtitle = destLabel ? `in ${destLabel} (${reason})` : `Unassigned (${reason})`;
  const targetKey = normalizedUrlMatchKey(url);
  const hiddenUids = opts.getHiddenTabUids?.();
  const existing = opts.store.snapshot.tabs.find(
    (t) => !hiddenUids?.has(t.uid) && normalizedUrlMatchKey(t.url) === targetKey,
  );
  const items: SurfacePaletteItem[] = [
    {
      kind: "surface_item",
      key: "browser:open-url",
      title: `Open ${url}`,
      subtitle,
      badge: "Link",
      icon: "globe",
      priority: "pin-top",
      usesDestination: true,
      run: () => opts.onNewTab(url),
    },
  ];
  if (existing) {
    items.push({
      kind: "surface_item",
      key: `browser:existing-url:${existing.uid}`,
      title: `Switch to open tab: ${existing.title || existing.url}`,
      subtitle: existing.url,
      badge: "Open tab",
      icon: "globe",
      priority: "pin-top",
      onSplit: () => opts.onOpenTab(existing.uid, true),
      run: () => opts.onOpenTab(existing.uid),
    });
  }
  return items;
}

function browserQueryItems(opts: BrowserPaletteOptions, rawQuery: string): SurfacePaletteItem[] {
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];
  const classified = classifyBrowserInput(trimmed);
  if (classified.kind === "url") return buildUrlQueryItems(opts, classified.url, classified.reason);
  const destLabel = opts.getDestinationLabel?.();
  return [
    {
      kind: "surface_item",
      key: "browser:search-web",
      title: `Search web for "${trimmed}"`,
      subtitle: destLabel ? `in ${destLabel}` : "Unassigned",
      badge: "Web",
      icon: "search",
      priority: "fallback",
      usesDestination: true,
      run: () => opts.onNewTab(trimmed),
    },
  ];
}

async function searchBrowserPalette(query: string, opts: BrowserPaletteOptions): Promise<SurfacePaletteItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  const openUrls = new Set(opts.store.snapshot.tabs.map((t) => t.url));
  const history = await opts.store.api.searchHistory(trimmed, 6).catch(() => []);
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
  return historyItems;
}

export function createBrowserPaletteProvider(opts: BrowserPaletteOptions): SurfacePaletteProvider {
  return {
    id: "browser",
    label: "Browser",
    isActive: opts.isBrowserActive,
    getItems: () => {
      const hiddenUids = opts.getHiddenTabUids?.();
      return opts.store.snapshot.tabs
        .filter((tab) => !hiddenUids?.has(tab.uid))
        .map((tab) => ({
          kind: "surface_item",
          key: `browser-tab:${tab.uid}`,
          title: tab.title,
          subtitle: tab.url,
          icon: "globe",
          isCurrent: opts.isBrowserActive() && opts.store.snapshot.activeTabUid === tab.uid,
          keywords: `browser tab web ${tab.title} ${tab.url}`,
          onSplit: () => opts.onOpenTab(tab.uid, true),
          run: () => opts.onOpenTab(tab.uid),
        }));
    },
    getCommands: () => browserPaletteCommands(opts),
    getQueryItems: (query) => browserQueryItems(opts, query),
    search: (query) => searchBrowserPalette(query, opts),
  };
}
