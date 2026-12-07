import type { RendererDiagnostics } from "./types.ts";
import { isLinearSurfaceFormat } from "./webgpu-helpers.ts";
import { computeCanvasBackingSize, syncCanvasPixelSize } from "./webgpu-pipelines.ts";
import type { GpuCanvasContextLike, GpuDeviceLike, GpuRuntime } from "./webgpu-types.ts";

export { computeCanvasBackingSize, syncCanvasPixelSize };

type SurfaceColorMode = 0 | 1 | 2; // 0 = srgb 8-bit, 1 = extended-srgb rgba16float, 2 = display-p3 8-bit

export interface SurfaceColorConfig {
  format: string;
  preferredFormat: string;
  isLinear: boolean;
  surfaceMode: SurfaceColorMode;
  colorSpace: "srgb" | "display-p3";
  toneMappingMode: "extended" | "standard";
  supportsToneMapping: boolean;
  hdrCapable: boolean;
  hdrDisplayActive: boolean;
}

interface MediaQueryListLike {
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
function isHdrDisplayActive(matchMediaImpl?: MatchMediaFn | null): boolean {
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
  const base = { preferredFormat, hdrDisplayActive: hdrActive };

  try {
    ctx.configure({
      device,
      format: "rgba16float",
      colorSpace: "srgb",
      toneMapping: { mode: desiredToneMapping },
      alphaMode: "opaque",
    });
    return {
      ...base,
      format: "rgba16float",
      isLinear: true,
      surfaceMode: 1,
      colorSpace: "srgb",
      toneMappingMode: desiredToneMapping,
      supportsToneMapping: true,
      hdrCapable: true,
    };
  } catch {
    // Fall through to legacy float configure or 8-bit SDR surface.
  }

  try {
    ctx.configure({ device, format: "rgba16float", colorSpace: "srgb", alphaMode: "opaque" });
    return {
      ...base,
      format: "rgba16float",
      isLinear: true,
      surfaceMode: 1,
      colorSpace: "srgb",
      toneMappingMode: "standard",
      supportsToneMapping: false,
      hdrCapable: true,
    };
  } catch {
    // Fall through to preferred 8-bit SDR swapchain.
  }

  ctx.configure({ device, format: preferredFormat, alphaMode: "opaque" });
  const isLin = isLinearSurfaceFormat(preferredFormat);
  return {
    ...base,
    format: preferredFormat,
    isLinear: isLin,
    surfaceMode: isLin ? 1 : 0,
    colorSpace: "srgb",
    toneMappingMode: "standard",
    supportsToneMapping: false,
    hdrCapable: isLin,
  };
}

/**
 * Configure the default fast 8-bit wide-gamut (`display-p3`) WebGPU swapchain, keeping
 * `hdrCapable: true` so `switchSurfaceHdrMode` can promote `main` to `rgba16float` on demand
 * whenever HDR media enters the viewport on an HDR display.
 */
export function configureDefaultWebGpuSurface(
  ctx: GpuCanvasContextLike,
  device: GpuDeviceLike,
  preferredFormat: string,
  opts?: { matchMediaImpl?: MatchMediaFn | null | undefined },
): SurfaceColorConfig {
  const hdrActive = isHdrDisplayActive(opts?.matchMediaImpl);
  const base = { preferredFormat, hdrDisplayActive: hdrActive, toneMappingMode: "standard" as const };
  try {
    ctx.configure({ device, format: preferredFormat, colorSpace: "display-p3", alphaMode: "opaque" });
    return {
      ...base,
      format: preferredFormat,
      isLinear: false,
      surfaceMode: 2,
      colorSpace: "display-p3",
      supportsToneMapping: false,
      hdrCapable: true,
    };
  } catch {
    // Fall through to 8-bit sRGB surface when display-p3 is unsupported.
  }
  ctx.configure({ device, format: preferredFormat, alphaMode: "opaque" });
  return {
    ...base,
    format: preferredFormat,
    isLinear: false,
    surfaceMode: 0,
    colorSpace: "srgb",
    supportsToneMapping: false,
    hdrCapable: true,
  };
}

/** Promote `main` to `rgba16float` (`extended`) when HDR media is visible, or demote back to fast 8-bit P3. */
export function switchSurfaceHdrMode(
  ctx: GpuCanvasContextLike,
  device: GpuDeviceLike,
  current: SurfaceColorConfig,
  wantHdr: boolean,
): SurfaceColorConfig {
  if (wantHdr === current.isLinear) return current;
  if (wantHdr) {
    if (!current.hdrCapable || !current.hdrDisplayActive) return current;
    const promoted = configureWebGpuSurface(ctx, device, current.preferredFormat, {
      matchMediaImpl: () => ({ matches: current.hdrDisplayActive }),
    });
    return promoted.isLinear ? promoted : { ...current, hdrCapable: false };
  }
  return configureDefaultWebGpuSurface(ctx, device, current.preferredFormat, {
    matchMediaImpl: () => ({ matches: current.hdrDisplayActive }),
  });
}

export interface HdrTransitionPlan {
  readonly action: "none" | "defer_tiled" | "switch";
  readonly wantHdr: boolean;
  readonly lastHdrVisibleAtMs: number;
  readonly clearPendingPromote: boolean;
}

function shouldKeepLinearHdr(args: {
  isLinear: boolean;
  hasAnyHdrTiles: boolean;
  hasTiledQuads: boolean;
  elapsedMs: number;
  demoteHysteresisMs: number;
}): boolean {
  if (!args.isLinear) return false;
  return args.elapsedMs < args.demoteHysteresisMs || args.hasAnyHdrTiles || args.hasTiledQuads;
}

/** Decide whether to stay in current SDR/HDR mode, defer promotion until a non-tiled frame, or reconfigure now. */
export function resolveNextHdrMode(args: {
  surface: Pick<SurfaceColorConfig, "isLinear" | "hdrCapable" | "hdrDisplayActive">;
  hasVisibleHdr: boolean;
  pendingPromote: boolean;
  hasAnyHdrTiles: boolean;
  hasTiledQuads: boolean;
  nowMs: number;
  lastHdrVisibleAtMs: number;
  demoteHysteresisMs: number;
}): HdrTransitionPlan {
  const visible = args.hasVisibleHdr || args.pendingPromote;
  const lastHdrVisibleAtMs = visible ? args.nowMs : args.lastHdrVisibleAtMs;
  const keepHdr = shouldKeepLinearHdr({
    isLinear: args.surface.isLinear,
    hasAnyHdrTiles: args.hasAnyHdrTiles,
    hasTiledQuads: args.hasTiledQuads,
    elapsedMs: args.nowMs - lastHdrVisibleAtMs,
    demoteHysteresisMs: args.demoteHysteresisMs,
  });
  const canHdr = args.surface.hdrCapable && args.surface.hdrDisplayActive;
  const wantHdr = canHdr && (visible || keepHdr);
  if (wantHdr === args.surface.isLinear) {
    return { action: "none", wantHdr, lastHdrVisibleAtMs, clearPendingPromote: wantHdr };
  }
  const action = args.hasTiledQuads ? "defer_tiled" : "switch";
  return { action, wantHdr, lastHdrVisibleAtMs, clearPendingPromote: action === "switch" };
}

export interface GpuErrorTracker {
  gpuErrorCount: number;
  lastGpuError: string | null;
  deviceLostReason: string | null;
}

/** Build a zero-overhead on-demand diagnostics snapshot for `window.__canvasGpu()`. */
export function buildRendererDiagnostics(
  surface: SurfaceColorConfig,
  errors: GpuErrorTracker,
  state: {
    supportsHtmlInCanvas: boolean;
    liveHtmlInCanvasCount: number;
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
export function attachGpuErrorTelemetry(
  device: GpuDeviceLike,
  onDeviceLost?: (reason: string) => void,
): GpuErrorTracker {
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
    if (onDeviceLost) onDeviceLost(reason);
    else console.error("[canvas-web] WebGPU device lost:", reason);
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
    const surface = configureDefaultWebGpuSurface(ctx, device, gpu.getPreferredCanvasFormat());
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
      ...(cfg.isLinear || cfg.colorSpace === "display-p3" ? { colorSpace: cfg.colorSpace } : {}),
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
  if (!current.isLinear || !current.supportsToneMapping) {
    return current.hdrDisplayActive === hdrActive ? current : { ...current, hdrDisplayActive: hdrActive };
  }
  const nextMode: "extended" | "standard" = hdrActive ? "extended" : "standard";
  if (nextMode === current.toneMappingMode && current.hdrDisplayActive === hdrActive) return current;
  try {
    ctx.configure({
      device,
      format: current.format,
      colorSpace: current.colorSpace,
      toneMapping: { mode: nextMode },
      alphaMode: "opaque",
    });
    return { ...current, toneMappingMode: nextMode, hdrDisplayActive: hdrActive };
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
