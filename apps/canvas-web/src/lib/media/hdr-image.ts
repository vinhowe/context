import type { MediaMime } from "./blob-cache.ts";
import { type CicpColorInfo, decodeHdrReconstructionSource, type GainMapMetadata } from "./gain-map.ts";
import { asciiAt, scanJpegHeaderSegments, scanPngChunks } from "./gain-map-meta.ts";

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

const MAX_JPEG_MARKERS = 128;

function containsAscii(bytes: Uint8Array, start: number, end: number, needle: string): boolean {
  const len = needle.length;
  if (len === 0 || end - start < len) return false;
  const limit = end - len;
  for (let i = start; i <= limit; i++) {
    if (asciiAt(bytes, i, needle)) return true;
  }
  return false;
}

function inspectPngColor(bytes: Uint8Array): ImageColorCapabilities {
  const seen = { icc: false };
  const early = scanPngChunks<ImageColorCapabilities>(bytes, (typeOff, dataOff) => {
    if (asciiAt(bytes, typeOff, "IHDR") && dataOff + 9 <= bytes.byteLength && (bytes[dataOff + 8] ?? 8) > 8) {
      return { isHdrOrWideGamut: true, reason: "png-16bit" };
    }
    if (asciiAt(bytes, typeOff, "cICP")) return { isHdrOrWideGamut: true, reason: "png-cicp" };
    if (asciiAt(bytes, typeOff, "iCCP")) seen.icc = true;
    return null;
  });
  return (
    early ?? (seen.icc ? { isHdrOrWideGamut: true, reason: "png-iccp" } : { isHdrOrWideGamut: false, reason: "sdr" })
  );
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

function inspectJpegColor(bytes: Uint8Array): ImageColorCapabilities {
  const seen = { icc: false };
  const early = scanJpegHeaderSegments<ImageColorCapabilities>(bytes, MAX_JPEG_MARKERS, (marker, start, end) => {
    const hit = classifyJpegAppSegment(bytes, marker, start, end);
    if (hit === "gainmap") return { isHdrOrWideGamut: true, reason: "jpeg-gainmap" };
    if (hit === "icc") seen.icc = true;
    return null;
  });
  return (
    early ?? (seen.icc ? { isHdrOrWideGamut: true, reason: "jpeg-icc" } : { isHdrOrWideGamut: false, reason: "sdr" })
  );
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
