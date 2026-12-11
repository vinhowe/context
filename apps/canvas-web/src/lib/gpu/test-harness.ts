import type { FrameView } from "./types.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

export interface FakeGpuBuffer extends GpuBufferLike {
  readonly id: number;
  destroyed: boolean;
}

export interface FakeGpuTexture extends GpuTextureLike {
  readonly id: number;
  readonly size: [number, number] | [number, number, number];
  readonly format: string;
  readonly usage: number;
  readonly mipLevelCount?: number | undefined;
  destroyed: boolean;
  readonly viewDescs: unknown[];
}

export interface FakeBufferWrite {
  readonly buffer: GpuBufferLike;
  readonly offset: number;
  readonly byteLength: number;
  readonly length: number;
  readonly firstFloat: number;
  readonly firstU32: number;
}

export interface FakeTextureWrite {
  readonly texture: GpuTextureLike;
  readonly bytesPerRow: number;
  readonly size: [number, number];
}

export interface FakeExternalCopy {
  readonly source: unknown;
  readonly texture: GpuTextureLike;
  readonly format: string;
  readonly colorSpace?: string | undefined;
  readonly premult?: boolean | undefined;
  readonly size: [number, number];
}

export interface FakeTextureCopy {
  readonly dstZ: number | undefined;
  readonly size: [number, number, number];
}

export interface FakeElementDraw {
  readonly source: unknown;
  readonly texture: GpuTextureLike;
}

export interface FakeDrawCall {
  readonly bindGroup0: unknown;
  readonly bindGroup1: unknown;
  readonly vertexCount: number;
  readonly instanceCount: number;
  readonly firstInstance: number;
}

export interface FakeGpuDeviceOptions {
  readonly maxTextureDimension2D?: number;
  readonly uniformSize?: number;
  readonly withDrawElement?: boolean;
}

export interface FakeGpuHarness {
  readonly device: GpuDeviceLike;
  readonly uniformBuf: FakeGpuBuffer;
  readonly pipeline: GpuPipelineLike;
  readonly buffers: FakeGpuBuffer[];
  readonly textures: FakeGpuTexture[];
  readonly writes: FakeBufferWrite[];
  readonly textureWrites: FakeTextureWrite[];
  readonly copies: FakeExternalCopy[];
  readonly textureCopies: FakeTextureCopy[];
  readonly elementDraws: FakeElementDraw[];
  readonly samplerConfigs: {
    magFilter: string;
    minFilter: string;
    mipmapFilter?: string | undefined;
    addressModeU?: string;
    addressModeV?: string;
  }[];
  readonly bindGroups: unknown[];
  readonly draws: FakeDrawCall[];
  readonly pipelinesCreated: number;
  readonly shaderModulesCreated: number;
  readonly submits: number;
  readonly destroyedBuffers: number;
  readonly lastStorageQuads: Uint32Array | null;
  readonly recordPass: () => { pass: GpuPassLike; draws: FakeDrawCall[] };
}

export async function flushMicrotasks(ticks = 8): Promise<void> {
  for (let i = 0; i < ticks; i++) await Promise.resolve();
}

export function packU23(val: number): number {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = val & 0x007f_ffff;
  return new Float32Array(buf)[0] ?? 0;
}

export function makeImageQuadArray(
  entries: readonly (number | { readonly texId: number; readonly flags?: number })[],
): Float32Array {
  const out = new Float32Array(entries.length * IMAGE_FLOATS_PER_QUAD);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const texId = typeof entry === "number" ? entry : entry.texId;
    const flags = typeof entry === "number" ? 0 : (entry.flags ?? 0);
    const base = i * IMAGE_FLOATS_PER_QUAD;
    out[base + 2] = 100;
    out[base + 3] = 80;
    out[base + 6] = 1;
    out[base + 7] = 1;
    out[base + 10] = packU23(flags);
    out[base + 11] = packU23(texId);
    out[base + 15] = 1;
  }
  return out;
}

export function makeTestFrame(overrides: Partial<FrameView> = {}): FrameView {
  const empty = new Float32Array(0);
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 800,
    viewportH: 600,
    dpr: 1,
    isDark: false,
    rects: empty,
    inkSegments: empty,
    drawOps: empty,
    glyphs: empty,
    slugCurves: empty,
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads: empty,
    imageAssets: [],
    imageAssetsEpoch: 0n,
    reticle: null,
    ...overrides,
  };
}

export function createFakePass(draws: FakeDrawCall[] = []): { pass: GpuPassLike; draws: FakeDrawCall[] } {
  let currentBg0: unknown = null;
  let currentBg1: unknown = null;
  const pass: GpuPassLike = {
    setPipeline: () => undefined,
    setBindGroup: (idx, group) => {
      if (idx === 0) currentBg0 = group;
      if (idx === 1) currentBg1 = group;
    },
    draw: (vertexCount, instanceCount = 1, _firstVertex = 0, firstInstance = 0) => {
      draws.push({ bindGroup0: currentBg0, bindGroup1: currentBg1, vertexCount, instanceCount, firstInstance });
    },
    end: () => undefined,
  };
  return { pass, draws };
}

export function createFakeGpuDevice(opts: FakeGpuDeviceOptions = {}): FakeGpuHarness {
  const buffers: FakeGpuBuffer[] = [];
  const textures: FakeGpuTexture[] = [];
  const writes: FakeBufferWrite[] = [];
  const textureWrites: FakeTextureWrite[] = [];
  const copies: FakeExternalCopy[] = [];
  const textureCopies: FakeTextureCopy[] = [];
  const elementDraws: FakeElementDraw[] = [];
  const samplerConfigs: FakeGpuHarness["samplerConfigs"] = [];
  const bindGroups: unknown[] = [];
  const draws: FakeDrawCall[] = [];
  const formatByTex = new WeakMap<object, string>();

  let nextBufId = 1;
  let nextTexId = 1;
  let pipelinesCreated = 0;
  let shaderModulesCreated = 0;
  let submits = 0;
  let destroyedBuffers = 0;
  let storageBufferRef: GpuBufferLike | null = null;
  let lastStorageQuads: Uint32Array | null = null;

  const makeBuffer = (size: number, trackInList: boolean): FakeGpuBuffer => {
    const buf: FakeGpuBuffer = {
      id: nextBufId++,
      size,
      destroyed: false,
      destroy() {
        this.destroyed = true;
        destroyedBuffers += 1;
      },
    };
    if (trackInList) buffers.push(buf);
    return buf;
  };

  const uniformBuf = makeBuffer(opts.uniformSize ?? 32, false);
  const pipeline: GpuPipelineLike = { getBindGroupLayout: (idx) => ({ groupLayout: idx }) };

  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: opts.maxTextureDimension2D ?? 4096 },
    queue: {
      writeBuffer: (buffer, offset, data) => {
        const f32 = ArrayBuffer.isView(data)
          ? new Float32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Float32Array(data);
        const u32 = ArrayBuffer.isView(data)
          ? new Uint32Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 4))
          : new Uint32Array(data);
        writes.push({
          buffer,
          offset,
          byteLength: data.byteLength,
          length: data instanceof Uint32Array ? data.length : f32.length,
          firstFloat: f32[0] ?? 0,
          firstU32: u32[0] ?? 0,
        });
        if (buffer === storageBufferRef && data instanceof Float32Array) {
          lastStorageQuads = new Uint32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        }
      },
      writeTexture: (dest, _data, layout, size) => {
        textureWrites.push({ texture: dest.texture, bytesPerRow: layout.bytesPerRow, size });
      },
      copyExternalImageToTexture: (src, dest, size) => {
        copies.push({
          source: src.source,
          texture: dest.texture,
          format: formatByTex.get(dest.texture) ?? "unknown",
          colorSpace: dest.colorSpace,
          premult: dest.premultipliedAlpha,
          size,
        });
      },
      ...(opts.withDrawElement
        ? {
            drawElementImageToTexture: (src, dest) => {
              elementDraws.push({ source: src.source, texture: dest.texture });
            },
          }
        : {}),
      submit: () => {
        submits += 1;
      },
    },
    createShaderModule: () => ({ id: ++shaderModulesCreated }),
    createRenderPipeline: () => ({ id: ++pipelinesCreated, getBindGroupLayout: (idx) => ({ groupLayout: idx }) }),
    createBuffer: ({ size }) => {
      const buf = makeBuffer(size, true);
      storageBufferRef = buf;
      return buf;
    },
    createTexture: (desc) => {
      const id = nextTexId++;
      const viewDescs: unknown[] = [];
      const tex: FakeGpuTexture = {
        id,
        width: desc.size[0],
        height: desc.size[1],
        size: [...desc.size],
        format: desc.format,
        usage: desc.usage,
        mipLevelCount: desc.mipLevelCount,
        destroyed: false,
        viewDescs,
        createView(viewDesc) {
          viewDescs.push(viewDesc);
          return { texViewId: id, tex, desc: viewDesc };
        },
        destroy() {
          this.destroyed = true;
        },
      };
      textures.push(tex);
      formatByTex.set(tex, desc.format);
      return tex;
    },
    createSampler: (desc) => {
      samplerConfigs.push(desc);
      return { sampler: true };
    },
    createBindGroup: (desc) => {
      bindGroups.push(desc);
      return desc;
    },
    createCommandEncoder: () => ({
      beginRenderPass: () => createFakePass(draws).pass,
      copyTextureToTexture: (_src, dst, size) => {
        textureCopies.push({ dstZ: dst.origin?.z, size });
      },
      finish: () => ({}),
    }),
    destroy: () => undefined,
  };

  return {
    device,
    uniformBuf,
    pipeline,
    buffers,
    textures,
    writes,
    textureWrites,
    copies,
    textureCopies,
    elementDraws,
    samplerConfigs,
    bindGroups,
    draws,
    get pipelinesCreated() {
      return pipelinesCreated;
    },
    get shaderModulesCreated() {
      return shaderModulesCreated;
    },
    get submits() {
      return submits;
    },
    get destroyedBuffers() {
      return destroyedBuffers;
    },
    get lastStorageQuads() {
      return lastStorageQuads;
    },
    recordPass: () => createFakePass(),
  };
}
