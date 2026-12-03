import { inflateSync } from "node:zlib";

export interface DecodedPng {
  readonly width: number;
  readonly height: number;
  readonly channels: 3 | 4;
  readonly data: Uint8Array;
}

export interface ChromeTarget {
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly cornerShape: string;
  readonly borderRadius: string;
}

export interface PillInkReport {
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly leftInk: number;
  readonly rightInk: number;
  readonly topInk: number;
  readonly bottomInk: number;
  readonly clusters: number;
  readonly maxGap: number | null;
  readonly cornerShape: string;
  readonly warnings: readonly string[];
}

const PNG_SIG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

type FilterFn = (raw: number, a: number, b: number, c: number) => number;

const PNG_FILTERS: readonly FilterFn[] = [
  (raw) => raw,
  (raw, a) => (raw + a) & 0xff,
  (raw, _a, b) => (raw + b) & 0xff,
  (raw, a, b) => (raw + ((a + b) >> 1)) & 0xff,
  (raw, a, b, c) => (raw + paethPredictor(a, b, c)) & 0xff,
];

function byteOrZero(arr: Uint8Array, idx: number): number {
  return idx >= 0 ? (arr[idx] ?? 0) : 0;
}

function unfilterRow(raw: Uint8Array, out: Uint8Array, row: { y: number; stride: number; bpp: 3 | 4 }): void {
  const srcRow = row.y * (row.stride + 1);
  const dstRow = row.y * row.stride;
  const fn = PNG_FILTERS[raw[srcRow] ?? 0];
  if (!fn) throw new Error(`Unsupported PNG scanline filter: ${String(raw[srcRow])}`);
  for (let i = 0; i < row.stride; i++) {
    const a = i >= row.bpp ? byteOrZero(out, dstRow + i - row.bpp) : 0;
    const b = byteOrZero(out, dstRow - row.stride + i);
    const c = i >= row.bpp ? byteOrZero(out, dstRow - row.stride + i - row.bpp) : 0;
    out[dstRow + i] = fn(byteOrZero(raw, srcRow + 1 + i), a, b, c);
  }
}

function unfilterScanlines(raw: Uint8Array, width: number, height: number, bpp: 3 | 4): Uint8Array {
  const stride = width * bpp;
  const out = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) unfilterRow(raw, out, { y, stride, bpp });
  return out;
}

function parseIhdr(buf: Uint8Array, view: DataView, start: number): { width: number; height: number; channels: 3 | 4 } {
  const width = view.getUint32(start);
  const height = view.getUint32(start + 4);
  const bitDepth = buf[start + 8] ?? 0;
  const colorType = buf[start + 9] ?? 0;
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Unsupported PNG format (depth=${String(bitDepth)}, color=${String(colorType)})`);
  }
  return { width, height, channels: colorType === 6 ? 4 : 3 };
}

function readChunkType(buf: Uint8Array, offset: number): string {
  return String.fromCharCode(buf[offset] ?? 0, buf[offset + 1] ?? 0, buf[offset + 2] ?? 0, buf[offset + 3] ?? 0);
}

export function decodePng(buf: Uint8Array): DecodedPng {
  if (buf.length < 8 || PNG_SIG.some((v, i) => buf[i] !== v)) {
    throw new Error("Invalid PNG signature");
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let hdr = { width: 0, height: 0, channels: 4 as 3 | 4 };
  const idat: Uint8Array[] = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const len = view.getUint32(offset);
    const type = readChunkType(buf, offset + 4);
    const dataStart = offset + 8;
    if (type === "IHDR") hdr = parseIhdr(buf, view, dataStart);
    else if (type === "IDAT") idat.push(buf.subarray(dataStart, dataStart + len));
    else if (type === "IEND") break;
    offset = dataStart + len + 4;
  }
  const raw = inflateSync(Buffer.concat(idat));
  return { ...hdr, data: unfilterScanlines(raw, hdr.width, hdr.height, hdr.channels) };
}

function lumaAt(png: DecodedPng, x: number, y: number): number {
  const idx = (y * png.width + x) * png.channels;
  const r = png.data[idx] ?? 0;
  const g = png.data[idx + 1] ?? 0;
  const b = png.data[idx + 2] ?? 0;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

interface PixelBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly ix0: number;
  readonly iy0: number;
  readonly ix1: number;
  readonly iy1: number;
  readonly cornerR: number;
  readonly cornerN: number;
}

function parseCornerExponent(shape: string): number {
  const m = /superellipse\(\s*([0-9.]+)\s*\)/.exec(shape);
  if (m?.[1]) return 2 ** Number(m[1]);
  return shape === "squircle" ? 4 : 2;
}

function insideRoundedInterior(x: number, y: number, box: PixelBox): boolean {
  const r = box.cornerR;
  if (r <= 1) return true;
  const cxLeft = box.ix0 + r;
  const cxRight = box.ix1 - r;
  const cyTop = box.iy0 + r;
  const cyBot = box.iy1 - r;
  const dx = x < cxLeft ? cxLeft - x : x > cxRight ? x - cxRight : 0;
  const dy = y < cyTop ? cyTop - y : y > cyBot ? y - cyBot : 0;
  if (dx === 0 || dy === 0) return true;
  return (dx / r) ** box.cornerN + (dy / r) ** box.cornerN <= 1;
}

function clampPixelBox(png: DecodedPng, target: ChromeTarget, dpr: number): PixelBox | null {
  const x0 = Math.max(0, Math.round(target.x * dpr));
  const y0 = Math.max(0, Math.round(target.y * dpr));
  const x1 = Math.min(png.width - 1, Math.round((target.x + target.width) * dpr) - 1);
  const y1 = Math.min(png.height - 1, Math.round((target.y + target.height) * dpr) - 1);
  const inset = Math.max(3, Math.round(3 * dpr));
  const ix0 = x0 + inset;
  const iy0 = y0 + inset;
  const ix1 = x1 - inset;
  const iy1 = y1 - inset;
  if (ix1 <= ix0 || iy1 <= iy0) return null;
  const rawR = parseFloat(target.borderRadius) || 0;
  const maxR = Math.min(target.width, target.height) / 2;
  const cornerR = Math.max(0, Math.min(rawR, maxR) * dpr - inset);
  return { x0, y0, x1, y1, ix0, iy0, ix1, iy1, cornerR, cornerN: parseCornerExponent(target.cornerShape) };
}

function medianInteriorLuma(png: DecodedPng, box: PixelBox): number {
  const hist = new Uint32Array(256);
  let total = 0;
  for (let y = box.iy0; y <= box.iy1; y++) {
    for (let x = box.ix0; x <= box.ix1; x++) {
      if (!insideRoundedInterior(x, y, box)) continue;
      const bin = Math.max(0, Math.min(255, Math.round(lumaAt(png, x, y))));
      hist[bin] = (hist[bin] ?? 0) + 1;
      total++;
    }
  }
  const half = total / 2;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i] ?? 0;
    if (acc >= half) return i;
  }
  return 0;
}

function buildInkClusters(cols: readonly number[], mergeGapPx: number): readonly [number, number][] {
  const spans: [number, number][] = [];
  for (const x of cols) {
    const last = spans[spans.length - 1];
    if (!last || x > last[1] + mergeGapPx) spans.push([x, x]);
    else last[1] = x;
  }
  return spans;
}

function scanInkColumns(png: DecodedPng, box: PixelBox, bg: number): { cols: number[]; minY: number; maxY: number } {
  const cols: number[] = [];
  let minY = box.iy1 + 1;
  let maxY = box.iy0 - 1;
  for (let x = box.ix0; x <= box.ix1; x++) {
    let hit = false;
    for (let y = box.iy0; y <= box.iy1; y++) {
      if (!insideRoundedInterior(x, y, box) || Math.abs(lumaAt(png, x, y) - bg) < 22) continue;
      hit = true;
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    if (hit) cols.push(x);
  }
  return { cols, minY, maxY };
}

function maxSpanGap(spans: readonly [number, number][], dpr: number): number | null {
  let maxGap: number | null = null;
  for (let i = 0; i + 1 < spans.length; i++) {
    const nextStart = spans[i + 1]?.[0] ?? 0;
    const prevEnd = spans[i]?.[1] ?? 0;
    const gap = Math.max(0, nextStart - prevEnd - 1) / dpr;
    maxGap = maxGap === null ? gap : Math.max(maxGap, gap);
  }
  return maxGap;
}

function evaluateWarnings(metrics: {
  leftInk: number;
  rightInk: number;
  topInk: number;
  bottomInk: number;
  clusters: number;
  maxGap: number | null;
}): string[] {
  const warnings: string[] = [];
  const edgeLimit = metrics.clusters >= 3 ? 2.5 : 4.0;
  if (Math.abs(metrics.leftInk - metrics.rightInk) > edgeLimit) {
    warnings.push(`edgeΔ=${(metrics.leftInk - metrics.rightInk).toFixed(1)}px`);
  }
  if (Math.abs(metrics.topInk - metrics.bottomInk) > 2.5) {
    warnings.push(`vertΔ=${(metrics.topInk - metrics.bottomInk).toFixed(1)}px`);
  }
  const outerMin = Math.min(metrics.leftInk, metrics.rightInk);
  if (metrics.maxGap !== null && metrics.maxGap > Math.max(outerMin * 1.65, outerMin + 5.5)) {
    warnings.push(`crater=${metrics.maxGap.toFixed(1)}px>${outerMin.toFixed(1)}px`);
  }
  return warnings;
}

export function inspectPillInk(png: DecodedPng, target: ChromeTarget, dpr: number): PillInkReport | null {
  const box = clampPixelBox(png, target, dpr);
  if (!box) return null;
  const bg = medianInteriorLuma(png, box);
  const { cols, minY, maxY } = scanInkColumns(png, box, bg);
  const spans = buildInkClusters(cols, Math.round(5 * dpr));
  const first = spans[0];
  const last = spans[spans.length - 1];
  if (!first || !last) return null;
  const leftInk = (first[0] - box.x0) / dpr;
  const rightInk = (box.x1 - last[1]) / dpr;
  const topInk = (minY - box.y0) / dpr;
  const bottomInk = (box.y1 - maxY) / dpr;
  const maxGap = maxSpanGap(spans, dpr);
  const warnings = evaluateWarnings({ leftInk, rightInk, topInk, bottomInk, clusters: spans.length, maxGap });
  return {
    label: target.label,
    width: Math.round(target.width),
    height: Math.round(target.height),
    leftInk,
    rightInk,
    topInk,
    bottomInk,
    clusters: spans.length,
    maxGap,
    cornerShape: target.cornerShape,
    warnings,
  };
}

export function formatInkReport(reports: readonly PillInkReport[]): string {
  if (reports.length === 0) return "[inspect] no single-row chrome pills found";
  const lines = ["[inspect] rendered-ink optical metrics (CSS px):"];
  for (const r of reports) {
    const gap = r.maxGap === null ? "-" : `${r.maxGap.toFixed(1)}px`;
    const flag = r.warnings.length > 0 ? `  WARN: ${r.warnings.join(", ")}` : "  ok";
    const name = r.label.slice(0, 24).padEnd(24);
    const dims = `${String(r.width)}x${String(r.height)}`.padEnd(7);
    lines.push(
      `  ${name} ${dims} L=${r.leftInk.toFixed(1)} R=${r.rightInk.toFixed(1)} T=${r.topInk.toFixed(1)} B=${r.bottomInk.toFixed(1)} maxGap=${gap.padEnd(6)} shape=${r.cornerShape || "round"}${flag}`,
    );
  }
  return lines.join("\n");
}

/** Browser-side expression passed to `page.evaluate` to locate visible single-row chrome pills/bars. */
export const COLLECT_CHROME_TARGETS_EXPR = `(() => {
  const out = [];
  for (const el of document.querySelectorAll('.surface-pod, [data-slot="badge"]')) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 24 || rect.height < 16 || rect.height > 84) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || Number(cs.opacity) < 0.1) continue;
    const text = (el.textContent ?? "").replace(/\\s+/g, " ").trim();
    const label = text || el.getAttribute("aria-label") || "pod";
    out.push({
      label: label.slice(0, 28),
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
      cornerShape: cs.getPropertyValue("corner-shape").trim(),
      borderRadius: cs.borderRadius,
    });
  }
  return out;
})()`;
