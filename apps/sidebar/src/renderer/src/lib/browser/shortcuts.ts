import type { BrowserHostCommand } from "$shared/browser-ipc";
import { matchBrowserShortcut, type BrowserInputAction } from "$shared/browser-shortcuts";
import type { BrowserStore } from "./browser.svelte";

export interface BrowserShortcutHandlers {
  readonly store: BrowserStore;
  readonly tabUid?: string | null | undefined;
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
  "toggle-pin-tab": (_a, h) => {
    const uid = h.tabUid ?? h.store.snapshot.activeTabUid;
    if (uid !== null) void h.store.api.togglePinTab(uid);
    return true;
  },
  "save-page": (_a, h) => (void h.store.runAction(h.store.api.savePage(), true), true),
  "copy-url": (_a, h) => (void h.store.api.copyUrl(), true),
  reload: (a, h) => (void h.store.api.nav(a.ignoreCache ? "reload-hard" : "reload"), true),
  nav: (a, h) => (void h.store.api.nav(a.action), true),
  "nav-if-not-editable": (a, h) => {
    if (isEditableHostFocus()) return false;
    void h.store.api.nav(a.action);
    return true;
  },
  "stop-load": (_a, h) => {
    if (!h.store.activeTab?.loading) return false;
    void h.store.api.nav("stop");
    return false;
  },
  "step-tab": (a, h) => (void h.store.api.stepTab(a.delta), true),
  "jump-tab": (a, h) => (void h.store.api.jumpTab(a.index), true),
  devtools: (_a, h) => (void h.store.api.devtools(), true),
  "view-source": (_a, h) => (void h.store.api.viewSource(), true),
  "open-history": (_a, h) => (void h.store.api.openHistory(), true),
  zoom: (a, h) => (void h.store.api.zoom(a.delta), true),
  print: (_a, h) => (void h.store.api.print(), true),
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
