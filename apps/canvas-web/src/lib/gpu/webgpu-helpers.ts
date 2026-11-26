import type { GpuBufferLike, GpuDeviceLike, GpuPipelineLike } from "./webgpu-types";

export const USAGE_UNIFORM = 0x0040;
export const USAGE_STORAGE = 0x0080;
export const USAGE_COPY_DST = 0x0008;
export const TEX_USAGE_SAMPLED = 0x0004;
export const TEX_USAGE_RENDER_TARGET = 0x0010;

const STRAIGHT_BLEND = {
  color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
};

const PREMULT_BLEND = {
  color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
};

type BlendKind = "none" | "straight" | "premult";

export function createPipeline(device: GpuDeviceLike, code: string, format: string, blend: BlendKind): GpuPipelineLike {
  const module = device.createShaderModule({ code });
  const blendState = blend === "straight" ? STRAIGHT_BLEND : blend === "premult" ? PREMULT_BLEND : undefined;
  return device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: "vs_main" },
    fragment: {
      module,
      entryPoint: "fs_main",
      targets: [{ format, ...(blendState ? { blend: blendState } : {}) }],
    },
    primitive: { topology: "triangle-list" },
  });
}

export class DynamicStorageBuffer {
  buffer: GpuBufferLike;
  bindGroup: unknown;

  constructor(
    private device: GpuDeviceLike,
    private pipeline: GpuPipelineLike,
    private uniformBuf: GpuBufferLike,
    initialBytes = 4096,
  ) {
    this.buffer = this.alloc(initialBytes);
    this.bindGroup = this.makeBindGroup();
  }

  upload(data: Float32Array): void {
    if (data.byteLength === 0) return;
    if (data.byteLength > this.buffer.size) {
      let next = this.buffer.size;
      while (next < data.byteLength) next *= 2;
      this.buffer.destroy();
      this.buffer = this.alloc(next);
      this.bindGroup = this.makeBindGroup();
    }
    this.device.queue.writeBuffer(this.buffer, 0, data);
  }

  destroy(): void {
    this.buffer.destroy();
  }

  private alloc(size: number): GpuBufferLike {
    return this.device.createBuffer({ size, usage: USAGE_STORAGE | USAGE_COPY_DST });
  }

  private makeBindGroup(): unknown {
    return this.device.createBindGroup({
      layout: this.pipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.uniformBuf } },
        { binding: 1, resource: { buffer: this.buffer } },
      ],
    });
  }
}
