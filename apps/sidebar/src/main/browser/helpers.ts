import {
  Menu,
  MenuItem,
  systemPreferences,
  type ContextMenuParams,
  type HandlerDetails,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from "electron";

export const DEFAULT_BROWSER_URL = "https://www.google.com";
const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const ALLOWED_PERMISSIONS = new Set([
  "clipboard-read",
  "clipboard-sanitized-write",
  "display-capture",
  "fullscreen",
  "media",
  "notifications",
  "window-management",
]);

export function normalizeBrowserUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_BROWSER_URL;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  if (trimmed.includes(".") && !trimmed.includes(" ")) return `https://${trimmed}`;
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
}

export function chromeUserAgent(): string {
  const chrome = process.versions.chrome || "156.0.0.0";
  return process.platform === "darwin"
    ? `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`
    : `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

export function nextZoom(current: number, delta: "in" | "out" | "reset"): number {
  if (delta === "reset") return 1;
  if (delta === "in") return ZOOM_STEPS.find((z) => z > current + 0.01) ?? 3;
  return [...ZOOM_STEPS].reverse().find((z) => z < current - 0.01) ?? 0.5;
}

export function isPopupWindow(details: HandlerDetails): boolean {
  return details.disposition === "new-window" || /\b(width|height)=/i.test(details.features);
}

export function buildContextMenu(
  wc: WebContents,
  params: ContextMenuParams,
  extItems: Electron.MenuItem[],
  openInNewTab: (url: string) => void,
): Menu {
  const menu = new Menu();
  const base: MenuItemConstructorOptions[] = [
    ...(params.linkURL ? [{ label: "Open Link in New Tab", click: () => openInNewTab(params.linkURL) }] : []),
    { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
    { label: "Forward", enabled: wc.navigationHistory.canGoForward(), click: () => wc.navigationHistory.goForward() },
    { label: "Reload", click: () => wc.reload() },
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { type: "separator" },
    { label: "Inspect Element", click: () => wc.inspectElement(params.x, params.y) },
  ];
  for (const item of Menu.buildFromTemplate(base).items) menu.append(item);
  if (extItems.length > 0) {
    menu.append(new MenuItem({ type: "separator" }));
    for (const item of extItems) menu.append(item);
  }
  return menu;
}

export function installBrowserPermissions(browserSession: Session): void {
  browserSession.setPermissionCheckHandler((_wc, permission) => ALLOWED_PERMISSIONS.has(permission));
  browserSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
    if (!ALLOWED_PERMISSIONS.has(permission)) {
      callback(false);
      return;
    }
    if (permission === "media" && process.platform === "darwin") {
      const types = "mediaTypes" in details && Array.isArray(details.mediaTypes) ? details.mediaTypes : ["video"];
      const asks: Promise<boolean>[] = [];
      if (types.includes("video")) asks.push(systemPreferences.askForMediaAccess("camera"));
      if (types.includes("audio")) asks.push(systemPreferences.askForMediaAccess("microphone"));
      void Promise.all(asks).then((results) => callback(results.every(Boolean)));
      return;
    }
    callback(true);
  });
}
