/// <reference types="vite/client" />
import type { SidebarApi } from "../../../preload/index";

declare global {
  interface Window {
    sidebar: SidebarApi;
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
