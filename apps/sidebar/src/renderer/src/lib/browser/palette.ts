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
    search: (query) => Promise.resolve(query.trim() ? [browserQueryItem(query, opts.onNewTab)] : []),
  };
}
