import type { CanvasViewportInspection } from "./generated-inspect-dtos.ts";

export type { CanvasViewportInspection };

declare global {
  interface Window {
    __canvasInspect?: (() => CanvasViewportInspection) | undefined;
  }
}
