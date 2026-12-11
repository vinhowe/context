import type { BrowserHostCommand } from "$shared/browser-ipc";
import { matchBrowserShortcut, type BrowserInputAction } from "$shared/browser-shortcuts";
import type { BrowserStore } from "./browser.svelte";

export interface BrowserShortcutHandlers {
  readonly store: BrowserStore;
  readonly onReopenTab: () => void;
  readonly onCloseActiveTab: () => void;
}

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);

const HOST_HANDLERS: Partial<Record<BrowserHostCommand, (s: BrowserStore) => void>> = {
  "focus-address": (s) => s.focusAddress(),
  "toggle-find": (s) => s.toggleFind(true),
  "find-next": (s) => s.findStep(true),
  "find-prev": (s) => s.findStep(false),
  "find-use-selection": (s) => void s.useSelectionForFind(),
  "open-downloads": (s) => s.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 }),
};

function isEditableHostFocus(): boolean {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA";
}

const ACTION_HANDLERS: {
  [K in BrowserInputAction["kind"]]: (
    a: Extract<BrowserInputAction, { kind: K }>,
    h: BrowserShortcutHandlers,
  ) => boolean;
} = {
  "close-tab": (_a, h) => (h.onCloseActiveTab(), true),
  "toggle-pin-tab": (_a, h) => {
    const uid = h.store.snapshot.activeTabUid;
    if (uid !== null) h.store.togglePinTab(uid);
    return true;
  },
  "reopen-tab": (_a, h) => (h.onReopenTab(), true),
  "save-page": (_a, h) => (void h.store.savePage(), true),
  "copy-url": (_a, h) => (h.store.copyUrl(), true),
  reload: (a, h) => (h.store.nav(a.ignoreCache ? "reload-hard" : "reload"), true),
  nav: (a, h) => (h.store.nav(a.action), true),
  "nav-if-not-editable": (a, h) => {
    if (isEditableHostFocus()) return false;
    h.store.nav(a.action);
    return true;
  },
  "stop-load": (_a, h) => {
    if (!h.store.activeTab?.loading) return false;
    h.store.nav("stop");
    return false;
  },
  "step-tab": (a, h) => (h.store.stepTab(a.delta), true),
  "jump-tab": (a, h) => (h.store.jumpTab(a.index), true),
  devtools: (_a, h) => (h.store.devtools(), true),
  "view-source": (_a, h) => (h.store.viewSource(), true),
  "open-history": (_a, h) => (h.store.openHistory(), true),
  zoom: (a, h) => (h.store.zoom(a.delta), true),
  print: (_a, h) => (h.store.print(), true),
  host: (a, h) => {
    const fn = HOST_HANDLERS[a.command];
    if (!fn) return false;
    fn(h.store);
    return true;
  },
};

function runAction<K extends BrowserInputAction["kind"]>(
  a: Extract<BrowserInputAction, { kind: K }>,
  h: BrowserShortcutHandlers,
): boolean {
  return ACTION_HANDLERS[a.kind](a, h);
}

/** Handle Arc-style browser shortcuts when host renderer DOM has focus on the Browser surface. */
export function handleBrowserShortcut(e: KeyboardEvent, h: BrowserShortcutHandlers): boolean {
  const { key, code, metaKey: meta, ctrlKey: control, altKey: alt, shiftKey: shift } = e;
  const action = matchBrowserShortcut({ key, code, meta, control, alt, shift, repeat: false }, isMac());
  if (!action || !runAction(action, h)) return false;
  e.preventDefault();
  return true;
}
