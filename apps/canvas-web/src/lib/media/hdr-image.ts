import type { MediaMime } from "./blob-cache.ts";
import { type CicpColorInfo, decodeHdrReconstructionSource, type GainMapMetadata } from "./gain-map.ts";

export interface ImageColorCapabilities {
  /** True when the image carries HDR gain maps, PQ/HLG `cICP`, 16-bit depth, AVIF, or wide-gamut ICC metadata. */
  isHdrOrWideGamut: boolean;
  reason: "avif" | "png-16bit" | "png-cicp" | "png-iccp" | "jpeg-gainmap" | "jpeg-icc" | "webp-iccp" | "sdr";
}

export type GpuImageSource =
  | { kind: "image"; element: HTMLImageElement; width: number; height: number; release: () => void }
  | { kind: "bitmap"; bitmap: ImageBitmap; width: number; height: number; release: () => void }
  | {
      kind: "gainmap";
      base: ImageBitmap;
      gainMap: ImageBitmap;
      meta: GainMapMetadata;
      width: number;
      height: number;
      release: () => void;
    }
  | {
      kind: "cicp";
      bitmap: ImageBitmap;
      cicp: CicpColorInfo;
      width: number;
      height: number;
      release: () => void;
    };

const PNG_SIG_LEN = 8;
const MAX_PNG_CHUNKS = 64;
const MAX_JPEG_MARKERS = 128;

function asciiAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset < 0 || offset + expected.length > bytes.byteLength) return false;
  for (let i = 0; i < expected.length; i++) {
    if (bytes[offset + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

function readU32Be(bytes: Uint8Array, offset: number): number {
  const b0 = bytes[offset] ?? 0;
  const b1 = bytes[offset + 1] ?? 0;
  const b2 = bytes[offset + 2] ?? 0;
  const b3 = bytes[offset + 3] ?? 0;
  return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

function readU16Be(bytes: Uint8Array, offset: number): number {
  return (((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0)) >>> 0;
}

function isAvifBrandAt(bytes: Uint8Array, offset: number): boolean {
  return asciiAt(bytes, offset, "avif") || asciiAt(bytes, offset, "avis");
}

/** Detect ISO BMFF AVIF container headers (`ftypavif`, `ftypavis`, or compatible brand in `ftyp` box). */
export function isAvifMagic(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12 || !asciiAt(bytes, 4, "ftyp")) return false;
  const boxSize = readU32Be(bytes, 0);
  if (boxSize < 12) return false;
  if (isAvifBrandAt(bytes, 8)) return true;
  const end = Math.min(boxSize, bytes.byteLength, 64);
  for (let off = 16; off + 4 <= end; off += 4) {
    if (isAvifBrandAt(bytes, off)) return true;
  }
  return false;
}

function containsAscii(bytes: Uint8Array, start: number, end: number, needle: string): boolean {
  const len = needle.length;
  if (len === 0 || end - start < len) return false;
  const limit = end - len;
  for (let i = start; i <= limit; i++) {
    if (asciiAt(bytes, i, needle)) return true;
  }
  return false;
}

function classifyPngChunk(
  bytes: Uint8Array,
  typeOff: number,
  dataOff: number,
): "16bit" | "cicp" | "iccp" | "stop" | null {
  if (asciiAt(bytes, typeOff, "IHDR") && dataOff + 9 <= bytes.byteLength && (bytes[dataOff + 8] ?? 8) > 8) {
    return "16bit";
  }
  if (asciiAt(bytes, typeOff, "cICP")) return "cicp";
  if (asciiAt(bytes, typeOff, "iCCP")) return "iccp";
  if (asciiAt(bytes, typeOff, "IDAT") || asciiAt(bytes, typeOff, "IEND")) return "stop";
  return null;
}

function inspectPngColor(bytes: Uint8Array): ImageColorCapabilities {
  let off = PNG_SIG_LEN;
  let hasIcc = false;
  for (let i = 0; i < MAX_PNG_CHUNKS && off + 12 <= bytes.byteLength; i++) {
    const kind = classifyPngChunk(bytes, off + 4, off + 8);
    if (kind === "16bit") return { isHdrOrWideGamut: true, reason: "png-16bit" };
    if (kind === "cicp") return { isHdrOrWideGamut: true, reason: "png-cicp" };
    if (kind === "iccp") hasIcc = true;
    if (kind === "stop") break;
    const nextOff = off + 12 + readU32Be(bytes, off);
    if (nextOff <= off) break;
    off = nextOff;
  }
  return hasIcc ? { isHdrOrWideGamut: true, reason: "png-iccp" } : { isHdrOrWideGamut: false, reason: "sdr" };
}

function classifyJpegAppSegment(
  bytes: Uint8Array,
  marker: number,
  start: number,
  end: number,
): "gainmap" | "icc" | null {
  if (marker === 0xe1) {
    const hasXmpGainMap =
      containsAscii(bytes, start, end, "hdrgm:") ||
      containsAscii(bytes, start, end, "HDRGainMap") ||
      containsAscii(bytes, start, end, "GainMap");
    return hasXmpGainMap ? "gainmap" : null;
  }
  if (marker !== 0xe2) return null;
  if (asciiAt(bytes, start, "MPF\0") || containsAscii(bytes, start, end, "urn:iso:std:iso:ts:21496")) {
    return "gainmap";
  }
  return asciiAt(bytes, start, "ICC_PROFILE\0") ? "icc" : null;
}

function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
}

function skipJpegPadding(bytes: Uint8Array, offset: number): number {
  let off = offset;
  while (off < bytes.byteLength && bytes[off] === 0xff) off++;
  return off;
}

function stepJpegMarker(
  bytes: Uint8Array,
  offset: number,
): { nextOffset: number; hit: "gainmap" | "icc" | null } | null {
  const afterPad = skipJpegPadding(bytes, offset);
  const marker = bytes[afterPad];
  if (marker === undefined || marker === 0xda || marker === 0xd9) return null;
  const bodyOff = afterPad + 1;
  if (isStandaloneJpegMarker(marker)) return { nextOffset: bodyOff, hit: null };
  if (bodyOff + 2 > bytes.byteLength) return null;
  const segLen = readU16Be(bytes, bodyOff);
  if (segLen < 2) return null;
  const hit = classifyJpegAppSegment(bytes, marker, bodyOff + 2, Math.min(bytes.byteLength, bodyOff + segLen));
  return { nextOffset: bodyOff + segLen, hit };
}

function inspectJpegColor(bytes: Uint8Array): ImageColorCapabilities {
  let off = 2;
  let hasIcc = false;
  for (let i = 0; i < MAX_JPEG_MARKERS && off + 4 <= bytes.byteLength; i++) {
    const step = stepJpegMarker(bytes, off);
    if (!step) break;
    if (step.hit === "gainmap") return { isHdrOrWideGamut: true, reason: "jpeg-gainmap" };
    if (step.hit === "icc") hasIcc = true;
    off = step.nextOffset;
  }
  return hasIcc ? { isHdrOrWideGamut: true, reason: "jpeg-icc" } : { isHdrOrWideGamut: false, reason: "sdr" };
}

function inspectWebpColor(bytes: Uint8Array): ImageColorCapabilities {
  if (bytes.byteLength >= 21 && asciiAt(bytes, 12, "VP8X") && ((bytes[20] ?? 0) & 0x20) !== 0) {
    return { isHdrOrWideGamut: true, reason: "webp-iccp" };
  }
  return { isHdrOrWideGamut: false, reason: "sdr" };
}

/** Inspect container headers to decide whether an image needs `rgba16float` HDR/wide-gamut texture upload. */
export function inspectImageColorCapabilities(bytes: Uint8Array, mime: MediaMime): ImageColorCapabilities {
  if (mime === "image/avif") return { isHdrOrWideGamut: true, reason: "avif" };
  if (mime === "image/png") return inspectPngColor(bytes);
  if (mime === "image/jpeg") return inspectJpegColor(bytes);
  if (mime === "image/webp") return inspectWebpColor(bytes);
  return { isHdrOrWideGamut: false, reason: "sdr" };
}

/** True when `bytes` should be decoded and uploaded as `rgba16float` scRGB rather than 8-bit `rgba8unorm-srgb`. */
export function isWideOrHdrImage(bytes: Uint8Array, mime: MediaMime): boolean {
  return inspectImageColorCapabilities(bytes, mime).isHdrOrWideGamut;
}

function hasDomImageDecoder(): boolean {
  return (
    typeof globalThis.Image === "function" &&
    typeof globalThis.URL === "function" &&
    typeof globalThis.URL.createObjectURL === "function" &&
    typeof globalThis.URL.revokeObjectURL === "function"
  );
}

function isValidImageDims(width: number, height: number): boolean {
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0;
}

/** Decode an `HTMLImageElement` from blob bytes so Chromium/Safari preserve HDR gain maps, `cICP`, and 10/12-bit AVIF. */
export async function decodeHtmlImageSource(bytes: Uint8Array, mime: MediaMime): Promise<GpuImageSource | null> {
  if (!hasDomImageDecoder()) return null;
  const objectUrl = globalThis.URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mime }));
  const img = new globalThis.Image();
  img.decoding = "async";
  img.src = objectUrl;
  try {
    await img.decode();
    if (!isValidImageDims(img.naturalWidth, img.naturalHeight)) {
      globalThis.URL.revokeObjectURL(objectUrl);
      return null;
    }
    let released = false;
    return {
      kind: "image",
      element: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      release: () => {
        if (released) return;
        released = true;
        globalThis.URL.revokeObjectURL(objectUrl);
      },
    };
  } catch {
    globalThis.URL.revokeObjectURL(objectUrl);
    return null;
  }
}

/** Wrap an `ImageBitmap` as a `GpuImageSource` with idempotent cleanup. */
export function wrapBitmapImageSource(bitmap: ImageBitmap): GpuImageSource {
  let released = false;
  return {
    kind: "bitmap",
    bitmap,
    width: bitmap.width,
    height: bitmap.height,
    release: () => {
      if (released) return;
      released = true;
      bitmap.close();
    },
  };
}

async function tryDecodeHdrPreferred(
  bytes: Uint8Array,
  mime: MediaMime,
  isHdrOrWide: boolean,
): Promise<{ source: GpuImageSource; isHdrOrWide: boolean } | null> {
  const hdrSrc = await decodeHdrReconstructionSource(bytes, mime);
  if (hdrSrc) return { source: hdrSrc, isHdrOrWide: true };
  if (!isHdrOrWide) return null;
  const htmlSrc = await decodeHtmlImageSource(bytes, mime);
  return htmlSrc ? { source: htmlSrc, isHdrOrWide: true } : null;
}

/** Decode verified raster bytes into a `GpuImageSource`, preserving gain-map/CICP HDR and wide gamut on float targets. */
export async function decodeBlobImageSource(opts: {
  bytes: Uint8Array;
  mime: MediaMime;
  preferHdrElement: boolean;
  hasCustomBitmapImpl: boolean;
  createBitmapImpl: ((blob: Blob) => Promise<ImageBitmap>) | null;
}): Promise<{ source: GpuImageSource; isHdrOrWide: boolean } | null> {
  const isHdrOrWide = isWideOrHdrImage(opts.bytes, opts.mime);
  if (opts.preferHdrElement && !opts.hasCustomBitmapImpl) {
    const preferred = await tryDecodeHdrPreferred(opts.bytes, opts.mime, isHdrOrWide);
    if (preferred) return preferred;
  }
  if (!opts.createBitmapImpl) return null;
  try {
    const bitmap = await opts.createBitmapImpl(new Blob([new Uint8Array(opts.bytes)], { type: opts.mime }));
    return { source: wrapBitmapImageSource(bitmap), isHdrOrWide };
  } catch {
    return null;
  }
}
