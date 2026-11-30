import { inflateSync } from "node:zlib";
import { assertOk } from "../e2e-types.ts";

export interface DecodedPng {
  width: number;
  height: number;
  rgba: Uint8Array;
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilterByte(opts: { filter: number; raw: number; left: number; up: number; upLeft: number }): number {
  const { filter, raw, left, up, upLeft } = opts;
  if (filter === 0) return raw;
  if (filter === 1) return (raw + left) & 0xff;
  if (filter === 2) return (raw + up) & 0xff;
  if (filter === 3) return (raw + ((left + up) >> 1)) & 0xff;
  if (filter === 4) return (raw + paeth(left, up, upLeft)) & 0xff;
  throw new Error(`Unsupported PNG filter ${filter}`);
}

const byteAt = (arr: Uint8Array, cond: boolean, idx: number): number => (cond ? (arr[idx] ?? 0) : 0);

function unfilterRow(opts: { inflated: Buffer; rawPixels: Uint8Array; y: number; stride: number; bpp: number }): void {
  const { inflated, rawPixels, y, stride, bpp } = opts;
  const srcRow = y * (stride + 1);
  const filter = inflated[srcRow] ?? 0;
  const dstRow = y * stride;
  for (let x = 0; x < stride; x++) {
    rawPixels[dstRow + x] = unfilterByte({
      filter,
      raw: inflated[srcRow + 1 + x] ?? 0,
      left: byteAt(rawPixels, x >= bpp, dstRow + x - bpp),
      up: byteAt(rawPixels, y > 0, dstRow - stride + x),
      upLeft: byteAt(rawPixels, y > 0 && x >= bpp, dstRow - stride + x - bpp),
    });
  }
}

function unfilterScanlines(opts: { inflated: Buffer; width: number; height: number; bpp: number }): Uint8Array {
  const { inflated, width, height, bpp } = opts;
  const stride = width * bpp;
  const rawPixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    unfilterRow({ inflated, rawPixels, y, stride, bpp });
  }
  return rawPixels;
}

function toRgba(raw: Uint8Array, width: number, height: number, colorType: number): Uint8Array {
  if (colorType === 6) return raw;
  const out = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < raw.length; i += 3, j += 4) {
    out[j] = raw[i] ?? 0;
    out[j + 1] = raw[i + 1] ?? 0;
    out[j + 2] = raw[i + 2] ?? 0;
    out[j + 3] = 255;
  }
  return out;
}

export function decodePngBuffer(buf: Buffer): DecodedPng {
  assertOk(buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIG), "Invalid PNG signature");
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idats: Buffer[] = [];
  let off = 8;
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const kind = buf.subarray(off + 4, off + 8).toString("ascii");
    const data = buf.subarray(off + 8, off + 8 + len);
    if (kind === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9] ?? 6;
      assertOk(data[8] === 8 && (colorType === 2 || colorType === 6), `Unsupported PNG format ${colorType}`);
    } else if (kind === "IDAT") {
      idats.push(data);
    } else if (kind === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = unfilterScanlines({ inflated: inflateSync(Buffer.concat(idats)), width, height, bpp });
  return { width, height, rgba: toRgba(raw, width, height, colorType) };
}
