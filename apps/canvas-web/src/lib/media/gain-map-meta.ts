import type { MediaMime } from "./blob-cache.ts";

type Vec3Tuple = readonly [number, number, number];

export interface GainMapMetadata {
  gainMapMin: Vec3Tuple;
  gainMapMax: Vec3Tuple;
  gamma: Vec3Tuple;
  offsetSdr: Vec3Tuple;
  offsetHdr: Vec3Tuple;
  baseHeadroom: number;
  alternateHeadroom: number;
  baseRenditionIsHdr: boolean;
  /** EXIF orientation (1..8) to apply when sampling gain map if base has EXIF rotation and gain map lacks one. */
  gainOrientation?: number | undefined;
}

export interface CicpColorInfo {
  primaries: number;
  transfer: 16 | 18;
  fullRange: boolean;
}

const DEFAULT_OFFSET = 1 / 64;
const MAX_PNG_CHUNKS = 64;
const AVIF_HEADER_SCAN_LIMIT = 65536;
const XMP_PREFIXES = ["HDRToneMap", "hdrgm"] as const;

export function readU16Be(bytes: Uint8Array, off: number): number {
  return (((bytes[off] ?? 0) << 8) | (bytes[off + 1] ?? 0)) >>> 0;
}

export function readU32Be(bytes: Uint8Array, off: number): number {
  const b0 = bytes[off] ?? 0;
  const b1 = bytes[off + 1] ?? 0;
  const b2 = bytes[off + 2] ?? 0;
  const b3 = bytes[off + 3] ?? 0;
  return ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
}

export function asciiAt(bytes: Uint8Array, off: number, text: string): boolean {
  if (off < 0 || off + text.length > bytes.byteLength) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[off + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

export function isStandaloneJpegMarker(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);
}

export function skipJpegPadding(bytes: Uint8Array, offset: number): number {
  let off = offset;
  while (off < bytes.byteLength && bytes[off] === 0xff) off++;
  return off;
}

/** Iterate PNG header chunks until `IDAT`/`IEND` or `visit` returns a non-null value. */
export function scanPngChunks<T>(
  bytes: Uint8Array,
  visit: (typeOff: number, dataOff: number, len: number) => T | null | undefined,
): T | null {
  let off = 8;
  for (let i = 0; i < MAX_PNG_CHUNKS && off + 12 <= bytes.byteLength; i++) {
    const len = readU32Be(bytes, off);
    const hit = visit(off + 4, off + 8, len);
    if (hit !== null && hit !== undefined) return hit;
    if (asciiAt(bytes, off + 4, "IDAT") || asciiAt(bytes, off + 4, "IEND")) return null;
    const nextOff = off + 12 + len;
    if (nextOff <= off) return null;
    off = nextOff;
  }
  return null;
}

function isJpegHeaderEnd(marker: number | undefined): marker is undefined {
  return marker === undefined || marker === 0xda || marker === 0xd9;
}

/** Iterate JPEG APP/header segments before SOS (`0xda`)/EOI (`0xd9`) until `visit` returns a non-null value. */
export function scanJpegHeaderSegments<T>(
  bytes: Uint8Array,
  maxSegments: number,
  visit: (marker: number, start: number, end: number) => T | null | undefined,
): T | null {
  let off = 2;
  for (let i = 0; i < maxSegments && off + 4 <= bytes.byteLength; i++) {
    const afterPad = skipJpegPadding(bytes, off);
    const marker = bytes[afterPad];
    if (isJpegHeaderEnd(marker)) return null;
    const bodyOff = afterPad + 1;
    if (isStandaloneJpegMarker(marker)) {
      off = bodyOff;
      continue;
    }
    const segLen = bodyOff + 2 <= bytes.byteLength ? readU16Be(bytes, bodyOff) : 0;
    if (segLen < 2) return null;
    const hit = visit(marker, bodyOff + 2, Math.min(bytes.byteLength, bodyOff + segLen));
    if (hit !== null && hit !== undefined) return hit;
    off = bodyOff + segLen;
  }
  return null;
}

function safeDiv(num: number, den: number, fallback: number): number {
  return den === 0 || !Number.isFinite(num / den) ? fallback : num / den;
}

function splat3(v: number): Vec3Tuple {
  return [v, v, v];
}

function toVec3(vals: readonly number[] | null, fallback: number): Vec3Tuple {
  const a = vals?.[0] ?? fallback;
  return [a, vals?.[1] ?? a, vals?.[2] ?? a];
}

function readIsoChannel(payload: Uint8Array, o: number) {
  return {
    min: safeDiv(readU32Be(payload, o) | 0, readU32Be(payload, o + 4), 0),
    max: safeDiv(readU32Be(payload, o + 8) | 0, readU32Be(payload, o + 12), 1),
    gamma: Math.max(1e-4, safeDiv(readU32Be(payload, o + 16), readU32Be(payload, o + 20), 1)),
    baseOff: safeDiv(readU32Be(payload, o + 24) | 0, readU32Be(payload, o + 28), DEFAULT_OFFSET),
    altOff: safeDiv(readU32Be(payload, o + 32) | 0, readU32Be(payload, o + 36), DEFAULT_OFFSET),
  };
}

/** Parse ISO 21496-1 binary gain-map payload (after the null-terminated URN prefix). */
export function parseIso21496Binary(payload: Uint8Array): GainMapMetadata | null {
  if (payload.byteLength < 21) return null;
  const chanCount = ((payload[4] ?? 0) & 0x80) !== 0 ? 3 : 1;
  if (payload.byteLength < 21 + chanCount * 40) return null;

  const baseHeadroom = safeDiv(readU32Be(payload, 5), readU32Be(payload, 9), 0);
  const alternateHeadroom = safeDiv(readU32Be(payload, 13), readU32Be(payload, 17), 0);
  const chans = Array.from({ length: chanCount }, (_, c) => readIsoChannel(payload, 21 + c * 40));
  const baseIsHdr = baseHeadroom > alternateHeadroom;

  return {
    gainMapMin: toVec3(
      chans.map((c) => c.min),
      0,
    ),
    gainMapMax: toVec3(
      chans.map((c) => c.max),
      1,
    ),
    gamma: toVec3(
      chans.map((c) => c.gamma),
      1,
    ),
    offsetSdr: toVec3(
      chans.map((c) => (baseIsHdr ? c.altOff : c.baseOff)),
      DEFAULT_OFFSET,
    ),
    offsetHdr: toVec3(
      chans.map((c) => (baseIsHdr ? c.baseOff : c.altOff)),
      DEFAULT_OFFSET,
    ),
    baseHeadroom,
    alternateHeadroom,
    baseRenditionIsHdr: baseIsHdr,
  };
}

function parseXmpElemNumbers(inner: string): number[] | null {
  const items = [...inner.matchAll(/<rdf:li[^>]*>([^<]+)<\/rdf:li>/gi)]
    .map((m) => Number.parseFloat((m[1] ?? "").trim()))
    .filter(Number.isFinite);
  if (items.length > 0) return items;
  const scalar = Number.parseFloat(inner.trim());
  return Number.isFinite(scalar) ? [scalar] : null;
}

function readXmpTagValues(xmp: string, prefixes: readonly string[], name: string): number[] | null {
  for (const prefix of prefixes) {
    const attrMatch = new RegExp(`${prefix}:${name}\\s*=\\s*["']([^"']+)["']`, "i").exec(xmp);
    if (attrMatch?.[1]) {
      const n = Number.parseFloat(attrMatch[1].trim());
      if (Number.isFinite(n)) return [n];
    }
    const elemMatch = new RegExp(`<${prefix}:${name}\\b[^>]*>([\\s\\S]*?)</${prefix}:${name}>`, "i").exec(xmp);
    if (!elemMatch?.[1]) continue;
    const nums = parseXmpElemNumbers(elemMatch[1]);
    if (nums) return nums;
  }
  return null;
}

function readXmpBool(xmp: string, prefixes: readonly string[], name: string): boolean {
  for (const prefix of prefixes) {
    const re = new RegExp(
      `(?:${prefix}:${name}\\s*=\\s*["']([^"']+)["']|<${prefix}:${name}[^>]*>([^<]+)</${prefix}:${name}>)`,
      "i",
    );
    const raw = (re.exec(xmp)?.[1] ?? re.exec(xmp)?.[2] ?? "").trim().toLowerCase();
    if (raw === "true" || raw === "1") return true;
    if (raw === "false" || raw === "0") return false;
  }
  return false;
}

function parseLegacyAppleXmp(xmp: string): GainMapMetadata | null {
  if (!/hdrgainmap/i.test(xmp)) return null;
  const headroom = readXmpTagValues(xmp, ["HDRGainMap"], "HDRGainMapHeadroom")?.[0];
  const stops = headroom && headroom > 1 ? Math.log2(headroom) : 2.0;
  return {
    gainMapMin: splat3(0),
    gainMapMax: splat3(stops),
    gamma: splat3(1),
    offsetSdr: splat3(DEFAULT_OFFSET),
    offsetHdr: splat3(DEFAULT_OFFSET),
    baseHeadroom: 0,
    alternateHeadroom: stops,
    baseRenditionIsHdr: false,
  };
}

/** Parse Adobe `HDRToneMap:` / Android `hdrgm:` / legacy Apple `HDRGainMap` XMP metadata. */
export function parseGainMapXmp(xmp: string): GainMapMetadata | null {
  const maxVals = readXmpTagValues(xmp, XMP_PREFIXES, "GainMapMax");
  if (!maxVals) return parseLegacyAppleXmp(xmp);

  const gainMapMax = toVec3(maxVals, 1);
  const gammaRaw = toVec3(readXmpTagValues(xmp, XMP_PREFIXES, "Gamma"), 1);
  const baseIsHdr = readXmpBool(xmp, XMP_PREFIXES, "BaseRenditionIsHDR");
  const peakMax = Math.max(gainMapMax[0], gainMapMax[1], gainMapMax[2]);
  const capMin =
    readXmpTagValues(xmp, XMP_PREFIXES, "BaseHeadroom") ?? readXmpTagValues(xmp, XMP_PREFIXES, "HDRCapacityMin");
  const capMax =
    readXmpTagValues(xmp, XMP_PREFIXES, "AlternateHeadroom") ?? readXmpTagValues(xmp, XMP_PREFIXES, "HDRCapacityMax");
  const loH = capMin?.[0] ?? 0;
  const hiH = capMax?.[0] ?? Math.max(peakMax, 1);
  return {
    gainMapMin: toVec3(readXmpTagValues(xmp, XMP_PREFIXES, "GainMapMin"), 0),
    gainMapMax,
    gamma: [Math.max(1e-4, gammaRaw[0]), Math.max(1e-4, gammaRaw[1]), Math.max(1e-4, gammaRaw[2])],
    offsetSdr: toVec3(readXmpTagValues(xmp, XMP_PREFIXES, "OffsetSDR"), DEFAULT_OFFSET),
    offsetHdr: toVec3(readXmpTagValues(xmp, XMP_PREFIXES, "OffsetHDR"), DEFAULT_OFFSET),
    baseHeadroom: baseIsHdr ? Math.max(loH, hiH) : loH,
    alternateHeadroom: baseIsHdr ? Math.min(loH, hiH) : hiH,
    baseRenditionIsHdr: baseIsHdr,
  };
}

function readPngCicpChunk(bytes: Uint8Array, dataOff: number, len: number): CicpColorInfo | null {
  if (len < 4 || dataOff + 4 > bytes.byteLength) return null;
  const transfer = bytes[dataOff + 1];
  if (transfer !== 16 && transfer !== 18) return null;
  return { primaries: bytes[dataOff] ?? 1, transfer, fullRange: (bytes[dataOff + 3] ?? 1) !== 0 };
}

function parsePngCicp(bytes: Uint8Array): CicpColorInfo | null {
  return scanPngChunks(bytes, (typeOff, dataOff, len) =>
    asciiAt(bytes, typeOff, "cICP") ? readPngCicpChunk(bytes, dataOff, len) : null,
  );
}

function parseAvifColrNclx(bytes: Uint8Array): CicpColorInfo | null {
  const limit = Math.min(bytes.byteLength, AVIF_HEADER_SCAN_LIMIT) - 19;
  for (let off = 0; off <= limit; off++) {
    if (!asciiAt(bytes, off + 4, "colrnclx")) continue;
    const boxSize = readU32Be(bytes, off);
    if (boxSize < 19 || boxSize > 32) continue;
    const transfer = readU16Be(bytes, off + 14);
    if (transfer !== 16 && transfer !== 18) continue;
    return {
      primaries: readU16Be(bytes, off + 12),
      transfer,
      fullRange: ((bytes[off + 18] ?? 0x80) & 0x80) !== 0,
    };
  }
  return null;
}

/** Parse PQ (`transfer = 16`) or HLG (`transfer = 18`) CICP color signaling from PNG or AVIF containers. */
export function parseCicpColor(bytes: Uint8Array, mime: MediaMime): CicpColorInfo | null {
  if (mime === "image/png") return parsePngCicp(bytes);
  if (mime === "image/avif") return parseAvifColrNclx(bytes);
  return null;
}
