import type { CicpColorInfo, GainMapMetadata } from "../media/gain-map.ts";
import { CICP_HDR_WGSL, GAINMAP_HDR_WGSL } from "./hdr-reconstruct-shaders.ts";
import { computeMipLevelCount, type GpuMipmapGenerator } from "./mipmap.ts";
import {
  createPipeline,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_UNIFORM,
} from "./webgpu-helpers.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export { CICP_HDR_WGSL, GAINMAP_HDR_WGSL };

/** Compute ISO 21496-1 gain-map interpolation weight `W` for a target linear display headroom. */
export function computeGainMapWeight(meta: GainMapMetadata, targetHeadroom: number): number {
  const log2H = Math.log2(Math.max(1, targetHeadroom));
  const lo = Math.min(meta.baseHeadroom, meta.alternateHeadroom);
  const hi = Math.max(meta.baseHeadroom, meta.alternateHeadroom);
  const span = hi - lo;
  if (span <= 1e-5) return 0;
  const f = Math.max(0, Math.min(1, (log2H - lo) / span));
  return meta.baseRenditionIsHdr ? f - 1 : f;
}

const GAINMAP_UNIFORM_BYTES = 96;
const CICP_UNIFORM_BYTES = 16;

/** Lazy WebGPU fullscreen pass reconstructing gain-map JPEGs and PQ/HLG images into premultiplied `rgba16float` extendedSRGB. */
export class HdrReconstructor {
  private readonly device: GpuDeviceLike;
  private readonly sampler: unknown;
  private readonly mipmapGen: GpuMipmapGenerator | null;
  private gainMapPipeline: GpuPipelineLike | null = null;
  private cicpPipeline: GpuPipelineLike | null = null;
  private gainMapBuf: GpuBufferLike | null = null;
  private cicpBuf: GpuBufferLike | null = null;

  constructor(device: GpuDeviceLike, mipmapGen: GpuMipmapGenerator | null = null) {
    this.device = device;
    this.mipmapGen = mipmapGen;
    this.sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
  }

  reconstructGainMap(opts: {
    baseTex: GpuTextureLike;
    gainTex: GpuTextureLike;
    width: number;
    height: number;
    meta: GainMapMetadata;
    targetHeadroom: number;
  }): GpuTextureLike {
    const pipeline = (this.gainMapPipeline ??= createPipeline(this.device, GAINMAP_HDR_WGSL, "rgba16float", "none"));
    const uniformBuf = (this.gainMapBuf ??= this.device.createBuffer({
      size: GAINMAP_UNIFORM_BYTES,
      usage: USAGE_UNIFORM | USAGE_COPY_DST,
    }));
    const { meta, targetHeadroom } = opts;
    const baseOff = meta.baseRenditionIsHdr ? meta.offsetHdr : meta.offsetSdr;
    const altOff = meta.baseRenditionIsHdr ? meta.offsetSdr : meta.offsetHdr;
    const w = computeGainMapWeight(meta, targetHeadroom);
    const data = new Float32Array([
      ...meta.gainMapMin,
      0,
      ...meta.gainMapMax,
      0,
      1 / Math.max(1e-4, meta.gamma[0]),
      1 / Math.max(1e-4, meta.gamma[1]),
      1 / Math.max(1e-4, meta.gamma[2]),
      0,
      ...baseOff,
      0,
      ...altOff,
      0,
      Math.max(1, targetHeadroom),
      w,
      meta.gainOrientation ?? 1,
      0,
    ]);
    this.device.queue.writeBuffer(uniformBuf, 0, data);

    const bindGroup = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: opts.baseTex.createView() },
        { binding: 2, resource: opts.gainTex.createView() },
        { binding: 3, resource: this.sampler },
      ],
    });
    return this.runFullscreenPass(pipeline, bindGroup, opts.width, opts.height);
  }

  reconstructCicp(opts: {
    rawTex: GpuTextureLike;
    width: number;
    height: number;
    cicp: CicpColorInfo;
    targetHeadroom: number;
  }): GpuTextureLike {
    const pipeline = (this.cicpPipeline ??= createPipeline(this.device, CICP_HDR_WGSL, "rgba16float", "none"));
    const uniformBuf = (this.cicpBuf ??= this.device.createBuffer({
      size: CICP_UNIFORM_BYTES,
      usage: USAGE_UNIFORM | USAGE_COPY_DST,
    }));
    const data = new Float32Array([
      Math.max(1, opts.targetHeadroom),
      opts.cicp.transfer,
      opts.cicp.primaries,
      opts.cicp.fullRange ? 1 : 0,
    ]);
    this.device.queue.writeBuffer(uniformBuf, 0, data);

    const bindGroup = this.device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuf } },
        { binding: 1, resource: opts.rawTex.createView() },
        { binding: 2, resource: this.sampler },
      ],
    });
    return this.runFullscreenPass(pipeline, bindGroup, opts.width, opts.height);
  }

  dispose(): void {
    this.gainMapBuf?.destroy();
    this.cicpBuf?.destroy();
    this.gainMapBuf = null;
    this.cicpBuf = null;
  }

  private runFullscreenPass(
    pipeline: GpuPipelineLike,
    bindGroup: unknown,
    width: number,
    height: number,
  ): GpuTextureLike {
    const mipLevelCount = this.mipmapGen ? computeMipLevelCount(width, height) : 1;
    const outTex = this.device.createTexture({
      size: [width, height],
      format: "rgba16float",
      usage: TEX_USAGE_SAMPLED | TEX_USAGE_RENDER_TARGET,
      ...(mipLevelCount > 1 ? { mipLevelCount } : {}),
    });
    const dstView = mipLevelCount > 1 ? outTex.createView({ baseMipLevel: 0, mipLevelCount: 1 }) : outTex.createView();
    const encoder = this.device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: dstView, loadOp: "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    this.device.queue.submit([encoder.finish()]);
    this.mipmapGen?.generate(outTex, "rgba16float", mipLevelCount);
    return outTex;
  }
}
