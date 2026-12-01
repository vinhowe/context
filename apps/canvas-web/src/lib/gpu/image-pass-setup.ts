import { type DrawableCanvasLike, HtmlInCanvasPool, supportsHtmlInCanvas } from "./html-in-canvas.ts";
import { decodeDataUrlBlob, makeImageTextureBindGroup } from "./image-assets.ts";
import { IMAGE_WGSL } from "./image-shader.ts";
import { createPipeline, DynamicStorageBuffer, TEX_USAGE_COPY_DST, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface ImagePassGpuResources {
  pipeline: GpuPipelineLike;
  quadStore: DynamicStorageBuffer;
  sampler: unknown;
  fallbackTexture: GpuTextureLike;
  fallbackBindGroup: unknown;
  htmlInCanvas: HtmlInCanvasPool | null;
}

/** Create `ImagePass` WebGPU pipeline, linear sampler, 1x1 fallback texture, and optional HTML-in-Canvas pool. */
export function createImagePassGpuResources(opts: {
  device: GpuDeviceLike;
  format: string;
  uniformBuf: GpuBufferLike;
  maxDim: number;
  canvas?: HTMLCanvasElement | undefined;
}): ImagePassGpuResources {
  const { device, format, uniformBuf, maxDim, canvas } = opts;
  const pipeline = createPipeline(device, IMAGE_WGSL, format, "premult");
  const quadStore = new DynamicStorageBuffer(device, pipeline, uniformBuf);
  const sampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const fallbackTexture = device.createTexture({
    size: [1, 1],
    format: "rgba8unorm",
    usage: TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST,
  });
  device.queue.writeTexture({ texture: fallbackTexture }, new Uint8Array([0, 0, 0, 0]), { bytesPerRow: 4 }, [1, 1]);
  const fallbackBindGroup = makeImageTextureBindGroup(device, pipeline, sampler, fallbackTexture);
  const htmlInCanvas =
    canvas && supportsHtmlInCanvas(canvas, device)
      ? new HtmlInCanvasPool({
          canvas: canvas as DrawableCanvasLike,
          device,
          pipeline,
          sampler,
          maxDim,
        })
      : null;
  return { pipeline, quadStore, sampler, fallbackTexture, fallbackBindGroup, htmlInCanvas };
}

/** Decode a safe widget snapshot data URL into an `ImageBitmap`, returning `null` on invalid or failed decode. */
export async function decodeWidgetSnapshotBitmap(
  dataUrl: string,
  createBitmapImpl: ((blob: Blob) => Promise<ImageBitmap>) | null,
): Promise<ImageBitmap | null> {
  const blob = decodeDataUrlBlob(dataUrl);
  if (!blob || !createBitmapImpl) return null;
  try {
    return await createBitmapImpl(blob);
  } catch {
    return null;
  }
}

/** Batch contiguous `DRAW_OP_IMAGE` quad instances sharing the same texture bind group. */
export function encodeImageQuadRuns(
  pass: GpuPassLike,
  range: { start: number; end: number },
  quadBindGroups: readonly unknown[],
  fallbackBindGroup: unknown,
): void {
  let idx = range.start;
  while (idx < range.end) {
    const group = quadBindGroups[idx] ?? fallbackBindGroup;
    let runEnd = idx + 1;
    while (runEnd < range.end && (quadBindGroups[runEnd] ?? fallbackBindGroup) === group) runEnd++;
    pass.setBindGroup(1, group);
    pass.draw(6, runEnd - idx, 0, idx);
    idx = runEnd;
  }
}
