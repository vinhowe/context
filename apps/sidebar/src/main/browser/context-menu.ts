// Native macOS/Electron context menus for browser pages, sidebar tabs, and Back/Forward history.
import {
  clipboard,
  Menu,
  MenuItem,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from "electron";

export interface PageContextActions {
  readonly openTab: (url: string, active: boolean) => void;
  readonly saveUrlAs: (url: string) => void;
  readonly savePage: () => void;
  readonly printPage: () => void;
  readonly inspectElement: (x: number, y: number) => void;
}

export interface TabContextTarget {
  readonly uid: string;
  readonly url: string;
  readonly unloaded: boolean;
  readonly muted: boolean;
  readonly pinned: boolean;
  readonly pinnedUrl?: string;
}

export interface TabContextActions {
  readonly reload: () => void;
  readonly duplicate: () => void;
  readonly togglePin: () => void;
  readonly resetPinnedUrl: () => void;
  readonly toggleMute: () => void;
  readonly discard: () => void;
  readonly close: () => void;
  readonly closeOthers: () => void;
}

function truncateLabel(text: string, max = 32): string {
  const clean = text.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function spellcheckItems(wc: WebContents, params: ContextMenuParams): MenuItemConstructorOptions[] {
  if (!params.isEditable || !params.misspelledWord) return [];
  const word = params.misspelledWord;
  const suggestions = params.dictionarySuggestions.slice(0, 5).map((s): MenuItemConstructorOptions => ({
    label: s,
    click: () => wc.replaceMisspelling(s),
  }));
  return [
    ...suggestions,
    {
      label: `Add "${truncateLabel(word, 24)}" to Dictionary`,
      click: () => wc.session.addWordToSpellCheckerDictionary(word),
    },
    { type: "separator" },
  ];
}

function linkItems(params: ContextMenuParams, actions: PageContextActions): MenuItemConstructorOptions[] {
  if (!params.linkURL) return [];
  const url = params.linkURL;
  return [
    { label: "Open Link in New Tab", click: () => actions.openTab(url, false) },
    { label: "Copy Link Address", click: () => void clipboard.writeText(url) },
    { label: "Save Link As…", click: () => actions.saveUrlAs(url) },
    { type: "separator" },
  ];
}

function mediaItems(
  wc: WebContents,
  params: ContextMenuParams,
  actions: PageContextActions,
): MenuItemConstructorOptions[] {
  const { mediaType, srcURL } = params;
  if (!srcURL) return [];
  if (mediaType === "image") {
    return [
      { label: "Open Image in New Tab", click: () => actions.openTab(srcURL, false) },
      { label: "Save Image As…", click: () => actions.saveUrlAs(srcURL) },
      { label: "Copy Image", click: () => wc.copyImageAt(params.x, params.y) },
      { label: "Copy Image Address", click: () => void clipboard.writeText(srcURL) },
      { type: "separator" },
    ];
  }
  if (mediaType === "video" || mediaType === "audio") {
    const noun = mediaType === "video" ? "Video" : "Audio";
    return [
      { label: `Open ${noun} in New Tab`, click: () => actions.openTab(srcURL, false) },
      { label: `Save ${noun} As…`, click: () => actions.saveUrlAs(srcURL) },
      { label: `Copy ${noun} Address`, click: () => void clipboard.writeText(srcURL) },
      { type: "separator" },
    ];
  }
  return [];
}

function selectionItems(
  wc: WebContents,
  params: ContextMenuParams,
  actions: PageContextActions,
): MenuItemConstructorOptions[] {
  const selected = params.selectionText.trim();
  if (!selected) return [];
  const label = truncateLabel(selected);
  const items: MenuItemConstructorOptions[] = [];
  if (!params.isEditable) items.push({ role: "copy" });
  if (process.platform === "darwin") {
    items.push({ label: `Look Up "${label}"`, click: () => wc.showDefinitionForSelection() });
  }
  items.push({
    label: `Search Google for "${label}"`,
    click: () => actions.openTab(`https://www.google.com/search?q=${encodeURIComponent(selected)}`, true),
  });
  items.push({ type: "separator" });
  return items;
}

function editItems(params: ContextMenuParams): MenuItemConstructorOptions[] {
  if (!params.isEditable) return [];
  return [
    { role: "undo" },
    { role: "redo" },
    { type: "separator" },
    { role: "cut" },
    { role: "copy" },
    { role: "paste" },
    { role: "pasteAndMatchStyle" },
    { role: "selectAll" },
    { type: "separator" },
  ];
}

function pageItems(
  wc: WebContents,
  params: ContextMenuParams,
  actions: PageContextActions,
): MenuItemConstructorOptions[] {
  const url = wc.getURL();
  const canViewSource = url.startsWith("http://") || url.startsWith("https://");
  const navAndSave: MenuItemConstructorOptions[] =
    params.isEditable || params.linkURL || params.srcURL
      ? []
      : [
          { label: "Back", enabled: wc.navigationHistory.canGoBack(), click: () => wc.navigationHistory.goBack() },
          {
            label: "Forward",
            enabled: wc.navigationHistory.canGoForward(),
            click: () => wc.navigationHistory.goForward(),
          },
          { label: "Reload", click: () => wc.reload() },
          { type: "separator" },
          { label: "Save Page As…", click: () => actions.savePage() },
          { label: "Print…", click: () => actions.printPage() },
          ...(canViewSource
            ? [{ label: "View Page Source", click: () => actions.openTab(`view-source:${url}`, true) }]
            : []),
          { type: "separator" },
        ];
  return [...navAndSave, { label: "Inspect Element", click: () => actions.inspectElement(params.x, params.y) }];
}

export function buildPageContextMenu(
  wc: WebContents,
  params: ContextMenuParams,
  extItems: Electron.MenuItem[],
  actions: PageContextActions,
): Menu {
  const template: MenuItemConstructorOptions[] = [
    ...spellcheckItems(wc, params),
    ...linkItems(params, actions),
    ...mediaItems(wc, params, actions),
    ...selectionItems(wc, params, actions),
    ...editItems(params),
    ...pageItems(wc, params, actions),
  ];
  const menu = Menu.buildFromTemplate(template);
  if (extItems.length > 0) {
    menu.append(new MenuItem({ type: "separator" }));
    for (const item of extItems) menu.append(item);
  }
  return menu;
}

export function buildTabContextMenu(tab: TabContextTarget, tabCount: number, actions: TabContextActions): Menu {
  const canResetPin = tab.pinned && Boolean(tab.pinnedUrl) && tab.url !== tab.pinnedUrl;
  return Menu.buildFromTemplate([
    { label: tab.pinned ? "Unpin Tab" : "Pin URL", enabled: Boolean(tab.url), click: actions.togglePin },
    ...(canResetPin ? [{ label: "Reset to Pinned URL", click: actions.resetPinnedUrl }] : []),
    { type: "separator" },
    { label: "Reload Tab", enabled: !tab.unloaded, click: actions.reload },
    { label: "Duplicate Tab", click: actions.duplicate },
    { label: tab.muted ? "Unmute Tab" : "Mute Tab", enabled: !tab.unloaded, click: actions.toggleMute },
    { label: "Copy URL", enabled: Boolean(tab.url), click: () => void clipboard.writeText(tab.url) },
    { type: "separator" },
    { label: "Sleep Tab", enabled: !tab.unloaded, click: actions.discard },
    { type: "separator" },
    { label: tab.pinned ? "Sleep & Reset Pinned Tab" : "Close Tab", click: actions.close },
    { label: "Close Other Unpinned Tabs", enabled: tabCount > 1, click: actions.closeOthers },
  ]);
}

export function buildHistoryContextMenu(wc: WebContents, direction: "back" | "forward"): Menu | null {
  const entries = wc.navigationHistory.getAllEntries();
  const active = wc.navigationHistory.getActiveIndex();
  const indices: number[] = [];
  if (direction === "back") {
    for (let i = active - 1; i >= Math.max(0, active - 15); i--) indices.push(i);
  } else {
    for (let i = active + 1; i < Math.min(entries.length, active + 16); i++) indices.push(i);
  }
  if (indices.length === 0) return null;
  const items: MenuItemConstructorOptions[] = indices.map((idx) => {
    const entry = entries[idx];
    const raw = entry && entry.title.trim().length > 0 ? entry.title : (entry?.url ?? "Page");
    return { label: truncateLabel(raw, 48), click: () => wc.navigationHistory.goToIndex(idx) };
  });
  return Menu.buildFromTemplate(items);
}
