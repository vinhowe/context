// Reactive browser extension toolbar store subscribed to `window.browserAction` updates.
import { BROWSER_PARTITION, type BrowserExtensionInfo } from "$shared/browser-ipc";
import type { OverlayRect } from "$shared/browser-overlay";
import type { ElectronBrowserActionEntry, ElectronBrowserActionState } from "../global";
import {
  parseExtensionToolbarPrefs,
  reorderPinnedExtension,
  resolveExtensionToolbarItems,
  stepPinnedExtension,
  togglePinnedExtension,
  type ExtensionToolbarPrefs,
  type ResolvedExtensionAction,
} from "./extension-toolbar-model";

export type { ResolvedExtensionAction };

const STORAGE_KEY = "context-browser-extension-toolbar:v1";

function loadPrefs(): ExtensionToolbarPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseExtensionToolbarPrefs(JSON.parse(raw) as unknown) : { initialized: false, pinnedIds: [] };
  } catch {
    return { initialized: false, pinnedIds: [] };
  }
}

function savePrefs(prefs: ExtensionToolbarPrefs): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

class ExtensionToolbarStore {
  prefs = $state<ExtensionToolbarPrefs>(loadPrefs());
  actions = $state<readonly ElectronBrowserActionEntry[]>([]);
  activeTabId = $state<number>(-1);
  private refCount = 0;
  private bridgeSubscribed = false;
  private boundStorage: ((event: StorageEvent) => void) | null = null;

  /** Reference-counted subscription to `window.browserAction` updates for `BROWSER_PARTITION`. */
  retain(): () => void {
    this.refCount += 1;
    if (this.refCount === 1) this.startObserving();
    return () => {
      this.refCount = Math.max(0, this.refCount - 1);
      if (this.refCount === 0) this.stopObserving();
    };
  }

  private readonly handleBridgeUpdate = (state: ElectronBrowserActionState): void => {
    if (this.refCount <= 0) return;
    this.actions = Array.isArray(state.actions) ? state.actions : [];
    if (typeof state.activeTabId === "number") this.activeTabId = state.activeTabId;
  };

  private startObserving(): void {
    const bridge = typeof window !== "undefined" ? window.browserAction : undefined;
    if (!bridge) return;
    // Register the `contextBridge` listener once for the renderer lifetime: Electron wraps callbacks
    // in a fresh proxy per call, so `removeEventListener` across `contextBridge` is a no-op.
    if (!this.bridgeSubscribed) {
      this.bridgeSubscribed = true;
      bridge.addEventListener("update", this.handleBridgeUpdate);
    }
    bridge.addObserver(BROWSER_PARTITION);
    void bridge
      .getState(BROWSER_PARTITION)
      .then(this.handleBridgeUpdate)
      .catch(() => undefined);
    if (typeof window !== "undefined") {
      const onStorage = (event: StorageEvent): void => {
        if (event.key === STORAGE_KEY) this.prefs = loadPrefs();
      };
      this.boundStorage = onStorage;
      window.addEventListener("storage", onStorage);
    }
  }

  private stopObserving(): void {
    const bridge = typeof window !== "undefined" ? window.browserAction : undefined;
    if (bridge) {
      bridge.removeObserver(BROWSER_PARTITION);
    }
    if (typeof window !== "undefined" && this.boundStorage) {
      window.removeEventListener("storage", this.boundStorage);
    }
    this.boundStorage = null;
  }

  private commit(next: ExtensionToolbarPrefs): void {
    this.prefs = next;
    savePrefs(next);
  }

  resolve(
    extensions: readonly BrowserExtensionInfo[],
    tabId: number | null,
  ): {
    readonly pinned: readonly ResolvedExtensionAction[];
    readonly unpinned: readonly ResolvedExtensionAction[];
    readonly allIds: readonly string[];
  } {
    const effectiveTabId = tabId !== null && tabId > 0 ? tabId : this.activeTabId;
    return resolveExtensionToolbarItems({
      prefs: this.prefs,
      actions: this.actions,
      extensions,
      tabId: effectiveTabId,
      partition: BROWSER_PARTITION,
    });
  }

  togglePin(id: string, availableIds: readonly string[]): void {
    this.commit(togglePinnedExtension(this.prefs, id, availableIds));
  }

  stepPinned(id: string, delta: -1 | 1, availableIds: readonly string[]): void {
    this.commit(stepPinnedExtension(this.prefs, id, delta, availableIds));
  }

  reorderPinned(dragId: string, targetId: string, position: "before" | "after", availableIds: readonly string[]): void {
    this.commit(reorderPinnedExtension(this.prefs, dragId, targetId, position, availableIds));
  }

  activate(
    extensionId: string,
    tabId: number | null,
    anchorRect: OverlayRect,
    eventType: "click" | "contextmenu" = "click",
  ): void {
    const bridge = typeof window !== "undefined" ? window.browserAction : undefined;
    if (!bridge) return;
    const effectiveTabId = tabId !== null && tabId > 0 ? tabId : this.activeTabId;
    void bridge
      .activate(BROWSER_PARTITION, {
        eventType,
        extensionId,
        tabId: effectiveTabId,
        // In electron-chrome-extensions, "bottom left" right-aligns the popup to the anchor button
        // so it extends leftward into the Context window instead of rightward under the pinned sidebar.
        alignment: "bottom left",
        anchorRect: {
          x: anchorRect.x,
          y: anchorRect.y,
          width: anchorRect.width,
          height: anchorRect.height,
        },
      })
      .catch(() => undefined);
  }
}

export const extensionToolbar = new ExtensionToolbarStore();
