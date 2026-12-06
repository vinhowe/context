import type { SurfacePaletteItem, SurfacePaletteProvider } from "@context/agents";
import { classifyBrowserInput, normalizedUrlMatchKey } from "$shared/browser-url";
import type { BrowserStore } from "./browser.svelte";

export const CHROME_WEB_STORE_URL = "https://chromewebstore.google.com";

export interface BrowserPaletteOptions {
  readonly store: BrowserStore;
  readonly isBrowserActive: () => boolean;
  readonly onOpenTab: (id: number) => void;
  readonly onNewTab: (url?: string) => void;
  readonly onReopenTab: () => void;
  readonly onOpenExtensions: () => void;
  readonly getDestinationLabel?: () => string | null;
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

function buildUrlQueryItems(opts: BrowserPaletteOptions, url: string, reason: string): SurfacePaletteItem[] {
  const destLabel = opts.getDestinationLabel?.();
  const subtitle = destLabel ? `in ${destLabel} (${reason})` : `Unassigned (${reason})`;
  const targetKey = normalizedUrlMatchKey(url);
  const existing = opts.store.snapshot.tabs.find((t) => normalizedUrlMatchKey(t.url) === targetKey);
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
      key: `browser:existing-url:${existing.id}`,
      title: `Switch to open tab: ${existing.title || existing.url}`,
      subtitle: existing.url,
      badge: "Open tab",
      icon: "globe",
      priority: "pin-top",
      run: () => opts.onOpenTab(existing.id),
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
        icon: "globe",
        isCurrent: opts.isBrowserActive() && opts.store.snapshot.activeTabId === tab.id,
        keywords: `browser tab web ${tab.title} ${tab.url}`,
        run: () => opts.onOpenTab(tab.id),
      })),
    getCommands: () => browserPaletteCommands(opts),
    getQueryItems: (query) => browserQueryItems(opts, query),
  };
}
