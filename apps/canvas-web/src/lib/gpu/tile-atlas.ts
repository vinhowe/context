import { TILE_COMPOSITE_WGSL } from "./shaders.ts";
import type { FrameView, TileBakeFrameView } from "./types.ts";
import { beginColorPass, createPipeline, type FrameUniformBuffers, writeFrameUniforms } from "./webgpu-helpers.ts";
import {
  type GpuBufferLike,
  type GpuCommandEncoderLike,
  type GpuDeviceLike,
  type GpuPassLike,
  type GpuPipelineLike,
  type GpuTextureLike,
  TEX_USAGE_COPY_DST,
  TEX_USAGE_COPY_SRC,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_STORAGE,
} from "./webgpu-types.ts";

export const TILE_POOL_CAPACITY_WEBGPU = 64;
export const TILE_PX = 512;
export const TILE_QUAD_FLOATS = 12;

const INITIAL_QUAD_BUFFER_BYTES = 4096;

/**
 * Fixed-capacity WebGPU `texture_2d_array` tile pool + single-draw-call premultiplied compositor
 * for the Rust-planned Sparse Quadtree Tile Pyramid.
 *
 * The `512 × 512 × capacity` texture array is allocated lazily on the first tile bake so sparse
 * boards pay zero VRAM overhead.
 */
export class TileAtlasPool {
  private readonly device: GpuDeviceLike;
  private readonly uniformBuf: GpuBufferLike;
  readonly capacity: number;
  private format: string;
  private pipeline: GpuPipelineLike;
  private readonly sampler: unknown;
  private quadBuf: GpuBufferLike;
  private arrayTexture: GpuTextureLike | null = null;
  private arrayView: unknown = null;
  private downsampleScratch: GpuTextureLike | null = null;
  private downsampleScratchViewCache: unknown = null;
  private layerViews: unknown[] = [];
  private layerHasHdr: boolean[] = [];
  private bindGroup: unknown = null;
  private quadCount = 0;

  constructor(device: GpuDeviceLike, format: string, uniformBuf: GpuBufferLike, capacity = TILE_POOL_CAPACITY_WEBGPU) {
    this.device = device;
    this.format = format;
    this.uniformBuf = uniformBuf;
    this.capacity = Math.max(1, capacity);
    this.pipeline = this.makePipeline(format);
    this.sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    this.quadBuf = device.createBuffer({
      size: INITIAL_QUAD_BUFFER_BYTES,
      usage: USAGE_STORAGE | USAGE_COPY_DST,
    });
  }

  get isAllocated(): boolean {
    return this.arrayTexture !== null;
  }

  get hasAnyHdr(): boolean {
    return this.layerHasHdr.some(Boolean);
  }

  /** Record whether `layer` contains any HDR/wide-gamut imagery after baking it. */
  setLayerHasHdr(layer: number, hasHdr: boolean): void {
    const clamped = Math.max(0, Math.min(this.capacity - 1, Math.trunc(layer)));
    this.layerHasHdr[clamped] = hasHdr;
  }

  /** True if any tile quad in `quads` composites a layer containing HDR imagery. */
  hasVisibleHdr(quads: Float32Array | undefined): boolean {
    if (!quads || quads.length < TILE_QUAD_FLOATS || !this.arrayTexture) return false;
    for (let i = 8; i < quads.length; i += TILE_QUAD_FLOATS) {
      const layer = Math.trunc(quads[i] ?? -1);
      if (layer >= 0 && this.layerHasHdr[layer]) return true;
    }
    return false;
  }

  /** Lazily allocate the `512 × 512 × capacity` texture array and return a 2D view for `layer`. */
  layerView(layer: number): unknown {
    this.ensureArrayTexture();
    const clamped = Math.max(0, Math.min(this.capacity - 1, Math.trunc(layer)));
    let view = this.layerViews[clamped];
    if (!view && this.arrayTexture) {
      view = this.arrayTexture.createView({
        dimension: "2d",
        baseArrayLayer: clamped,
        arrayLayerCount: 1,
      });
      this.layerViews[clamped] = view;
    }
    return view;
  }

  /**
   * Bake `layer` via a 2×2 GPU downsample of up to 4 cached child layers (`quads`), rendering
   * through a lazily-allocated `512 × 512` scratch target and copying into `arrayTexture[layer]`.
   * Returns whether any sampled child layer contains HDR imagery.
   */
  bakeDownsample(bake: TileBakeFrameView, uniforms: FrameUniformBuffers, surfaceMode: number): boolean {
    const quads = bake.tileCompositeQuads;
    if (!quads?.length) return false;
    const scratchView = this.downsampleScratchView();
    writeFrameUniforms(this.device, uniforms, tileBakeAsFrameView(bake), surfaceMode);
    this.prepare(quads);
    const hasHdr = this.hasVisibleHdr(quads);
    this.setLayerHasHdr(bake.layer, hasHdr);
    const encoder = this.device.createCommandEncoder();
    const pass = beginColorPass(encoder, scratchView, "clear", true);
    this.encodeComposite(pass);
    pass.end();
    this.copyDownsampleScratchToLayer(encoder, bake.layer);
    this.device.queue.submit([encoder.finish()]);
    return hasHdr;
  }

  /** Lazily allocate a `512 × 512` scratch render target for hazard-free 2×2 child-layer downsampling. */
  downsampleScratchView(): unknown {
    this.ensureArrayTexture();
    if (!this.downsampleScratch) {
      this.downsampleScratch = this.device.createTexture({
        size: [TILE_PX, TILE_PX],
        format: this.format,
        usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_COPY_SRC,
      });
      this.downsampleScratchViewCache = this.downsampleScratch.createView();
    }
    return this.downsampleScratchViewCache;
  }

  /** Copy the freshly downsampled `512 × 512` scratch texture into `arrayTexture[layer]`. */
  copyDownsampleScratchToLayer(encoder: GpuCommandEncoderLike, layer: number): void {
    if (!this.downsampleScratch || !this.arrayTexture) return;
    const clamped = Math.max(0, Math.min(this.capacity - 1, Math.trunc(layer)));
    encoder.copyTextureToTexture?.(
      { texture: this.downsampleScratch },
      { texture: this.arrayTexture, origin: { x: 0, y: 0, z: clamped } },
      [TILE_PX, TILE_PX, 1],
    );
  }

  /** Upload visible tile composite quads for the upcoming main render pass. */
  prepare(quads: Float32Array | undefined): void {
    if (!quads || quads.length < TILE_QUAD_FLOATS || !this.arrayTexture) {
      this.quadCount = 0;
      return;
    }
    const count = Math.floor(quads.length / TILE_QUAD_FLOATS);
    const byteLength = count * TILE_QUAD_FLOATS * 4;
    if (byteLength > this.quadBuf.size) {
      let next = this.quadBuf.size;
      while (next < byteLength) next *= 2;
      this.quadBuf.destroy();
      this.quadBuf = this.device.createBuffer({ size: next, usage: USAGE_STORAGE | USAGE_COPY_DST });
      this.bindGroup = this.makeBindGroup();
    }
    const uploadSlice = quads.length === count * TILE_QUAD_FLOATS ? quads : quads.subarray(0, count * TILE_QUAD_FLOATS);
    this.device.queue.writeBuffer(this.quadBuf, 0, uploadSlice);
    this.quadCount = count;
  }

  /** Composite all visible cached tile quads onto the main pass in a single instanced draw call. */
  encodeComposite(pass: GpuPassLike): void {
    if (this.quadCount <= 0 || !this.bindGroup) return;
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.bindGroup);
    pass.draw(6, this.quadCount);
  }

  /** Rebuild pipeline & reset backing array when swapchain pixel format switches (e.g. SDR <-> HDR). */
  setTargetFormat(format: string): void {
    if (this.format === format) return;
    this.format = format;
    this.pipeline = this.makePipeline(format);
    this.releaseArrayTexture();
    this.quadCount = 0;
  }

  estimatedGpuBytes(): number {
    const bpp = this.format === "rgba16float" ? 8 : 4;
    const arrayBytes = this.arrayTexture ? TILE_PX * TILE_PX * this.capacity * bpp : 0;
    const scratchBytes = this.downsampleScratch ? TILE_PX * TILE_PX * 4 * bpp : 0;
    return arrayBytes + scratchBytes + this.quadBuf.size;
  }

  dispose(): void {
    this.releaseArrayTexture();
    this.quadBuf.destroy();
    this.quadCount = 0;
  }

  private ensureArrayTexture(): void {
    if (this.arrayTexture) return;
    this.arrayTexture = this.device.createTexture({
      size: [TILE_PX, TILE_PX, this.capacity],
      format: this.format,
      usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST,
    });
    this.arrayView = this.arrayTexture.createView({
      dimension: "2d-array",
      baseArrayLayer: 0,
      arrayLayerCount: this.capacity,
    });
    this.layerViews = new Array<unknown>(this.capacity);
    this.layerHasHdr = new Array<boolean>(this.capacity).fill(false);
    this.bindGroup = this.makeBindGroup();
  }

  private releaseArrayTexture(): void {
    this.downsampleScratch?.destroy();
    this.downsampleScratch = null;
    this.downsampleScratchViewCache = null;
    this.arrayTexture?.destroy();
    this.arrayTexture = null;
    this.arrayView = null;
    this.layerViews = [];
    this.layerHasHdr = [];
    this.bindGroup = null;
  }

  private makePipeline(format: string): GpuPipelineLike {
    return createPipeline(
      this.device,
      { code: TILE_COMPOSITE_WGSL, vs: "tile_composite_vs", fs: "tile_composite_fs" },
      format,
      "premult",
    );
  }

  private makeBindGroup(): unknown {
    if (!this.arrayView) return null;
    return this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.quadBuf } },
        { binding: 2, resource: this.arrayView },
        { binding: 3, resource: this.sampler },
      ],
    });
  }
}

/** Convert a `TileBakeFrameView` into a `FrameView` suitable for reusing the main WebGPU draw passes. */
export function tileBakeAsFrameView(bake: TileBakeFrameView): FrameView {
  return {
    originX: bake.originX,
    originY: bake.originY,
    zoom: bake.zoom,
    viewportW: bake.viewportW,
    viewportH: bake.viewportH,
    dpr: bake.dpr,
    isDark: bake.isDark,
    anchorOffsetRelX: 0,
    anchorOffsetRelY: 0,
    staticEpoch: undefined,
    staticRectFloats: 0,
    staticInkFloats: 0,
    staticGlyphFloats: 0,
    staticImageQuadFloats: 0,
    rects: bake.rects,
    inkSegments: bake.inkSegments,
    drawOps: bake.drawOps,
    glyphs: bake.glyphs,
    slugCurves: bake.slugCurves,
    slugBands: bake.slugBands,
    slugEpoch: bake.slugEpoch,
    imageQuads: bake.imageQuads,
    imageAssets: bake.imageAssets,
    imageAssetsEpoch: bake.imageAssetsEpoch,
    reticle: null,
  };
}
