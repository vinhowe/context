import {
  type FrameView,
  INK_FLOATS_PER_BATCH,
  INK_FLOATS_PER_SEGMENT,
  RECT_FLOATS_PER_INSTANCE,
  type SurfaceRenderer,
} from "./types";

interface GridLayerStyle {
  worldStep: number;
  color: string;
  radius: number;
}

interface InkDrawRange {
  startSeg: number;
  segCount: number;
  zoom: number;
}

function f32(buf: Float32Array, index: number, fallback = 0): number {
  return buf[index] ?? fallback;
}

function linearToSrgbByte(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  const srgb = clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055;
  return Math.round(srgb * 255);
}

function rgbaCss(r: number, g: number, b: number, a: number): string {
  return `rgba(${linearToSrgbByte(r)}, ${linearToSrgbByte(g)}, ${linearToSrgbByte(b)}, ${a})`;
}

function drawMultiScaleGrid(ctx: CanvasRenderingContext2D, frame: FrameView): void {
  const logStep = Math.log2(Math.max(24 / frame.zoom, 0.0001));
  const basePow = Math.floor(logStep / 2) * 2;
  const fineSpacing = 2 ** basePow * 4;
  const coarseSpacing = fineSpacing * 4;
  const blend = Math.max(0, Math.min(1, (logStep - basePow) / 2));

  const fineColor = frame.isDark
    ? `oklch(0.47 0 0 / ${(1 - blend) * 0.72})`
    : `oklch(0.68 0 0 / ${(1 - blend) * 0.72})`;
  const coarseColor = frame.isDark ? "oklch(0.47 0 0)" : "oklch(0.68 0 0)";
  drawGridLayer(ctx, frame, { worldStep: fineSpacing, color: fineColor, radius: 1.3 });
  drawGridLayer(ctx, frame, { worldStep: coarseSpacing, color: coarseColor, radius: 1.65 });
}

function drawGridLayer(ctx: CanvasRenderingContext2D, frame: FrameView, layer: GridLayerStyle): void {
  const stepPx = layer.worldStep * frame.zoom;
  if (stepPx < 10) return;
  const offX = (((-frame.originX * frame.zoom) % stepPx) + stepPx) % stepPx;
  const offY = (((-frame.originY * frame.zoom) % stepPx) + stepPx) % stepPx;
  ctx.fillStyle = layer.color;
  for (let x = offX; x < frame.viewportW; x += stepPx) {
    for (let y = offY; y < frame.viewportH; y += stepPx) {
      ctx.beginPath();
      ctx.arc(x, y, layer.radius, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawRects(ctx: CanvasRenderingContext2D, rects: Float32Array, zoom: number): void {
  for (let i = 0; i + RECT_FLOATS_PER_INSTANCE <= rects.length; i += RECT_FLOATS_PER_INSTANCE) {
    const sx = f32(rects, i) * zoom;
    const sy = f32(rects, i + 1) * zoom;
    const sw = f32(rects, i + 2) * zoom;
    const sh = f32(rects, i + 3) * zoom;
    const r = f32(rects, i + 4);
    const g = f32(rects, i + 5);
    const b = f32(rects, i + 6);
    const a = f32(rects, i + 7, 1);
    const radius = Math.min(f32(rects, i + 8, 12) * zoom, Math.min(sw, sh) * 0.5);

    ctx.fillStyle = rgbaCss(r, g, b, a);
    ctx.strokeStyle = rgbaCss(
      Math.min(1, r * 1.4 + 0.12),
      Math.min(1, g * 1.4 + 0.12),
      Math.min(1, b * 1.4 + 0.12),
      0.85,
    );
    ctx.lineWidth = Math.max(1, 1.5 * Math.min(zoom, 1.5));
    ctx.beginPath();
    ctx.roundRect(sx, sy, sw, sh, radius);
    ctx.fill();
    ctx.stroke();
  }
}

function drawInkRange(ctx: CanvasRenderingContext2D, segs: Float32Array, range: InkDrawRange): void {
  ctx.lineCap = "round";
  const end = Math.min(segs.length, (range.startSeg + range.segCount) * INK_FLOATS_PER_SEGMENT);
  for (let i = range.startSeg * INK_FLOATS_PER_SEGMENT; i + INK_FLOATS_PER_SEGMENT <= end; i += 12) {
    const x0 = f32(segs, i) * range.zoom;
    const y0 = f32(segs, i + 1) * range.zoom;
    const x1 = f32(segs, i + 2) * range.zoom;
    const y1 = f32(segs, i + 3) * range.zoom;
    const r = f32(segs, i + 4);
    const g = f32(segs, i + 5);
    const b = f32(segs, i + 6);
    const a = f32(segs, i + 7, 1);
    const radius = Math.max((f32(segs, i + 8, 2) + f32(segs, i + 9, 2)) * 0.5 * range.zoom, 0.6);

    ctx.strokeStyle = rgbaCss(r, g, b, a);
    ctx.lineWidth = radius * 2;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }
}

function drawReticle(ctx: CanvasRenderingContext2D, frame: FrameView): void {
  const ret = frame.reticle;
  if (!ret) return;
  const contrast = frame.isDark ? "rgba(240, 240, 240, 0.85)" : "rgba(32, 32, 32, 0.85)";
  if (ret.kind === "pen") {
    const r = Math.max(ret.radius, 1.75);
    ctx.beginPath();
    ctx.arc(ret.x, ret.y, r, 0, Math.PI * 2);
    ctx.fillStyle = rgbaCss(ret.r, ret.g, ret.b, 0.92);
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = contrast;
    ctx.stroke();
    return;
  }
  const r = Math.max(ret.radius, 4);
  ctx.beginPath();
  ctx.arc(ret.x, ret.y, r, 0, Math.PI * 2);
  ctx.fillStyle = frame.isDark ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.05)";
  ctx.fill();
  ctx.lineWidth = 1.5;
  ctx.strokeStyle = contrast;
  ctx.stroke();
}

interface ScratchSurface {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
}

function compositeIsolatedBatch(
  target: CanvasRenderingContext2D,
  scratch: ScratchSurface,
  frame: FrameView,
  batchOffset: number,
): void {
  const b = frame.inkBatches;
  const startSeg = Math.round(f32(b, batchOffset));
  const segCount = Math.round(f32(b, batchOffset + 1));
  const opacity = f32(b, batchOffset + 2, 1);
  const minX = f32(b, batchOffset + 3);
  const minY = f32(b, batchOffset + 4);
  const bw = f32(b, batchOffset + 5, frame.viewportW) - minX;
  const bh = f32(b, batchOffset + 6, frame.viewportH) - minY;
  if (bw <= 0 || bh <= 0) return;

  const px0 = Math.floor(minX * frame.dpr);
  const py0 = Math.floor(minY * frame.dpr);
  const pw = Math.min(scratch.canvas.width - px0, Math.ceil(bw * frame.dpr) + 2);
  const ph = Math.min(scratch.canvas.height - py0, Math.ceil(bh * frame.dpr) + 2);
  scratch.ctx.setTransform(1, 0, 0, 1, 0, 0);
  scratch.ctx.clearRect(px0, py0, pw, ph);
  scratch.ctx.setTransform(frame.dpr, 0, 0, frame.dpr, 0, 0);
  drawInkRange(scratch.ctx, frame.inkSegments, { startSeg, segCount, zoom: frame.zoom });

  target.save();
  target.globalAlpha = opacity;
  target.drawImage(scratch.canvas, px0, py0, pw, ph, px0 / frame.dpr, py0 / frame.dpr, pw / frame.dpr, ph / frame.dpr);
  target.restore();
}

/** Fallback 2D renderer consuming the exact same Rust `Float32Array` buffers and ink batches as WebGPU. */
export function createCanvas2dRenderer(canvas: HTMLCanvasElement): SurfaceRenderer {
  const ctx = canvas.getContext("2d");
  let scratch: ScratchSurface | null = null;

  function ensureScratch(pixelW: number, pixelH: number): ScratchSurface | null {
    if (!scratch) {
      const c = document.createElement("canvas");
      const sctx = c.getContext("2d");
      if (!sctx) return null;
      scratch = { canvas: c, ctx: sctx };
    }
    if (scratch.canvas.width !== pixelW || scratch.canvas.height !== pixelH) {
      scratch.canvas.width = pixelW;
      scratch.canvas.height = pixelH;
    }
    return scratch;
  }

  function drawInkBatches(target: CanvasRenderingContext2D, frame: FrameView, pixelW: number, pixelH: number): void {
    const batches = frame.inkBatches;
    for (let i = 0; i + INK_FLOATS_PER_BATCH <= batches.length; i += INK_FLOATS_PER_BATCH) {
      const startSeg = Math.round(f32(batches, i));
      const segCount = Math.round(f32(batches, i + 1));
      const opacity = f32(batches, i + 2, 1);
      if (segCount <= 0) continue;
      if (opacity >= 0.999) {
        drawInkRange(target, frame.inkSegments, { startSeg, segCount, zoom: frame.zoom });
        continue;
      }
      const surf = ensureScratch(pixelW, pixelH);
      if (surf) compositeIsolatedBatch(target, surf, frame, i);
    }
  }

  return {
    backend: "fallback",
    render(frame: FrameView): void {
      if (!ctx) return;
      const pixelW = Math.max(1, Math.round(frame.viewportW * frame.dpr));
      const pixelH = Math.max(1, Math.round(frame.viewportH * frame.dpr));
      if (canvas.width !== pixelW || canvas.height !== pixelH) {
        canvas.width = pixelW;
        canvas.height = pixelH;
      }
      ctx.setTransform(frame.dpr, 0, 0, frame.dpr, 0, 0);
      ctx.fillStyle = frame.isDark ? "oklch(0.165 0 0)" : "oklch(0.985 0 0)";
      ctx.fillRect(0, 0, frame.viewportW, frame.viewportH);
      drawMultiScaleGrid(ctx, frame);
      drawRects(ctx, frame.rects, frame.zoom);
      drawInkBatches(ctx, frame, pixelW, pixelH);
      drawReticle(ctx, frame);
    },
    dispose(): void {
      scratch = null;
    },
  };
}
