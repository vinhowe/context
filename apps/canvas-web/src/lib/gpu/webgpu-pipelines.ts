import {
  ensureStagingBuffers,
  type ImageTextureCache,
  makeImageTextureBindGroup,
  type ResolvedSlot,
  type StagingBuffers,
} from "./image-assets.ts";
import type { ImagePassGpuResources } from "./image-pass-setup.ts";
import {
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
  IMAGE_WGSL,
} from "./image-shader.ts";
import { remapQuadUvsForSlice } from "./live-drawable-slice.ts";
import {
  createPipeline,
  type FrameUniformBuffers,
  USAGE_COPY_DST as HELPER_COPY_DST,
  USAGE_UNIFORM,
} from "./webgpu-helpers.ts";
import type { GpuDeviceLike, GpuPipelineLike } from "./webgpu-types.ts";

export interface CorePipelines {
  uniforms: FrameUniformBuffers;
  gridPipeline: GpuPipelineLike;
  rectPipeline: GpuPipelineLike;
  inkPipeline: GpuPipelineLike;
  reticlePipeline: GpuPipelineLike;
  gridBindGroup: unknown;
  reticleBindGroup: unknown;
}

const MAX_BACKING_DIM = 4096;
const MAX_BACKING_PIXELS = 4096 * 2304; // 9.44 MP (> native 4K 3840x2160, caps 20.4 MP oversampled HiDPI)

/** Compute WebGPU canvas backing pixel dimensions capped cleanly above 4K to avoid 20MP+ oversampling stalls. */
export function computeCanvasBackingSize(
  viewportW: number,
  viewportH: number,
  dpr: number,
): { pixelW: number; pixelH: number; effectiveDpr: number } {
  const safeW = Math.max(1, viewportW);
  const safeH = Math.max(1, viewportH);
  const safeDpr = Math.max(1, dpr);
  const rawW = safeW * safeDpr;
  const rawH = safeH * safeDpr;
  let scale = 1;
  const maxEdge = Math.max(rawW, rawH);
  if (maxEdge > MAX_BACKING_DIM) scale = Math.min(scale, MAX_BACKING_DIM / maxEdge);
  const area = rawW * rawH * scale * scale;
  if (area > MAX_BACKING_PIXELS) scale *= Math.sqrt(MAX_BACKING_PIXELS / area);
  const pixelW = Math.max(1, Math.round(rawW * scale));
  const pixelH = Math.max(1, Math.round(rawH * scale));
  return { pixelW, pixelH, effectiveDpr: pixelW / safeW };
}

/** Resize a WebGPU canvas backing store only when its physical pixel dimensions actually change. */
export function syncCanvasPixelSize(canvas: HTMLCanvasElement, pixelW: number, pixelH: number): void {
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
  }
}

/** Allocate camera/reticle uniforms and core WebGPU pipelines for `WebGpuSurfaceRenderer`. */
export function createCorePipelines(
  device: GpuDeviceLike,
  format: string,
  shaders: { grid: string; rect: string; ink: string; reticle: string },
): CorePipelines {
  const uniformBuf = device.createBuffer({ size: 48, usage: USAGE_UNIFORM | HELPER_COPY_DST });
  const reticleBuf = device.createBuffer({ size: 32, usage: USAGE_UNIFORM | HELPER_COPY_DST });
  const core: CorePipelines = {
    uniforms: { uniformBuf, reticleBuf, uniformScratch: new Float32Array(12), reticleScratch: new Float32Array(8) },
    gridPipeline: createPipeline(device, { code: shaders.grid, vs: "grid_vs", fs: "grid_fs" }, format, "none"),
    rectPipeline: createPipeline(device, { code: shaders.rect, vs: "rect_vs", fs: "rect_fs" }, format, "straight"),
    inkPipeline: createPipeline(device, { code: shaders.ink, vs: "ink_vs", fs: "ink_fs" }, format, "straight"),
    reticlePipeline: createPipeline(
      device,
      { code: shaders.reticle, vs: "reticle_vs", fs: "reticle_fs" },
      format,
      "straight",
    ),
    gridBindGroup: null,
    reticleBindGroup: null,
  };
  rebindCoreBindGroups(device, core);
  return core;
}

/** Rebuild core WebGPU pipelines for a new swapchain target format while reusing uniform buffers. */
function rebindCorePipelines(
  device: GpuDeviceLike,
  core: CorePipelines,
  format: string,
  shaders: { grid: string; rect: string; ink: string; reticle: string },
): void {
  core.gridPipeline = createPipeline(device, { code: shaders.grid, vs: "grid_vs", fs: "grid_fs" }, format, "none");
  core.rectPipeline = createPipeline(device, { code: shaders.rect, vs: "rect_vs", fs: "rect_fs" }, format, "straight");
  core.inkPipeline = createPipeline(device, { code: shaders.ink, vs: "ink_vs", fs: "ink_fs" }, format, "straight");
  core.reticlePipeline = createPipeline(
    device,
    { code: shaders.reticle, vs: "reticle_vs", fs: "reticle_fs" },
    format,
    "straight",
  );
  rebindCoreBindGroups(device, core);
}

function rebindCoreBindGroups(device: GpuDeviceLike, core: CorePipelines): void {
  const { uniformBuf, reticleBuf } = core.uniforms;
  core.gridBindGroup = device.createBindGroup({
    layout: core.gridPipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: uniformBuf } }],
  });
  core.reticleBindGroup = device.createBindGroup({
    layout: core.reticlePipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: uniformBuf } },
      { binding: 1, resource: { buffer: reticleBuf } },
    ],
  });
}

/** Rebuild `ImagePass` pipeline & rebind all cached texture bind groups for a new swapchain format. */
export function rebindImagePassFormat(
  device: GpuDeviceLike,
  gpu: ImagePassGpuResources,
  cache: ImageTextureCache,
  format: string,
): void {
  const pipeline = createPipeline(device, { code: IMAGE_WGSL, vs: "image_vs", fs: "image_fs" }, format, "premult");
  gpu.pipeline = pipeline;
  gpu.quadStore.rebindPipeline(pipeline);
  gpu.fallbackBindGroup = makeImageTextureBindGroup(device, pipeline, gpu.sampler, gpu.fallbackTexture);
  cache.rebindAll(device, pipeline, gpu.sampler);
  gpu.htmlInCanvas?.rebindPipeline(pipeline);
  gpu.liveFrames.rebindPipeline(pipeline);
}

function applySlotToStagingQuad(staging: StagingBuffers, base: number, origFlags: number, slot: ResolvedSlot): void {
  staging.u32[base + 10] = (origFlags & ~0x3) | (slot.state & 0x3);
  if (slot.state === IMAGE_STATE_TEXTURE && slot.uvRect) {
    const remapped = remapQuadUvsForSlice(slot.uvRect);
    staging.f32[base + 4] = remapped.uMin;
    staging.f32[base + 5] = remapped.vMin;
    staging.f32[base + 6] = remapped.uMax;
    staging.f32[base + 7] = remapped.vMax;
  }
}

/** Collect the set of non-zero 23-bit `texture_id`s actually referenced by visible `imageQuads`. */
export function collectQuadTextureIds(quads: Float32Array, quadCount: number, out: Set<number>): void {
  out.clear();
  if (quadCount <= 0) return;
  const u32 = new Uint32Array(quads.buffer, quads.byteOffset, quadCount * IMAGE_FLOATS_PER_QUAD);
  for (let q = 0; q < quadCount; q++) {
    const texId = (u32[q * IMAGE_FLOATS_PER_QUAD + 11] ?? 0) & 0x007f_ffff;
    if (texId > 0) out.add(texId);
  }
}

/** Populate staging quad buffers, per-quad bind groups, and visible HDR count for `ImagePass.prepare`. */
export function prepareImageQuadSlots(args: {
  quads: Float32Array;
  quadCount: number;
  staging: StagingBuffers;
  slotByTexId: ReadonlyMap<number, ResolvedSlot>;
  fallbackBindGroup: unknown;
  quadBindGroups: unknown[];
}): { staging: StagingBuffers; visibleHdrCount: number; neededFloats: number } {
  const neededFloats = args.quadCount * IMAGE_FLOATS_PER_QUAD;
  const staging = ensureStagingBuffers(args.staging, neededFloats);
  staging.f32.set(args.quads.subarray(0, neededFloats), 0);
  let visibleHdrCount = 0;
  for (let q = 0; q < args.quadCount; q++) {
    const base = q * IMAGE_FLOATS_PER_QUAD;
    const texId = (staging.u32[base + 11] ?? 0) & 0x007f_ffff;
    const origFlags = staging.u32[base + 10] ?? 0;
    const slot: ResolvedSlot =
      texId === 0
        ? { state: origFlags & 0x3 || IMAGE_STATE_CORRUPT, bindGroup: args.fallbackBindGroup }
        : (args.slotByTexId.get(texId) ?? { state: IMAGE_STATE_MISSING, bindGroup: args.fallbackBindGroup });
    if (slot.isHdr) visibleHdrCount += 1;
    applySlotToStagingQuad(staging, base, origFlags, slot);
    args.quadBindGroups[q] = slot.state === IMAGE_STATE_TEXTURE ? slot.bindGroup : args.fallbackBindGroup;
  }
  return { staging, visibleHdrCount, neededFloats };
}

/** Destroy all GPU resources owned by `ImagePass`. */
export function disposeImagePassGpu(gpu: ImagePassGpuResources): void {
  gpu.quadStore.destroy();
  gpu.fallbackTexture.destroy();
  gpu.htmlInCanvas?.dispose();
  gpu.htmlInCanvas = null;
  gpu.liveFrames.dispose();
  gpu.hdrReconstructor?.dispose();
}

/** Rebind all renderer sub-passes to a new swapchain target format after HDR promotion/demotion. */
export function rebindRendererTargetFormat(
  device: GpuDeviceLike,
  format: string,
  shaders: { grid: string; rect: string; ink: string; reticle: string },
  passes: {
    core: CorePipelines;
    rectStore: { rebindPipeline: (p: GpuPipelineLike) => void };
    inkStore: { rebindPipeline: (p: GpuPipelineLike) => void };
    strokeAtlas: { setTargetFormat: (f: string) => void };
    compositePass: { setTargetFormat: (f: string) => void };
    slugPass: { setTargetFormat: (f: string) => void };
    imagePass: { setTargetFormat: (f: string) => void };
    tileAtlas?: { setTargetFormat: (f: string) => void } | undefined;
  },
): void {
  rebindCorePipelines(device, passes.core, format, shaders);
  passes.rectStore.rebindPipeline(passes.core.rectPipeline);
  passes.inkStore.rebindPipeline(passes.core.inkPipeline);
  passes.strokeAtlas.setTargetFormat(format);
  passes.compositePass.setTargetFormat(format);
  passes.slugPass.setTargetFormat(format);
  passes.imagePass.setTargetFormat(format);
  passes.tileAtlas?.setTargetFormat(format);
}

/** Destroy all WebGPU pass & buffer resources owned by `WebGpuSurfaceRenderer`. */
export function disposeRendererPasses(
  device: GpuDeviceLike,
  passes: {
    core: CorePipelines;
    rectStore: { destroy: () => void };
    inkStore: { destroy: () => void };
    strokeAtlas: { dispose: () => void };
    compositePass: { dispose: () => void };
    imagePass: { dispose: () => void };
    slugPass: { dispose: () => void };
    tileAtlas?: { dispose: () => void } | undefined;
    passProfiler: { dispose: () => void };
  },
): void {
  passes.core.uniforms.uniformBuf.destroy();
  passes.core.uniforms.reticleBuf.destroy();
  passes.rectStore.destroy();
  passes.inkStore.destroy();
  passes.strokeAtlas.dispose();
  passes.compositePass.dispose();
  passes.imagePass.dispose();
  passes.slugPass.dispose();
  passes.tileAtlas?.dispose();
  passes.passProfiler.dispose();
  device.destroy();
}
