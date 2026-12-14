import type { Component } from "svelte";
import type { CanvasHostConfig } from "./lib/host-config";

export interface CanvasAppProps {
  /** Whether this canvas owns keyboard shortcuts, paste, and focus-scoped chrome (default: true). */
  active?: boolean | undefined;
  /** Whether this canvas is visible on screen and should render frames and flush wheel/pointer pan (default: true). */
  visible?: boolean | undefined;
  hostConfig?: CanvasHostConfig | undefined;
}

declare const CanvasApp: Component<CanvasAppProps>;
export default CanvasApp;
