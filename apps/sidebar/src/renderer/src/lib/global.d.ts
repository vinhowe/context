/// <reference types="vite/client" />
import type { SidebarApi } from "../../../preload/index";
import type { ShellSurfaceItem } from "$shared/task-manager";

export interface ElectronBrowserActionEntry {
  readonly id: string;
  readonly title?: string;
  readonly text?: string;
  readonly color?: string;
  readonly iconModified?: string | number;
  readonly tabs?: Readonly<
    Record<
      number,
      {
        readonly title?: string;
        readonly text?: string;
        readonly color?: string;
        readonly iconModified?: string | number;
      }
    >
  >;
}

export interface ElectronBrowserActionState {
  readonly activeTabId?: number;
  readonly actions: readonly ElectronBrowserActionEntry[];
}

export interface ElectronBrowserActionBridge {
  addEventListener(name: "update", listener: (state: ElectronBrowserActionState) => void): void;
  removeEventListener(name: "update", listener: (state: ElectronBrowserActionState) => void): void;
  getState(partition: string): Promise<ElectronBrowserActionState>;
  activate(
    partition: string,
    details: {
      readonly eventType: "click" | "contextmenu";
      readonly extensionId: string;
      readonly tabId: number;
      readonly alignment: string;
      readonly anchorRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
    },
  ): Promise<void>;
  addObserver(partition: string): void;
  removeObserver(partition: string): void;
}

declare global {
  interface Window {
    sidebar: SidebarApi;
    __contextMemoryProbe?: () => ShellSurfaceItem[];
    __contextDebug?: { readonly snapshot: () => Record<string, unknown> };
    browserAction?: ElectronBrowserActionBridge;
  }

  namespace svelteHTML {
    interface IntrinsicElements {
      "browser-action-list": {
        class?: string;
        partition?: string;
        tab?: number | string | undefined;
        alignment?: string;
        "data-no-drag"?: boolean | string;
      };
    }
  }
}

export {};
