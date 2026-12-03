export interface GpuRuntime {
  requestAdapter: () => Promise<GpuAdapterLike | null>;
  getPreferredCanvasFormat: () => string;
}

interface GpuAdapterLike {
  readonly features?: { has?: (feature: string) => boolean };
  requestDevice: (desc?: { requiredFeatures?: string[] }) => Promise<GpuDeviceLike>;
}

export interface GpuQuerySetLike {
  destroy: () => void;
}

export interface GpuBufferLike {
  readonly size: number;
  mapAsync?: (mode: number, offset?: number, size?: number) => Promise<void>;
  getMappedRange?: (offset?: number, size?: number) => ArrayBuffer;
  unmap?: () => void;
  destroy: () => void;
}

export interface GpuTextureLike {
  readonly width: number;
  readonly height: number;
  createView: (desc?: { baseMipLevel?: number; mipLevelCount?: number }) => unknown;
  destroy: () => void;
}

export interface GpuDeviceLike {
  readonly features?: { has?: (feature: string) => boolean };
  readonly limits?: {
    readonly maxTextureDimension2D?: number;
  };
  readonly lost?: Promise<{ reason?: string; message?: string }>;
  addEventListener?: (type: string, listener: (ev: { error?: { message?: string } }) => void) => void;
  queue: {
    writeBuffer: (buffer: GpuBufferLike, offset: number, data: ArrayBufferView | ArrayBuffer) => void;
    writeTexture: (
      dest: { texture: GpuTextureLike },
      data: ArrayBufferView | ArrayBuffer,
      dataLayout: { bytesPerRow: number; rowsPerImage?: number },
      size: [number, number],
    ) => void;
    copyExternalImageToTexture: (
      source: { source: ImageBitmap | HTMLImageElement | VideoFrame },
      dest: { texture: GpuTextureLike; premultipliedAlpha?: boolean; colorSpace?: "srgb" | "display-p3" },
      copySize: [number, number],
    ) => void;
    drawElementImageToTexture?: (
      source: { source: HTMLElement | { readonly width: number; readonly height: number } },
      dest: { texture: GpuTextureLike },
    ) => void;
    submit: (commands: unknown[]) => void;
    onSubmittedWorkDone?: () => Promise<void>;
  };
  createShaderModule: (desc: { code: string }) => unknown;
  createRenderPipeline: (desc: unknown) => GpuPipelineLike;
  createComputePipeline?: (desc: unknown) => GpuPipelineLike;
  createBuffer: (desc: { size: number; usage: number }) => GpuBufferLike;
  createTexture: (desc: {
    size: [number, number];
    format: string;
    usage: number;
    mipLevelCount?: number | undefined;
  }) => GpuTextureLike;
  createSampler: (desc: {
    magFilter: string;
    minFilter: string;
    mipmapFilter?: string | undefined;
    addressModeU?: string;
    addressModeV?: string;
  }) => unknown;
  createBindGroup: (desc: unknown) => unknown;
  createQuerySet?: (desc: { type: "timestamp"; count: number }) => GpuQuerySetLike;
  createCommandEncoder: () => GpuCommandEncoderLike;
  destroy: () => void;
}

export interface GpuPipelineLike {
  getBindGroupLayout: (index: number) => unknown;
}

export interface GpuPassLike {
  setPipeline: (pipeline: GpuPipelineLike) => void;
  setBindGroup: (index: number, group: unknown) => void;
  setScissorRect?: (x: number, y: number, w: number, h: number) => void;
  draw: (vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number) => void;
  end: () => void;
}

interface GpuComputePassLike {
  setPipeline: (pipeline: GpuPipelineLike) => void;
  setBindGroup: (index: number, group: unknown) => void;
  dispatchWorkgroups: (x: number, y?: number, z?: number) => void;
  end: () => void;
}

export interface GpuCommandEncoderLike {
  beginRenderPass: (desc: unknown) => GpuPassLike;
  beginComputePass?: () => GpuComputePassLike;
  resolveQuerySet?: (...args: [GpuQuerySetLike, number, number, GpuBufferLike, number]) => void;
  copyBufferToBuffer?: (...args: [GpuBufferLike, number, GpuBufferLike, number, number]) => void;
  copyTextureToBuffer?: (
    source: { texture: GpuTextureLike },
    dest: { buffer: GpuBufferLike; bytesPerRow: number; rowsPerImage?: number },
    copySize: [number, number],
  ) => void;
  finish: () => unknown;
}

export interface GpuCanvasConfigureDesc {
  device: GpuDeviceLike;
  format: string;
  alphaMode: string;
  colorSpace?: "srgb" | "display-p3" | undefined;
  toneMapping?: { mode: "standard" | "extended" } | undefined;
}

export interface GpuCanvasContextLike {
  configure: (desc: GpuCanvasConfigureDesc) => void;
  getCurrentTexture: () => { createView: () => unknown };
}
