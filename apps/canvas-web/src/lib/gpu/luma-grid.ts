/**
 * Perceptual lightness (`cbrt(Y)`) math and 32x32 image lightness grid extraction/sampling.
 */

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

function srgbByteToLinear(v: number): number {
  const s = v / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

/** Convert linear sRGB into approximate OKLab perceptual lightness `L` in `[0, 1]`. */
export function linearRgbToPerceptualL(r: number, g: number, b: number): number {
  const y = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
  return Math.min(1, Math.cbrt(y));
}

/** Downsample a decoded image/bitmap once into a 32x32 perceptual lightness grid. */
export function extractLumaGrid(source: CanvasImageSource | null | undefined): Uint8Array | null {
  if (!source) return null;
  const ctx = getScratchCtx();
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    ctx.drawImage(source, 0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE);
    const data = ctx.getImageData(0, 0, LUMA_GRID_SIZE, LUMA_GRID_SIZE).data;
    const grid = new Uint8Array(LUMA_GRID_SIZE * LUMA_GRID_SIZE);
    for (let i = 0; i < grid.length; i++) {
      const off = i * 4;
      const a = (data[off + 3] ?? 255) / 255;
      const r = srgbByteToLinear(data[off] ?? 0);
      const g = srgbByteToLinear(data[off + 1] ?? 0);
      const b = srgbByteToLinear(data[off + 2] ?? 0);
      grid[i] = Math.round(linearRgbToPerceptualL(r, g, b) * a * 255);
    }
    return grid;
  } catch {
    return null;
  }
}

/** Bilinear lookup into a 32x32 perceptual lightness grid at normalized UV coordinates. */
export function sampleLumaGrid(grid: Uint8Array, u: number, v: number): number {
  const maxIdx = LUMA_GRID_SIZE - 1;
  const gx = Math.max(0, Math.min(1, u)) * maxIdx;
  const gy = Math.max(0, Math.min(1, v)) * maxIdx;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(maxIdx, x0 + 1);
  const y1 = Math.min(maxIdx, y0 + 1);
  const tx = gx - x0;
  const ty = gy - y0;
  const row0 = y0 * LUMA_GRID_SIZE;
  const row1 = y1 * LUMA_GRID_SIZE;
  const top = (grid[row0 + x0] ?? 0) * (1 - tx) + (grid[row0 + x1] ?? 0) * tx;
  const bot = (grid[row1 + x0] ?? 0) * (1 - tx) + (grid[row1 + x1] ?? 0) * tx;
  return (top * (1 - ty) + bot * ty) / 255;
}
