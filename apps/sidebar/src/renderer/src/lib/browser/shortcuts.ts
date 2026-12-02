import type { BrowserStore } from "./browser.svelte";

export interface BrowserShortcutHandlers {
  readonly store: BrowserStore;
  readonly onNewTab: () => void;
  readonly onReopenTab: () => void;
  readonly onCloseActiveTab: () => void;
}

/** Handle standard Cmd/Ctrl browser shortcuts while the embedded browser surface is active. */
export function handleBrowserShortcut(event: KeyboardEvent, h: BrowserShortcutHandlers): boolean {
  if (!(event.metaKey || event.ctrlKey)) return false;
  const key = event.key.toLowerCase();
  if (event.altKey) {
    if (key === "i" && !event.shiftKey) {
      event.preventDefault();
      h.store.devtools();
      return true;
    }
    return false;
  }
  if (event.shiftKey) {
    if (key === "p") {
      event.preventDefault();
      void h.store.savePdf();
      return true;
    }
    if (key === "t") {
      event.preventDefault();
      h.onReopenTab();
      return true;
    }
    return false;
  }
  const plain: Readonly<Record<string, () => void>> = {
    l: () => h.store.focusAddress(),
    f: () => h.store.toggleFind(true),
    j: () => h.store.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 }),
    r: () => h.store.nav("reload"),
    t: () => h.onNewTab(),
    w: () => h.onCloseActiveTab(),
    p: () => h.store.print(),
    "=": () => h.store.zoom("in"),
    "+": () => h.store.zoom("in"),
    "-": () => h.store.zoom("out"),
    "0": () => h.store.zoom("reset"),
  };
  const fn = plain[key];
  if (!fn) return false;
  event.preventDefault();
  fn();
  return true;
}
