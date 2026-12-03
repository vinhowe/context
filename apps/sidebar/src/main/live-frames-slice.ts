import type { BrowserWindow, WebContents } from "electron";
import type { CanvasLiveFrameSlice, CanvasLiveFrameSpec, CanvasLiveFrameUvRect } from "$shared/ipc";

const MAX_BACKING_PX = 3840;
const FULL_UV: CanvasLiveFrameUvRect = { u0: 0, v0: 0, u1: 1, v1: 1 };

export interface ResolvedFrameSlice {
  readonly worldW: number;
  readonly worldH: number;
  readonly cropX: number;
  readonly cropY: number;
  readonly cropW: number;
  readonly cropH: number;
  readonly rasterScale: number;
  readonly dpr: number;
  readonly texW: number;
  readonly texH: number;
  readonly uvRect: CanvasLiveFrameUvRect;
  readonly isFull: boolean;
  readonly needsEmulation: boolean;
}

export function isFullFrameUvRect(uv: CanvasLiveFrameUvRect): boolean {
  return uv.u0 <= 1e-6 && uv.v0 <= 1e-6 && uv.u1 >= 1 - 1e-6 && uv.v1 >= 1 - 1e-6;
}

function clampFinite(raw: number | undefined, min: number, max: number, fallback: number): number {
  return typeof raw === "number" && Number.isFinite(raw) ? Math.max(min, Math.min(max, raw)) : fallback;
}

function resolveRawSlice(
  width: number,
  height: number,
  raw?: CanvasLiveFrameSlice,
): {
  cropX: number;
  cropY: number;
  cropW: number;
  cropH: number;
  rasterScale: number;
  dpr: number;
  uvRect: CanvasLiveFrameUvRect;
} {
  if (!raw) {
    return { cropX: 0, cropY: 0, cropW: width, cropH: height, rasterScale: 1, dpr: 1, uvRect: FULL_UV };
  }
  const cropX = Math.round(clampFinite(raw.cropX, 0, Math.max(0, width - 1), 0));
  const cropY = Math.round(clampFinite(raw.cropY, 0, Math.max(0, height - 1), 0));
  const cropW = Math.round(clampFinite(raw.cropW, 1, width - cropX, width - cropX));
  const cropH = Math.round(clampFinite(raw.cropH, 1, height - cropY, height - cropY));
  const rasterScale = clampFinite(raw.rasterScale, 1, 32, 1);
  const dpr = clampFinite(raw.dpr, 1, 4, 1);
  const uvRect: CanvasLiveFrameUvRect = {
    u0: cropX / width,
    v0: cropY / height,
    u1: Math.min(1, (cropX + cropW) / width),
    v1: Math.min(1, (cropY + cropH) / height),
  };
  return { cropX, cropY, cropW, cropH, rasterScale, dpr, uvRect };
}

/** Normalize an incoming `CanvasLiveFrameSpec` into bounded offscreen texture dimensions and slice parameters. */
export function resolveFrameSlice(spec: CanvasLiveFrameSpec): ResolvedFrameSlice {
  const rawW = Number.isFinite(spec.width) && spec.width > 0 ? spec.width : 1280;
  const rawH = Number.isFinite(spec.height) && spec.height > 0 ? spec.height : 800;
  const fit = Math.min(1, 1920 / rawW, 1440 / rawH);
  const worldW = Math.max(160, Math.round(rawW * fit));
  const worldH = Math.max(160, Math.round(rawH * fit));
  const fallbackScale = clampFinite(spec.zoomFactor, 1, 4, 1);
  const base = spec.slice
    ? resolveRawSlice(worldW, worldH, spec.slice)
    : { cropX: 0, cropY: 0, cropW: worldW, cropH: worldH, rasterScale: fallbackScale, dpr: 1, uvRect: FULL_UV };
  const texW = Math.max(160, Math.min(MAX_BACKING_PX, Math.round(base.cropW * base.rasterScale * base.dpr)));
  const texH = Math.max(160, Math.min(MAX_BACKING_PX, Math.round(base.cropH * base.rasterScale * base.dpr)));
  const isFull = isFullFrameUvRect(base.uvRect);
  const needsEmulation = !isFull || base.dpr > 1 || base.rasterScale > 1;
  return { worldW, worldH, ...base, texW, texH, isFull, needsEmulation };
}

export function sameResolvedSlice(a: ResolvedFrameSlice, b: ResolvedFrameSlice): boolean {
  return (
    a.worldW === b.worldW &&
    a.worldH === b.worldH &&
    a.cropX === b.cropX &&
    a.cropY === b.cropY &&
    a.cropW === b.cropW &&
    a.cropH === b.cropH &&
    a.rasterScale === b.rasterScale &&
    a.dpr === b.dpr &&
    a.texW === b.texW &&
    a.texH === b.texH
  );
}

async function readPageScrollOffset(wc: WebContents): Promise<{ scrollX: number; scrollY: number }> {
  try {
    const res = (await wc.executeJavaScript("[window.scrollX||0,window.scrollY||0]", false)) as unknown;
    if (Array.isArray(res) && typeof res[0] === "number" && typeof res[1] === "number") {
      return { scrollX: Number.isFinite(res[0]) ? res[0] : 0, scrollY: Number.isFinite(res[1]) ? res[1] : 0 };
    }
  } catch {
    // Page may still be navigating; fall back to origin.
  }
  return { scrollX: 0, scrollY: 0 };
}

export interface SliceableFrameState {
  win: BrowserWindow;
  slice: ResolvedFrameSlice;
  committedUvRect: CanvasLiveFrameUvRect;
  usingEmulation: boolean;
  applyingSlice: boolean;
  sliceGen: number;
  scrollTimer: ReturnType<typeof setTimeout> | null;
}

function isStaleSlice(entry: SliceableFrameState, gen: number): boolean {
  return gen !== entry.sliceGen || entry.win.isDestroyed();
}

async function applyEmulatedSlice(entry: SliceableFrameState, next: ResolvedFrameSlice, gen: number): Promise<boolean> {
  const wc = entry.win.webContents;
  if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
  const scroll = next.isFull ? { scrollX: 0, scrollY: 0 } : await readPageScrollOffset(wc);
  if (isStaleSlice(entry, gen)) return false;
  await wc.debugger.sendCommand("Emulation.setDeviceMetricsOverride", {
    width: next.worldW,
    height: next.worldH,
    deviceScaleFactor: next.dpr,
    mobile: false,
    dontSetVisibleSize: true,
    viewport: {
      x: scroll.scrollX + next.cropX,
      y: scroll.scrollY + next.cropY,
      width: next.cropW,
      height: next.cropH,
      scale: next.rasterScale,
    },
  });
  if (isStaleSlice(entry, gen)) return false;
  entry.usingEmulation = true;
  return true;
}

async function clearEmulatedSlice(entry: SliceableFrameState, gen: number): Promise<boolean> {
  const wc = entry.win.webContents;
  if (wc.debugger.isAttached()) {
    await wc.debugger.sendCommand("Emulation.clearDeviceMetricsOverride").catch(() => undefined);
  }
  if (isStaleSlice(entry, gen)) return false;
  wc.setZoomFactor(1);
  entry.usingEmulation = false;
  return true;
}

/**
 * Apply a full or viewport-clipped Retina slice to an offscreen Electron `BrowserWindow`.
 * Uses CDP `Emulation.setDeviceMetricsOverride` with `dontSetVisibleSize: true` so the page's CSS layout
 * viewport stays fixed at `worldW x worldH` while Chromium rasterizes only the clipped `texW x texH` tile.
 */
export async function applyOffscreenFrameSlice(entry: SliceableFrameState, next: ResolvedFrameSlice): Promise<void> {
  if (entry.win.isDestroyed()) return;
  const gen = ++entry.sliceGen;
  entry.slice = next;
  entry.applyingSlice = true;
  try {
    entry.win.setContentSize(next.texW, next.texH);
    const ok = next.needsEmulation ? await applyEmulatedSlice(entry, next, gen) : await clearEmulatedSlice(entry, gen);
    if (!ok) return;
    entry.committedUvRect = next.uvRect;
    entry.applyingSlice = false;
    entry.win.webContents.invalidate();
  } catch {
    if (gen === entry.sliceGen) entry.applyingSlice = false;
  }
}

export function detachFrameDebugger(entry: SliceableFrameState): void {
  if (entry.scrollTimer !== null) {
    clearTimeout(entry.scrollTimer);
    entry.scrollTimer = null;
  }
  if (entry.win.isDestroyed()) return;
  try {
    if (entry.win.webContents.debugger.isAttached()) entry.win.webContents.debugger.detach();
  } catch {
    // Ignore detach races during destroy.
  }
}
