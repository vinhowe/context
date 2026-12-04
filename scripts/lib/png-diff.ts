import { inflateSync } from "node:zlib";

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

export interface PixelDiffMetrics {
  width: number;
  height: number;
  meanAbsDiff: number;
  withinTolerancePct: number;
  nonBgA: number;
  nonBgB: number;
  nonBgOverlapPct: number;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function reconstructByte(filter: number, raw: number, neighbors: [number, number, number]): number {
  const [left, up, upLeft] = neighbors;
  switch (filter) {
    case 1:
      return (raw + left) & 0xff;
    case 2:
      return (raw + up) & 0xff;
    case 3:
      return (raw + ((left + up) >> 1)) & 0xff;
    case 4:
      return (raw + paethPredictor(left, up, upLeft)) & 0xff;
    default:
      return raw;
  }
}

function unfilterRow(filter: number, src: Uint8Array, prev: Uint8Array, bpp: number): Uint8Array {
  const dst = new Uint8Array(src.length);
  for (let i = 0; i < dst.length; i++) {
    const left = i >= bpp ? (dst[i - bpp] ?? 0) : 0;
    const up = prev[i] ?? 0;
    const upLeft = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
    dst[i] = reconstructByte(filter, src[i] ?? 0, [left, up, upLeft]);
  }
  return dst;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function readChunkType(bytes: Uint8Array, off: number): string {
  return String.fromCharCode(bytes[off] ?? 0, bytes[off + 1] ?? 0, bytes[off + 2] ?? 0, bytes[off + 3] ?? 0);
}

function parsePngChunks(bytes: Uint8Array): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  idat: Uint8Array;
} {
  if (bytes.byteLength < 8 || PNG_SIG.some((v, i) => bytes[i] !== v)) {
    throw new Error("Invalid PNG signature");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 6;
  const idatParts: Uint8Array[] = [];
  let off = 8;
  while (off + 8 <= bytes.byteLength) {
    const len = view.getUint32(off);
    const kind = readChunkType(bytes, off + 4);
    if (kind === "IHDR") {
      width = view.getUint32(off + 8);
      height = view.getUint32(off + 12);
      bitDepth = bytes[off + 16] ?? 0;
      colorType = bytes[off + 17] ?? 6;
    } else if (kind === "IDAT") {
      idatParts.push(bytes.subarray(off + 8, off + 8 + len));
    } else if (kind === "IEND") {
      break;
    }
    off += 12 + len;
  }
  return { width, height, bitDepth, colorType, idat: concatBytes(idatParts) };
}

function copyRowToRgba(curr: Uint8Array, rgba: Uint8Array, rowIndex: number, bpp: number): void {
  const width = curr.length / bpp;
  const dstBase = rowIndex * width * 4;
  for (let x = 0; x < width; x++) {
    const srcOff = x * bpp;
    const dstOff = dstBase + x * 4;
    rgba[dstOff] = curr[srcOff] ?? 0;
    rgba[dstOff + 1] = curr[srcOff + 1] ?? 0;
    rgba[dstOff + 2] = curr[srcOff + 2] ?? 0;
    rgba[dstOff + 3] = bpp === 4 ? (curr[srcOff + 3] ?? 255) : 255;
  }
}

/** Decode an 8-bit RGB (type 2) or RGBA (type 6) PNG buffer into raw RGBA8 bytes. */
export function decodePngRgba(bytes: Uint8Array): DecodedPng {
  const { width, height, bitDepth, colorType, idat } = parsePngChunks(bytes);
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (width <= 0 || height <= 0 || bitDepth !== 8 || bpp === 0) {
    throw new Error(`Unsupported PNG (${width}x${height}, depth=${bitDepth}, colorType=${colorType})`);
  }
  const inflated = inflateSync(idat);
  const stride = width * bpp;
  const rgba = new Uint8Array(width * height * 4);
  let prev: Uint8Array = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    const filter = inflated[rowOff] ?? 0;
    const raw = inflated.subarray(rowOff + 1, rowOff + 1 + stride);
    const curr = unfilterRow(filter, raw, prev, bpp);
    copyRowToRgba(curr, rgba, y, bpp);
    prev = curr;
  }
  return { width, height, rgba };
}

function rgbAt(rgba: Uint8Array, off: number): [number, number, number] {
  return [rgba[off] ?? 0, rgba[off + 1] ?? 0, rgba[off + 2] ?? 0];
}

function isForeground(rgb: [number, number, number], bg: [number, number, number]): boolean {
  return Math.abs(rgb[0] - bg[0]) + Math.abs(rgb[1] - bg[1]) + Math.abs(rgb[2] - bg[2]) > 18;
}

/** Compute perceptual pixel-diff metrics between two same-sized RGBA8 PNG images. */
export function comparePngRgba(a: DecodedPng, b: DecodedPng, tolerance = 24): PixelDiffMetrics {
  if (a.width !== b.width || a.height !== b.height) {
    throw new Error(`PNG dimension mismatch: ${a.width}x${a.height} vs ${b.width}x${b.height}`);
  }
  const pixels = a.width * a.height;
  const bgA = rgbAt(a.rgba, 0);
  const bgB = rgbAt(b.rgba, 0);
  let sumAbs = 0;
  let within = 0;
  let nonBgA = 0;
  let nonBgB = 0;
  let bothNonBg = 0;

  for (let i = 0; i < pixels; i++) {
    const pa = rgbAt(a.rgba, i * 4);
    const pb = rgbAt(b.rgba, i * 4);
    const dr = Math.abs(pa[0] - pb[0]);
    const dg = Math.abs(pa[1] - pb[1]);
    const db = Math.abs(pa[2] - pb[2]);
    sumAbs += (dr + dg + db) / 3;
    if (Math.max(dr, dg, db) <= tolerance) within += 1;
    const fgA = isForeground(pa, bgA);
    const fgB = isForeground(pb, bgB);
    if (fgA) nonBgA += 1;
    if (fgB) nonBgB += 1;
    if (fgA && fgB) bothNonBg += 1;
  }

  const denom = Math.max(1, Math.min(nonBgA, nonBgB));
  return {
    width: a.width,
    height: a.height,
    meanAbsDiff: Number((sumAbs / Math.max(1, pixels)).toFixed(3)),
    withinTolerancePct: Number(((within / Math.max(1, pixels)) * 100).toFixed(2)),
    nonBgA,
    nonBgB,
    nonBgOverlapPct: Number(((bothNonBg / denom) * 100).toFixed(2)),
  };
}
