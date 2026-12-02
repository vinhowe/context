import { createPipeline } from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

/**
 * Cap working SDR image texture dimension to 4096px (matching iPad Metal `maxWorkingImageDim`),
 * while zoom-bucketed LOD starts small and HDR `rgba16float` caps at 2048px (`MAX_HDR_IMAGE_DIM`).
 */
export const MAX_MEDIA_IMAGE_DIM = 4096;

const MIPMAP_BLIT_WGSL = /* wgsl */ `
struct VsOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) uv: vec2<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var corners = array<vec2<f32>, 3>(
    vec2<f32>(-1.0, -1.0),
    vec2<f32>(3.0, -1.0),
    vec2<f32>(-1.0, 3.0),
  );
  let ndc = corners[vid];
  var out: VsOut;
  out.pos = vec4<f32>(ndc, 0.0, 1.0);
  out.uv = vec2<f32>(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5);
  return out;
}

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var src_samp: sampler;

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  return textureSample(src_tex, src_samp, in.uv);
}
`;

/** Compute full WebGPU mipmap pyramid level count for a `(width, height)` 2D texture. */
export function computeMipLevelCount(width: number, height: number): number {
  const maxDim = Math.max(1, Math.floor(width), Math.floor(height));
  return Math.floor(Math.log2(maxDim)) + 1;
}

/** Lazy-compiled WebGPU mipmap generator encoding a full downsample chain in one command buffer. */
export class GpuMipmapGenerator {
  private readonly device: GpuDeviceLike;
  private readonly sampler: unknown;
  private readonly pipelines = new Map<string, GpuPipelineLike>();

  constructor(device: GpuDeviceLike) {
    this.device = device;
    this.sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
  }

  generate(texture: GpuTextureLike, format: string, mipLevelCount: number): void {
    if (mipLevelCount <= 1) return;
    let pipeline = this.pipelines.get(format);
    if (!pipeline) {
      pipeline = createPipeline(this.device, MIPMAP_BLIT_WGSL, format, "none");
      this.pipelines.set(format, pipeline);
    }
    const layout = pipeline.getBindGroupLayout(0);
    const encoder = this.device.createCommandEncoder();
    for (let level = 1; level < mipLevelCount; level++) {
      const srcView = texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
      const dstView = texture.createView({ baseMipLevel: level, mipLevelCount: 1 });
      const bindGroup = this.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: srcView },
          { binding: 1, resource: this.sampler },
        ],
      });
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: dstView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(3);
      pass.end();
    }
    this.device.queue.submit([encoder.finish()]);
  }
}

/**
 * Serialize heavy GPU texture uploads to at most one per animation frame in browser environments
 * so bursts of large HDR/media decodes never cause multi-frame hitches.
 */
export function createUploadPacer(
  nowMs: () => number = () => performance.now(),
): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve();
  let lastFinishedMs = -Infinity;
  const yieldFrame = (): Promise<void> => {
    if (typeof globalThis.requestAnimationFrame !== "function") return Promise.resolve();
    if (nowMs() - lastFinishedMs > 12) return Promise.resolve();
    return new Promise((resolve) => {
      globalThis.requestAnimationFrame(() => resolve());
    });
  };
  return <T>(task: () => Promise<T>): Promise<T> => {
    const run = tail.then(async () => {
      await yieldFrame();
      try {
        return await task();
      } finally {
        lastFinishedMs = nowMs();
      }
    });
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}
