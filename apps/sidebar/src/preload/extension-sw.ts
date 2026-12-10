// Preload shim for chrome-extension:// service workers and frames: polyfills missing Electron
// chrome.* APIs (notably chrome.commands) before electron-chrome-extensions freezes globalThis.chrome.
import { contextBridge } from "electron";

interface ChromeLikeEvent {
  addListener: (fn: (...args: unknown[]) => void) => void;
  removeListener: (fn: (...args: unknown[]) => void) => void;
  hasListener: (fn: (...args: unknown[]) => void) => boolean;
  hasListeners: () => boolean;
}

function installExtensionApiShims(): void {
  const g = globalThis as unknown as { chrome?: Record<string, unknown> };
  const chromeObj = g.chrome;
  if (!chromeObj || typeof chromeObj !== "object" || Object.isFrozen(chromeObj)) return;

  const makeEvent = (): ChromeLikeEvent => {
    const listeners = new Set<(...args: unknown[]) => void>();
    return {
      addListener: (fn) => {
        if (typeof fn === "function") listeners.add(fn);
      },
      removeListener: (fn) => {
        listeners.delete(fn);
      },
      hasListener: (fn) => listeners.has(fn),
      hasListeners: () => listeners.size > 0,
    };
  };

  if (!("commands" in chromeObj) || !chromeObj.commands) {
    Object.defineProperty(chromeObj, "commands", {
      value: {
        onCommand: makeEvent(),
        getAll: (cb?: (commands: readonly unknown[]) => void) => {
          const empty: readonly unknown[] = [];
          if (typeof cb === "function") {
            cb(empty);
            return;
          }
          return Promise.resolve(empty);
        },
      },
      enumerable: true,
      configurable: true,
    });
  }
}

const isExtContext =
  process.type === "service-worker" ||
  (typeof location !== "undefined" &&
    typeof location.href === "string" &&
    location.href.startsWith("chrome-extension://"));

if (isExtContext) {
  if (!process.contextIsolated) {
    installExtensionApiShims();
  } else {
    try {
      contextBridge.executeInMainWorld({ func: installExtensionApiShims });
    } catch {
      // Ignore if contextBridge cannot execute in this worker/frame context.
    }
  }
}
