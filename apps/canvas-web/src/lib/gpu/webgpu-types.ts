export interface GpuRuntime {
  requestAdapter: () => Promise<GpuAdapterLike | null>;
  getPreferredCanvasFormat: () => string;
}

interface GpuAdapterLike {
  requestDevice: () => Promise<GpuDeviceLike>;
}

export interface GpuBufferLike {
  readonly size: number;
  destroy: () => void;
}

export interface GpuTextureLike {
  readonly width: number;
  readonly height: number;
  createView: () => unknown;
  destroy: () => void;
}

export interface GpuDeviceLike {
  queue: {
    writeBuffer: (buffer: GpuBufferLike, offset: number, data: ArrayBufferView | ArrayBuffer) => void;
    submit: (commands: unknown[]) => void;
  };
  createShaderModule: (desc: { code: string }) => unknown;
  createRenderPipeline: (desc: unknown) => GpuPipelineLike;
  createBuffer: (desc: { size: number; usage: number }) => GpuBufferLike;
  createTexture: (desc: { size: [number, number]; format: string; usage: number }) => GpuTextureLike;
  createSampler: (desc: { magFilter: string; minFilter: string }) => unknown;
  createBindGroup: (desc: unknown) => unknown;
  createCommandEncoder: () => GpuCommandEncoderLike;
  destroy: () => void;
}

export interface GpuPipelineLike {
  getBindGroupLayout: (index: number) => unknown;
}

export interface GpuPassLike {
  setPipeline: (pipeline: GpuPipelineLike) => void;
  setBindGroup: (index: number, group: unknown) => void;
  draw: (vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number) => void;
  end: () => void;
}

export interface GpuCommandEncoderLike {
  beginRenderPass: (desc: unknown) => GpuPassLike;
  finish: () => unknown;
}

export interface GpuCanvasContextLike {
  configure: (desc: { device: GpuDeviceLike; format: string; alphaMode: string }) => void;
  getCurrentTexture: () => { createView: () => unknown };
}
