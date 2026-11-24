/// <reference types="vite/client" />
import type { SidebarApi } from "../../../preload/index";

declare global {
  interface Window {
    sidebar: SidebarApi;
  }
}

export {};
