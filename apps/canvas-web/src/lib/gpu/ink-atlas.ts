import type { PassTimestampWrites } from "./gpu-pass-profiler.ts";
import {
  ATLAS_TILE_OFFSCREEN,
  ATLAS_TILE_OVERFLOW,
  type AtlasPackResult,
  collectTranslucentInkOps,
  MAX_ATLAS_DIM,
  packStrokeAtlas,
  type TranslucentInkOp,
} from "./ink-atlas-pack.ts";
import { COMPOSITE_WGSL, INK_ATLAS_WGSL } from "./shaders.ts";
import type { FrameView } from "./types.ts";
import { createPipeline } from "./webgpu-helpers.ts";
import {
  type GpuBufferLike,
  type GpuCommandEncoderLike,
  type GpuDeviceLike,
  type GpuPassLike,
  type GpuPipelineLike,
  type GpuTextureLike,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_STORAGE,
} from "./webgpu-types.ts";

export {
  ATLAS_TILE_OFFSCREEN,
  ATLAS_TILE_OVERFLOW,
  type AtlasPackResult,
  collectTranslucentInkOps,
  packStrokeAtlas,
  type TranslucentInkOp,
};

const TILE_FLOATS = 8;
const COMP_FLOATS = 12;

function growFloatBuf(cur: Float32Array<ArrayBuffer>, minLen: number): Float32Array<ArrayBuffer> {
  if (cur.length >= minLen) return cur;
  let next = Math.max(cur.length, 64);
  while (next < minLen) next *= 2;
  return new Float32Array(next);
}

/**
 * Single pre-pass translucent ink atlas: renders all visible translucent ink strokes and connectors
 * into disjoint shelf-packed tiles before `main` begins, then composites each stroke inline inside
 * the unbroken `main` pass with zero swapchain `loadOp: "load"` reloads.
 */
export class TranslucentStrokeAtlas {
  private readonly device: GpuDeviceLike;
  private format: string;
  private readonly uniformBuf: GpuBufferLike;
  private readonly maxAtlasDim: number;
  private atlasPipeline: GpuPipelineLike;
  private compositePipeline: GpuPipelineLike;
  private readonly sampler: unknown;
  private tileBuf: GpuBufferLike;
  private compBuf: GpuBufferLike;
  private tileScratch = new Float32Array(TILE_FLOATS * 32);
  private compScratch = new Float32Array(COMP_FLOATS * 32);
  private atlasTexture: GpuTextureLike | null = null;
  private atlasView: unknown = null;
  private atlasDim = 0;
  private atlasBindGroup: unknown = null;
  private compositeBindGroup: unknown = null;
  private boundInkBuf: GpuBufferLike | null = null;
  private packed: AtlasPackResult = { atlasDim: 0, tiles: [], compToTile: [], hasOverflow: false };

  constructor(device: GpuDeviceLike, format: string, uniformBuf: GpuBufferLike) {
    this.device = device;
    this.format = format;
    this.uniformBuf = uniformBuf;
    const hwMax = device.limits?.maxTextureDimension2D ?? MAX_ATLAS_DIM;
    this.maxAtlasDim = Math.min(MAX_ATLAS_DIM, hwMax);
    this.atlasPipeline = createPipeline(
      device,
      { code: INK_ATLAS_WGSL, vs: "ink_atlas_vs", fs: "ink_atlas_fs" },
      format,
      "straight",
    );
    this.compositePipeline = createPipeline(
      device,
      { code: COMPOSITE_WGSL, vs: "composite_vs", fs: "composite_fs" },
      format,
      "premult",
    );
    this.sampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });
    this.tileBuf = device.createBuffer({ size: this.tileScratch.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
    this.compBuf = device.createBuffer({ size: this.compScratch.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
  }

  setTargetFormat(format: string): void {
    if (this.format === format) return;
    this.format = format;
    this.atlasPipeline = createPipeline(
      this.device,
      { code: INK_ATLAS_WGSL, vs: "ink_atlas_vs", fs: "ink_atlas_fs" },
      format,
      "straight",
    );
    this.compositePipeline = createPipeline(
      this.device,
      { code: COMPOSITE_WGSL, vs: "composite_vs", fs: "composite_fs" },
      format,
      "premult",
    );
    this.atlasTexture?.destroy();
    this.atlasTexture = null;
    this.atlasView = null;
    this.atlasDim = 0;
    this.atlasBindGroup = null;
    this.compositeBindGroup = null;
  }

  get hasOverflow(): boolean {
    return this.packed.hasOverflow;
  }

  tileIndexFor(compIdx: number): number {
    return this.packed.compToTile[compIdx] ?? ATLAS_TILE_OVERFLOW;
  }

  prepare(frame: FrameView, inkBuf: GpuBufferLike): void {
    const ops = collectTranslucentInkOps(frame.drawOps);
    if (ops.length === 0) {
      this.packed = { atlasDim: this.atlasDim, tiles: [], compToTile: [], hasOverflow: false };
      return;
    }
    const result = packStrokeAtlas(
      ops,
      {
        w: Math.max(1, frame.viewportW),
        h: Math.max(1, frame.viewportH),
        dpr: Math.max(1, frame.dpr),
        zoom: frame.zoom,
        anchorOffsetRelX: frame.anchorOffsetRelX,
        anchorOffsetRelY: frame.anchorOffsetRelY,
      },
      this.maxAtlasDim,
    );
    this.packed = result;
    if (result.tiles.length === 0) return;

    this.ensureAtlasTexture(result.atlasDim);
    this.uploadTileAndCompositeBuffers(result, frame.viewportW, frame.viewportH);
    this.ensureBindGroups(inkBuf);
  }

  encodePrePass(encoder: GpuCommandEncoderLike, passWrites?: (label: string) => PassTimestampWrites | undefined): void {
    const tiles = this.packed.tiles;
    if (tiles.length === 0 || !this.atlasView || !this.atlasBindGroup) return;
    const ts = passWrites?.("atlas");
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        { view: this.atlasView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } },
      ],
      ...(ts ? { timestampWrites: ts } : {}),
    });
    pass.setPipeline(this.atlasPipeline);
    pass.setBindGroup(0, this.atlasBindGroup);
    for (const t of tiles) {
      pass.setScissorRect?.(t.atlasX, t.atlasY, t.tileW, t.tileH);
      pass.draw(6, t.count, t.tileIdx * 6, t.start);
    }
    pass.end();
  }

  encodeInlineComposite(pass: GpuPassLike, firstTileIdx: number, count = 1): void {
    if (!this.compositeBindGroup || count <= 0) return;
    pass.setPipeline(this.compositePipeline);
    pass.setBindGroup(0, this.compositeBindGroup);
    pass.draw(6, count, 0, firstTileIdx);
  }

  /** Fast-path encoder for an entire ink run when all translucent strokes fit inside the atlas. */
  encodeFastInkRun(
    pass: GpuPassLike,
    items: readonly { start: number; count: number; opacity: number; compIdx: number }[],
    ink: { inkPipeline: GpuPipelineLike; inkBindGroup: unknown },
  ): GpuPassLike {
    let inkBound = false;
    let i = 0;
    while (i < items.length) {
      const op = items[i];
      if (!op) break;
      if (op.opacity >= 0.999) {
        if (!inkBound) {
          pass.setPipeline(ink.inkPipeline);
          pass.setBindGroup(0, ink.inkBindGroup);
          inkBound = true;
        }
        pass.draw(6, op.count, 0, op.start);
        i++;
        continue;
      }
      const firstTile = this.tileIndexFor(op.compIdx);
      i++;
      if (firstTile < 0) continue;
      let runLen = 1;
      while (i < items.length) {
        const next = items[i];
        if (!next || next.opacity >= 0.999 || this.tileIndexFor(next.compIdx) !== firstTile + runLen) break;
        runLen++;
        i++;
      }
      this.encodeInlineComposite(pass, firstTile, runLen);
      inkBound = false;
    }
    return pass;
  }

  estimatedGpuBytes(): number {
    const bpp = this.format === "rgba16float" ? 8 : 4;
    const atlasBytes = this.atlasTexture ? this.atlasDim * this.atlasDim * bpp : 0;
    return atlasBytes + this.tileBuf.size + this.compBuf.size;
  }

  dispose(): void {
    this.tileBuf.destroy();
    this.compBuf.destroy();
    this.atlasTexture?.destroy();
    this.atlasTexture = null;
    this.atlasView = null;
  }

  private ensureAtlasTexture(dim: number): void {
    if (this.atlasTexture && this.atlasDim >= dim) return;
    this.atlasTexture?.destroy();
    this.atlasDim = dim;
    this.atlasTexture = this.device.createTexture({
      size: [dim, dim],
      format: this.format,
      usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_SAMPLED,
    });
    this.atlasView = this.atlasTexture.createView();
    this.compositeBindGroup = null;
  }

  private uploadTileAndCompositeBuffers(res: AtlasPackResult, viewportW: number, viewportH: number): void {
    const count = res.tiles.length;
    const invAtlas = 1 / this.atlasDim;
    const nextTile = growFloatBuf(this.tileScratch, count * TILE_FLOATS);
    if (nextTile !== this.tileScratch) {
      this.tileScratch = nextTile;
      this.tileBuf.destroy();
      this.tileBuf = this.device.createBuffer({ size: nextTile.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
      this.atlasBindGroup = null;
    }
    const nextComp = growFloatBuf(this.compScratch, count * COMP_FLOATS);
    if (nextComp !== this.compScratch) {
      this.compScratch = nextComp;
      this.compBuf.destroy();
      this.compBuf = this.device.createBuffer({ size: nextComp.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
      this.compositeBindGroup = null;
    }
    for (const t of res.tiles) {
      const to = t.tileIdx * TILE_FLOATS;
      const u0 = t.atlasX * invAtlas;
      const v0 = t.atlasY * invAtlas;
      const us = t.tileW * invAtlas;
      const vs = t.tileH * invAtlas;
      this.tileScratch.set(
        [t.minX, t.minY, 1 / Math.max(1e-4, t.maxX - t.minX), 1 / Math.max(1e-4, t.maxY - t.minY), u0, v0, us, vs],
        to,
      );
      const co = t.tileIdx * COMP_FLOATS;
      this.compScratch.set(
        [t.minX, t.minY, t.maxX, t.maxY, u0, v0, u0 + us, v0 + vs, viewportW, viewportH, t.opacity, 0],
        co,
      );
    }
    this.device.queue.writeBuffer(this.tileBuf, 0, this.tileScratch.subarray(0, count * TILE_FLOATS));
    this.device.queue.writeBuffer(this.compBuf, 0, this.compScratch.subarray(0, count * COMP_FLOATS));
  }

  private ensureBindGroups(inkBuf: GpuBufferLike): void {
    if (!this.atlasBindGroup || this.boundInkBuf !== inkBuf) {
      this.boundInkBuf = inkBuf;
      this.atlasBindGroup = this.device.createBindGroup({
        layout: this.atlasPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.uniformBuf } },
          { binding: 1, resource: { buffer: inkBuf } },
          { binding: 2, resource: { buffer: this.tileBuf } },
        ],
      });
    }
    if (!this.compositeBindGroup && this.atlasView) {
      this.compositeBindGroup = this.device.createBindGroup({
        layout: this.compositePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.compBuf } },
          { binding: 1, resource: this.atlasView },
          { binding: 2, resource: this.sampler },
        ],
      });
    }
  }
}
