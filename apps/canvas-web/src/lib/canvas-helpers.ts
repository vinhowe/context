import { oklchToLinearRgba } from "#lib/color";
import type { HoverReticle } from "#lib/gpu/types";
import type { ToolMode } from "#lib/input";
import { type CanvasBridge, DEFAULT_TOOL_PREFS, type ToolPrefsSnapshot } from "#lib/wasm/bridge";

interface ReticleContext {
  bridge: CanvasBridge | null;
  hoverPos: { x: number; y: number } | null;
  toolMode: ToolMode;
  toolPrefs: ToolPrefsSnapshot;
  hidden: boolean;
}

/** Compute the active hover reticle geometry & linear color from current tool state. */
export function computeHoverReticle(ctx: ReticleContext): HoverReticle | null {
  if (ctx.hidden || !ctx.hoverPos || !ctx.bridge || ctx.toolMode === "select") return null;
  const col = ctx.toolPrefs.color_presets[ctx.toolPrefs.active_color_index] ?? DEFAULT_TOOL_PREFS.color_presets[0];
  const lin = col ? oklchToLinearRgba(col) : { r: 0.25, g: 0.45, b: 0.95, a: 1 };
  const isPen = ctx.toolMode === "ink";
  const radius = isPen
    ? Math.max(ctx.bridge.canvas.activePenWidth() * 0.45 * ctx.bridge.canvas.cameraZoom(), 2)
    : Math.max(ctx.bridge.canvas.activeEraserRadius(), 4);
  return { x: ctx.hoverPos.x, y: ctx.hoverPos.y, radius, kind: isPen ? "pen" : "eraser", ...lin };
}

/** Trigger a browser download of the Flight Recorder JSON trace. */
export function downloadFlightTrace(bridge: CanvasBridge | null): void {
  if (!bridge) return;
  const json = bridge.canvas.exportFlightTraceJson();
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `flight-trace-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
