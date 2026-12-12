/// <reference types="vite/client" />
import type { SidebarApi } from "../../../preload/index";
import type { ShellSurfaceItem } from "$shared/task-manager";

declare global {
  interface Window {
    sidebar: SidebarApi;
    __contextMemoryProbe?: () => ShellSurfaceItem[];
    __contextDebug?: { readonly snapshot: () => Record<string, unknown> };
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
