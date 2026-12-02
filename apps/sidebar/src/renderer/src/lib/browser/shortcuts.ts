import type { BrowserStore } from "./browser.svelte";

export interface BrowserShortcutHandlers {
  readonly store: BrowserStore;
  readonly onReopenTab: () => void;
  readonly onCloseActiveTab: () => void;
}

type ActionFn = (h: BrowserShortcutHandlers) => void;

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);

function openDownloadsOverlay(store: BrowserStore): void {
  store.openOverlay("downloads", { x: window.innerWidth - 120, y: 12, width: 28, height: 28 });
}

const ALT_MAP: Readonly<Record<string, ActionFn>> = {
  ArrowUp: (h) => h.store.stepTab(-1),
  ArrowDown: (h) => h.store.stepTab(1),
  KeyI: (h) => h.store.devtools(),
  i: (h) => h.store.devtools(),
  KeyL: (h) => openDownloadsOverlay(h.store),
  l: (h) => openDownloadsOverlay(h.store),
};

const SHIFT_MAP: Readonly<Record<string, ActionFn>> = {
  KeyT: (h) => h.onReopenTab(),
  t: (h) => h.onReopenTab(),
  KeyS: (h) => void h.store.savePage(),
  s: (h) => void h.store.savePage(),
  KeyC: (h) => h.store.copyUrl(),
  c: (h) => h.store.copyUrl(),
  KeyR: (h) => h.store.nav("reload-hard"),
  r: (h) => h.store.nav("reload-hard"),
  KeyG: (h) => h.store.findStep(false),
  g: (h) => h.store.findStep(false),
  Equal: (h) => h.store.zoom("in"),
  "+": (h) => h.store.zoom("in"),
};

const PLAIN_MAP: Readonly<Record<string, ActionFn>> = {
  l: (h) => h.store.focusAddress(),
  f: (h) => h.store.toggleFind(true),
  g: (h) => h.store.findStep(true),
  e: (h) => void h.store.useSelectionForFind(),
  j: (h) => openDownloadsOverlay(h.store),
  r: (h) => h.store.nav("reload"),
  w: (h) => h.onCloseActiveTab(),
  "[": (h) => h.store.nav("back"),
  "]": (h) => h.store.nav("forward"),
  p: (h) => h.store.print(),
  "=": (h) => h.store.zoom("in"),
  "+": (h) => h.store.zoom("in"),
  "-": (h) => h.store.zoom("out"),
  "0": (h) => h.store.zoom("reset"),
};

function matchPlainShortcut(key: string): ActionFn | null {
  if (key >= "1" && key <= "9") {
    const idx = Number(key) - 1;
    return (h) => h.store.jumpTab(idx);
  }
  return PLAIN_MAP[key] ?? null;
}

function resolveShortcutAction(event: KeyboardEvent): ActionFn | null {
  const key = event.key.toLowerCase();
  if (event.altKey) return event.shiftKey ? null : (ALT_MAP[event.code] ?? ALT_MAP[event.key] ?? ALT_MAP[key] ?? null);
  if (event.shiftKey) return SHIFT_MAP[event.code] ?? SHIFT_MAP[key] ?? null;
  return matchPlainShortcut(key);
}

/** Handle Arc-style browser shortcuts when host renderer DOM has focus on the Browser surface. */
export function handleBrowserShortcut(event: KeyboardEvent, h: BrowserShortcutHandlers): boolean {
  const primary = isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary) return false;
  const run = resolveShortcutAction(event);
  if (!run) return false;
  event.preventDefault();
  run(h);
  return true;
}
