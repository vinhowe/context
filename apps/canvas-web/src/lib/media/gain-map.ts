import type { MediaMime } from "./blob-cache.ts";
import {
  asciiAt,
  type CicpColorInfo,
  type GainMapMetadata,
  parseCicpColor,
  parseGainMapXmp,
  parseIso21496Binary,
  readU16Be,
  readU32Be,
  type Vec3Tuple,
} from "./gain-map-meta.ts";
import type { GpuImageSource } from "./hdr-image.ts";

export { parseCicpColor, parseGainMapXmp, parseIso21496Binary };
export type { CicpColorInfo, GainMapMetadata, Vec3Tuple };

export interface ParsedJpegGainMap {
  baseBytes: Uint8Array;
  gainBytes: Uint8Array;
  meta: GainMapMetadata;
}

const MAX_JPEG_SEGMENTS = 192;
const MAX_AUX_JPEGS = 8;

function isStandaloneMarker(m: number): boolean {
  return m === 0x01 || (m >= 0xd0 && m <= 0xd8);
}

function skipPaddingFf(bytes: Uint8Array, start: number): number {
  let i = start;
  while (i < bytes.byteLength && bytes[i] === 0xff) i++;
  return i;
}

function skipJpegEntropyScan(bytes: Uint8Array, start: number): number {
  let i = start;
  while (i + 1 < bytes.byteLength) {
    if (bytes[i] !== 0xff) {
      i++;
      continue;
    }
    const j = skipPaddingFf(bytes, i + 1);
    const m = bytes[j];
    if (m === undefined) return bytes.byteLength;
    if (m === 0x00 || (m >= 0xd0 && m <= 0xd7)) {
      i = j + 1;
      continue;
    }
    return j - 1;
  }
  return bytes.byteLength;
}

function advanceJpegMarker(bytes: Uint8Array, mOff: number, marker: number): number {
  if (isStandaloneMarker(marker)) return mOff + 1;
  if (mOff + 3 > bytes.byteLength) return -1;
  const segLen = readU16Be(bytes, mOff + 1);
  if (segLen < 2) return -1;
  const afterHeader = mOff + 1 + segLen;
  return marker === 0xda ? skipJpegEntropyScan(bytes, afterHeader) : afterHeader;
}

function findJpegEnd(bytes: Uint8Array, start: number): number {
  if (start + 2 > bytes.byteLength || bytes[start] !== 0xff || bytes[start + 1] !== 0xd8) return -1;
  let off = start + 2;
  while (off + 1 < bytes.byteLength) {
    if (bytes[off] !== 0xff) {
      off++;
      continue;
    }
    const mOff = skipPaddingFf(bytes, off + 1);
    const marker = bytes[mOff];
    if (marker === undefined) return -1;
    if (marker === 0xd9) return mOff + 1;
    off = advanceJpegMarker(bytes, mOff, marker);
    if (off < 0) return -1;
  }
  return -1;
}

interface JpegMetadataSegments {
  xmpTexts: string[];
  iso21496Payloads: Uint8Array[];
  exifOrientation: number | null;
}

function readTiffEndian(body: Uint8Array, tiff: number): boolean | null {
  if (body[tiff] === 0x49 && body[tiff + 1] === 0x49) return true;
  if (body[tiff] === 0x4d && body[tiff + 1] === 0x4d) return false;
  return null;
}

function readExifU16(body: Uint8Array, o: number, le: boolean): number {
  return le ? (body[o] ?? 0) | ((body[o + 1] ?? 0) << 8) : readU16Be(body, o);
}

function readExifU32(body: Uint8Array, o: number, le: boolean): number {
  if (!le) return readU32Be(body, o);
  return ((body[o] ?? 0) | ((body[o + 1] ?? 0) << 8) | ((body[o + 2] ?? 0) << 16) | ((body[o + 3] ?? 0) << 24)) >>> 0;
}

function readExifOrientation(body: Uint8Array): number | null {
  if (body.byteLength < 14 || !asciiAt(body, 0, "Exif\0\0")) return null;
  const le = readTiffEndian(body, 6);
  if (le === null) return null;
  const ifd = 6 + readExifU32(body, 10, le);
  if (ifd + 2 > body.byteLength) return null;
  const count = Math.min(readExifU16(body, ifd, le), 64);
  for (let i = 0; i < count; i++) {
    const ent = ifd + 2 + i * 12;
    if (ent + 12 > body.byteLength) break;
    if (readExifU16(body, ent, le) !== 0x0112) continue;
    const val = readExifU16(body, ent + 8, le);
    return val >= 1 && val <= 8 ? val : null;
  }
  return null;
}

function recordAppSegment(marker: number, body: Uint8Array, out: JpegMetadataSegments, decoder: TextDecoder): void {
  if (marker === 0xe1) {
    if (asciiAt(body, 0, "http://ns.adobe.com/xap/1.0/\0")) out.xmpTexts.push(decoder.decode(body.subarray(29)));
    else out.exifOrientation ??= readExifOrientation(body);
    return;
  }
  if (marker === 0xe2 && asciiAt(body, 0, "urn:iso:std:iso:ts:21496")) {
    const nul = body.indexOf(0);
    if (nul >= 0 && nul + 1 < body.byteLength) out.iso21496Payloads.push(body.subarray(nul + 1));
  }
}

function collectJpegMetadataSegments(jpeg: Uint8Array): JpegMetadataSegments {
  const out: JpegMetadataSegments = { xmpTexts: [], iso21496Payloads: [], exifOrientation: null };
  const decoder = new TextDecoder("utf-8", { fatal: false });
  let off = 2;
  for (let i = 0; i < MAX_JPEG_SEGMENTS && off + 4 <= jpeg.byteLength; i++) {
    off = skipPaddingFf(jpeg, off);
    const marker = jpeg[off++];
    if (marker === undefined || marker === 0xda || marker === 0xd9) break;
    if (isStandaloneMarker(marker)) continue;
    const segLen = readU16Be(jpeg, off);
    if (segLen < 2) break;
    recordAppSegment(marker, jpeg.subarray(off + 2, Math.min(jpeg.byteLength, off + segLen)), out, decoder);
    off += segLen;
  }
  return out;
}

function extractMetaFromSegments(segs: JpegMetadataSegments): GainMapMetadata | null {
  for (const payload of segs.iso21496Payloads) {
    const parsed = parseIso21496Binary(payload);
    if (parsed) return parsed;
  }
  for (const xmp of segs.xmpTexts) {
    const parsed = parseGainMapXmp(xmp);
    if (parsed) return parsed;
  }
  return null;
}

function findNextJpegStart(bytes: Uint8Array, from: number): number {
  for (let i = from; i + 3 <= bytes.byteLength; i++) {
    if (bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff) return i;
  }
  return -1;
}

function resolveGainOrientation(baseSegs: JpegMetadataSegments, auxSegs: JpegMetadataSegments): number {
  return auxSegs.exifOrientation === null ? (baseSegs.exifOrientation ?? 1) : 1;
}

/** Extract primary SDR/base JPEG, auxiliary gain-map JPEG, and ISO 21496-1 / XMP gain-map metadata. */
export function parseJpegGainMap(bytes: Uint8Array): ParsedJpegGainMap | null {
  const primaryEnd = findJpegEnd(bytes, 0);
  if (primaryEnd <= 0 || primaryEnd >= bytes.byteLength - 4) return null;

  const baseBytes = bytes.subarray(0, primaryEnd);
  const baseSegs = collectJpegMetadataSegments(baseBytes);
  let firstAux: { bytes: Uint8Array; segs: JpegMetadataSegments } | null = null;
  let searchPos = primaryEnd;

  for (let auxCount = 0; auxCount < MAX_AUX_JPEGS; auxCount++) {
    const auxStart = findNextJpegStart(bytes, searchPos);
    if (auxStart < 0) break;
    const auxEnd = findJpegEnd(bytes, auxStart);
    if (auxEnd <= auxStart) break;
    const gainBytes = bytes.subarray(auxStart, auxEnd);
    const auxSegs = collectJpegMetadataSegments(gainBytes);
    firstAux ??= { bytes: gainBytes, segs: auxSegs };
    const auxMeta = extractMetaFromSegments(auxSegs);
    if (auxMeta) {
      return { baseBytes, gainBytes, meta: { ...auxMeta, gainOrientation: resolveGainOrientation(baseSegs, auxSegs) } };
    }
    searchPos = auxEnd;
  }
  if (!firstAux) return null;
  const primaryMeta = extractMetaFromSegments(baseSegs);
  if (!primaryMeta) return null;
  return {
    baseBytes,
    gainBytes: firstAux.bytes,
    meta: { ...primaryMeta, gainOrientation: resolveGainOrientation(baseSegs, firstAux.segs) },
  };
}

async function decodeGainMapSource(bytes: Uint8Array): Promise<GpuImageSource | null> {
  const parsed = parseJpegGainMap(bytes);
  if (!parsed) return null;
  try {
    const [base, gainMap] = await Promise.all([
      globalThis.createImageBitmap(new Blob([new Uint8Array(parsed.baseBytes)], { type: "image/jpeg" })),
      globalThis.createImageBitmap(new Blob([new Uint8Array(parsed.gainBytes)], { type: "image/jpeg" }), {
        colorSpaceConversion: "none",
      }),
    ]);
    let released = false;
    return {
      kind: "gainmap",
      base,
      gainMap,
      meta: parsed.meta,
      width: base.width,
      height: base.height,
      release: () => {
        if (released) return;
        released = true;
        base.close();
        gainMap.close();
      },
    };
  } catch {
    return null;
  }
}

async function decodeCicpHdrSource(bytes: Uint8Array, mime: MediaMime): Promise<GpuImageSource | null> {
  const cicp = parseCicpColor(bytes, mime);
  if (!cicp) return null;
  try {
    const bitmap = await globalThis.createImageBitmap(new Blob([new Uint8Array(bytes)], { type: mime }), {
      colorSpaceConversion: "none",
    });
    let released = false;
    return {
      kind: "cicp",
      bitmap,
      cicp,
      width: bitmap.width,
      height: bitmap.height,
      release: () => {
        if (released) return;
        released = true;
        bitmap.close();
      },
    };
  } catch {
    return null;
  }
}

/** Decode gain-map JPEG or PQ/HLG PNG/AVIF into an HDR reconstruction source when supported by the browser. */
export async function decodeHdrReconstructionSource(
  bytes: Uint8Array,
  mime: MediaMime,
): Promise<GpuImageSource | null> {
  if (typeof globalThis.createImageBitmap !== "function") return null;
  if (mime === "image/jpeg") return decodeGainMapSource(bytes);
  if (mime === "image/png" || mime === "image/avif") return decodeCicpHdrSource(bytes, mime);
  return null;
}
