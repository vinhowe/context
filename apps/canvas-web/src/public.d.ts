import type { Component } from "svelte";
import type { CanvasHostConfig } from "./lib/host-config";

export interface CanvasAppProps {
  active?: boolean | undefined;
  hostConfig?: CanvasHostConfig | undefined;
}

declare const CanvasApp: Component<CanvasAppProps>;
export default CanvasApp;
