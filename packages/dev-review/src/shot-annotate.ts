// Canvas2D spotlight-highlight and crop baking for attached screenshots (zero dependencies).
import { isVideoAssetExt } from "@context/issues/core";
import type { ReviewImageInput } from "./transport.ts";

/** Normalized 0..1 box relative to the image's natural dimensions. */
export interface NormBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ShotMode = "highlight" | "crop";

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

export function rectFromDrag(
  startX: number,
  startY: number,
  curX: number,
  curY: number,
): { x: number; y: number; width: number; height: number } {
  return {
    x: Math.min(startX, curX),
    y: Math.min(startY, curY),
    width: Math.abs(curX - startX),
    height: Math.abs(curY - startY),
  };
}

export function viewportRectToNormBox(rect: { x: number; y: number; width: number; height: number }): NormBox {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const x = clamp01(rect.x / vw);
  const y = clamp01(rect.y / vh);
  return {
    x,
    y,
    w: clamp01((rect.x + rect.width) / vw) - x,
    h: clamp01((rect.y + rect.height) / vh) - y,
  };
}

function loadImage(source: ReviewImageInput): Promise<HTMLImageElement> {
  const mime = `image/${source.ext === "jpg" ? "jpeg" : source.ext}`;
  const url = URL.createObjectURL(new Blob([new Uint8Array(source.bytes)], { type: mime }));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("failed to decode screenshot"));
    };
    img.src = url;
  });
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<ReviewImageInput | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) return resolve(null);
      void blob.arrayBuffer().then((buf) => resolve({ bytes: new Uint8Array(buf), ext: "png" }));
    }, "image/png");
  });
}

function paintSpotlight(ctx: CanvasRenderingContext2D, w: number, h: number, boxes: readonly NormBox[]): void {
  const pxBoxes = boxes.map((b) => ({ x: b.x * w, y: b.y * h, w: b.w * w, h: b.h * h }));
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, h);
  for (const b of pxBoxes) ctx.rect(b.x, b.y, b.w, b.h);
  ctx.fillStyle = "rgba(0, 0, 0, 0.38)";
  ctx.fill("evenodd");
  ctx.restore();

  const stroke = Math.max(2, Math.round(Math.min(w, h) * 0.0035));
  for (const b of pxBoxes) {
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
    ctx.lineWidth = stroke + 3;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.strokeStyle = "#fbbf24";
    ctx.lineWidth = stroke;
    ctx.strokeRect(b.x, b.y, b.w, b.h);
    ctx.restore();
  }
}

function cropUnion(w: number, h: number, boxes: readonly NormBox[]): { x: number; y: number; w: number; h: number } {
  const pad = Math.round(Math.min(w, h) * 0.015);
  let x1 = w;
  let y1 = h;
  let x2 = 0;
  let y2 = 0;
  for (const b of boxes) {
    x1 = Math.min(x1, b.x * w);
    y1 = Math.min(y1, b.y * h);
    x2 = Math.max(x2, (b.x + b.w) * w);
    y2 = Math.max(y2, (b.y + b.h) * h);
  }
  const cx = Math.max(0, Math.floor(x1 - pad));
  const cy = Math.max(0, Math.floor(y1 - pad));
  return {
    x: cx,
    y: cy,
    w: Math.max(8, Math.min(w - cx, Math.ceil(x2 + pad) - cx)),
    h: Math.max(8, Math.min(h - cy, Math.ceil(y2 + pad) - cy)),
  };
}

/** Bake highlight spotlight boxes (or crop strictly to them) into a new PNG. */
export async function renderAnnotatedShot(
  source: ReviewImageInput,
  boxes: readonly NormBox[],
  mode: ShotMode,
): Promise<ReviewImageInput> {
  if (boxes.length === 0 || isVideoAssetExt(source.ext)) return source;
  const img = await loadImage(source);
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement("canvas");
  if (mode === "crop") {
    const r = cropUnion(w, h, boxes);
    canvas.width = r.w;
    canvas.height = r.h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return source;
    ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  } else {
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return source;
    ctx.drawImage(img, 0, 0, w, h);
    paintSpotlight(ctx, w, h, boxes);
  }
  const baked = await canvasToPng(canvas);
  return baked ? { ...baked, ...(source.caption ? { caption: source.caption } : {}) } : source;
}
