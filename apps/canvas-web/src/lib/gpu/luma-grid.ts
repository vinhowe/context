/**
 * Perceptual lightness (`cbrt(Y)`) math and 32x32 image lightness grid extraction/sampling
 * backed by canonical Rust `canvas-client` (`backdrop_luma.rs`).
 */
import { requireCanvasClientDelegates } from "../wasm/client-delegates.ts";

export const LUMA_GRID_SIZE = 32;

let scratchCtx: CanvasRenderingContext2D | null | undefined;

function getScratchCtx(): CanvasRenderingContext2D | null {
  if (scratchCtx !== undefined) return scratchCtx;
  if (typeof document === "undefined") {
    scratchCtx = null;
    return null;
  }
  const c = document.createElement("canvas");
  c.width = LUMA_GRID_SIZE;
  c.height = LUMA_GRID_SIZE;
  scratchCtx = c.getContext("2d", { willReadFrequently: true });
  return scratchCtx;
}

/** Convert linear sRGB into approximate OKLab perceptual lightness `L` in `[0, 1]`. */
export function linearRgbToPerceptualL(r: number, g: number, b: number): number {
  const y = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
  return Math.min(1, Math.cbrt(y));
}

/** Downsample a decoded image/bitmap once into a 32x32 perceptual lightness grid via Rust `canvas-client`. */
export function extractLumaGrid(source: CanvasImageSource | null | undefined): Uint8Array | null {
  if (!source) return null;
  const ctx = getScratchCtx();
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    ctx.drawImage(source, 0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    const data = ctx.getImageData(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE).data;
    return requireCanvasClientDelegates().rgbaToLumaGrid32(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
      false,
    );
  } catch {
    return null;
  }
}

/** Bilinear lookup into a 32x32 perceptual lightness grid at normalized UV coordinates via Rust `canvas-client`. */
export function sampleLumaGrid(grid: Uint8Array, u: number, v: number): number {
  return requireCanvasClientDelegates().sampleLumaGrid32(grid, u, v);
}
