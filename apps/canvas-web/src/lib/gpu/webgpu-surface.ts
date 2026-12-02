import type { RendererDiagnostics } from "./types.ts";
import { isLinearSurfaceFormat } from "./webgpu-helpers.ts";
import type { GpuCanvasContextLike, GpuDeviceLike, GpuRuntime } from "./webgpu-types.ts";

export interface SurfaceColorConfig {
  format: string;
  isLinear: boolean;
  colorSpace: "srgb";
  toneMappingMode: "extended" | "standard";
  supportsToneMapping: boolean;
}

export interface MediaQueryListLike {
  readonly matches: boolean;
  addEventListener?: (type: "change", listener: () => void) => void;
  removeEventListener?: (type: "change", listener: () => void) => void;
}

export type MatchMediaFn = (query: string) => MediaQueryListLike;

const HDR_MEDIA_QUERY = "(dynamic-range: high)";
const DEFAULT_DESKTOP_HDR_HEADROOM = 3.5;
const MAX_DESKTOP_HDR_HEADROOM = 8.0;

/**
 * Resolve target linear HDR headroom for desktop WebGPU rendering (`1.0` on SDR displays,
 * `window.screen.highDynamicRangeHeadroom` when exposed, or a balanced 3.5× EDR headroom on HDR displays).
 */
export function resolveDisplayHdrHeadroom(
  hdrActive: boolean,
  screenOverride?: { highDynamicRangeHeadroom?: number },
): number {
  if (!hdrActive) return 1.0;
  const scr = screenOverride ?? (globalThis.screen as { highDynamicRangeHeadroom?: number } | undefined);
  const reported = scr?.highDynamicRangeHeadroom;
  if (typeof reported === "number" && Number.isFinite(reported) && reported > 1.0) {
    return Math.min(MAX_DESKTOP_HDR_HEADROOM, reported);
  }
  return DEFAULT_DESKTOP_HDR_HEADROOM;
}

function defaultMatchMedia(): MatchMediaFn | null {
  if (typeof globalThis.matchMedia !== "function") return null;
  return (q: string) => globalThis.matchMedia(q);
}

/** Detect whether the current display supports HDR (`dynamic-range: high`). */
export function isHdrDisplayActive(matchMediaImpl?: MatchMediaFn | null): boolean {
  const mm = matchMediaImpl === undefined ? defaultMatchMedia() : matchMediaImpl;
  if (!mm) return false;
  try {
    return mm(HDR_MEDIA_QUERY).matches;
  } catch {
    return false;
  }
}

/**
 * Negotiate the highest-fidelity WebGPU canvas swapchain configuration:
 * 1. `rgba16float` + `colorSpace: "srgb"` (scRGB extended linear sRGB) with explicit `toneMapping.mode`
 *    (`"extended"` on HDR displays for EDR headroom > 1.0, `"standard"` on SDR/P3 displays).
 * 2. `rgba16float` + `colorSpace: "srgb"` without `toneMapping` for older WebGPU runtimes.
 * 3. Fallback to `preferredFormat` (`bgra8unorm` / `rgba8unorm`) 8-bit SDR swapchain.
 */
export function configureWebGpuSurface(
  ctx: GpuCanvasContextLike,
  device: GpuDeviceLike,
  preferredFormat: string,
  opts?: { matchMediaImpl?: MatchMediaFn | null | undefined },
): SurfaceColorConfig {
  const hdrActive = isHdrDisplayActive(opts?.matchMediaImpl);
  const desiredToneMapping: "extended" | "standard" = hdrActive ? "extended" : "standard";

  try {
    ctx.configure({
      device,
      format: "rgba16float",
      colorSpace: "srgb",
      toneMapping: { mode: desiredToneMapping },
      alphaMode: "opaque",
    });
    return {
      format: "rgba16float",
      isLinear: true,
      colorSpace: "srgb",
      toneMappingMode: desiredToneMapping,
      supportsToneMapping: true,
    };
  } catch {
    // Fall through to legacy float configure or 8-bit SDR surface.
  }

  try {
    ctx.configure({
      device,
      format: "rgba16float",
      colorSpace: "srgb",
      alphaMode: "opaque",
    });
    return {
      format: "rgba16float",
      isLinear: true,
      colorSpace: "srgb",
      toneMappingMode: "standard",
      supportsToneMapping: false,
    };
  } catch {
    // Fall through to preferred 8-bit SDR swapchain.
  }

  ctx.configure({ device, format: preferredFormat, alphaMode: "opaque" });
  return {
    format: preferredFormat,
    isLinear: isLinearSurfaceFormat(preferredFormat),
    colorSpace: "srgb",
    toneMappingMode: "standard",
    supportsToneMapping: false,
  };
}

export interface GpuErrorTracker {
  gpuErrorCount: number;
  lastGpuError: string | null;
  deviceLostReason: string | null;
}

/** Resize a WebGPU canvas backing store only when its physical pixel dimensions actually change. */
export function syncCanvasPixelSize(canvas: HTMLCanvasElement, pixelW: number, pixelH: number): void {
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
}

/** Build a zero-overhead on-demand diagnostics snapshot for `window.__canvasGpu()`. */
export function buildRendererDiagnostics(
  surface: SurfaceColorConfig,
  errors: GpuErrorTracker,
  state: {
    supportsHtmlInCanvas: boolean;
    overlayConfigured: boolean;
    overlayActive: boolean;
    lastOverlaySplit: number;
    lastDrawOpCount: number;
    liveFrames: RendererDiagnostics["liveFrames"];
  },
): RendererDiagnostics {
  return {
    backend: "webgpu",
    surfaceFormat: surface.format,
    isLinear: surface.isLinear,
    toneMappingMode: surface.toneMappingMode,
    ...state,
    ...errors,
  };
}

/** Attach minimal, zero-overhead `uncapturederror` + `device.lost` telemetry to a `GPUDevice`. */
export function attachGpuErrorTelemetry(device: GpuDeviceLike): GpuErrorTracker {
  const tracker: GpuErrorTracker = { gpuErrorCount: 0, lastGpuError: null, deviceLostReason: null };
  device.addEventListener?.("uncapturederror", (ev) => {
    const msg = ev.error?.message ?? "Unknown WebGPU error";
    tracker.gpuErrorCount += 1;
    tracker.lastGpuError = msg;
    if (tracker.gpuErrorCount <= 10) console.error("[canvas-web] WebGPU uncapturederror:", msg);
  });
  void device.lost?.then((info) => {
    if (info.reason === "destroyed") return;
    const reason = (info.message?.length ? info.message : info.reason) ?? "lost";
    tracker.deviceLostReason = reason;
    console.error("[canvas-web] WebGPU device lost:", reason);
  });
  return tracker;
}

/** Request a WebGPU adapter, device, canvas context, and negotiated surface config. */
export async function requestWebGpuSurface(
  canvas: HTMLCanvasElement,
): Promise<{ ctx: GpuCanvasContextLike; device: GpuDeviceLike; surface: SurfaceColorConfig } | null> {
  const gpu = (navigator as unknown as { gpu?: GpuRuntime }).gpu;
  if (!gpu) return null;
  try {
    const adapter = await gpu.requestAdapter();
    if (!adapter) return null;
    const hasTimestamps = Boolean(adapter.features?.has?.("timestamp-query"));
    const device = hasTimestamps
      ? await adapter.requestDevice({ requiredFeatures: ["timestamp-query"] }).catch(() => adapter.requestDevice())
      : await adapter.requestDevice();
    const ctx = canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
    if (!ctx) return null;
    const surface = configureWebGpuSurface(ctx, device, gpu.getPreferredCanvasFormat());
    return { ctx, device, surface };
  } catch (err: unknown) {
    console.warn("[canvas-web] WebGPU init failed:", err);
    return null;
  }
}

/** Configure a transparent foreground overlay WebGPU canvas matching the main swapchain's color space & format. */
export function configureOverlaySurface(
  ctx: GpuCanvasContextLike,
  device: GpuDeviceLike,
  cfg: SurfaceColorConfig,
): boolean {
  try {
    ctx.configure({
      device,
      format: cfg.format,
      alphaMode: "premultiplied",
      ...(cfg.isLinear ? { colorSpace: cfg.colorSpace } : {}),
      ...(cfg.supportsToneMapping ? { toneMapping: { mode: cfg.toneMappingMode } } : {}),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reconfigure an active `rgba16float` surface's `toneMapping.mode` when the display switches
 * between HDR and SDR (e.g. dragging an Electron/browser window across monitors) without rebuilding pipelines.
 */
export function reconfigureSurfaceToneMapping(
  ctx: GpuCanvasContextLike,
  device: GpuDeviceLike,
  current: SurfaceColorConfig,
  hdrActive: boolean,
): SurfaceColorConfig {
  if (!current.isLinear || !current.supportsToneMapping) return current;
  const nextMode: "extended" | "standard" = hdrActive ? "extended" : "standard";
  if (nextMode === current.toneMappingMode) return current;
  try {
    ctx.configure({
      device,
      format: current.format,
      colorSpace: current.colorSpace,
      toneMapping: { mode: nextMode },
      alphaMode: "opaque",
    });
    return { ...current, toneMappingMode: nextMode };
  } catch {
    return current;
  }
}

/** Subscribe to `(dynamic-range: high)` display changes; returns cleanup callback. */
export function watchDisplayDynamicRange(
  onChange: (hdrActive: boolean) => void,
  matchMediaImpl?: MatchMediaFn | null,
): () => void {
  const mm = matchMediaImpl === undefined ? defaultMatchMedia() : matchMediaImpl;
  if (!mm) return () => undefined;
  let mql: MediaQueryListLike;
  try {
    mql = mm(HDR_MEDIA_QUERY);
  } catch {
    return () => undefined;
  }
  if (typeof mql.addEventListener !== "function") return () => undefined;
  const handler = () => onChange(mql.matches);
  mql.addEventListener("change", handler);
  return () => mql.removeEventListener?.("change", handler);
}
