import type { ImageAssetDescriptor } from "../wasm/types.ts";
import type { DrawableCanvasLike } from "./html-in-canvas.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import type { LiveDrawableSchedulerClock } from "./live-drawable-scheduler.ts";
import type { FrameView } from "./types.ts";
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
  readonly withCompute?: boolean;
  readonly withLost?: boolean;
  readonly mapReadBuffer?: ArrayBuffer;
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
  readonly computeDispatches: number;
  readonly submits: number;
  readonly destroyedBuffers: number;
  readonly destroyedResources: number;
  readonly deviceDestroyed: number;
  readonly unmappedCount: number;
  readonly lastStorageQuads: Uint32Array | null;
  readonly lastFloatWrite: Float32Array | null;
  readonly finishMap: () => void;
  readonly triggerLost: (info: { reason?: string; message?: string }) => void;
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

export function makeWidgetHtmlDesc(
  nodeId: string,
  overrides: Partial<ImageAssetDescriptor> = {},
): ImageAssetDescriptor {
  const w = overrides.world_width ?? 280;
  const h = overrides.world_height ?? 180;
  return {
    texture_id: 7,
    kind: "widget_html",
    node_id: nodeId,
    world_width: w,
    world_height: h,
    target_px_w: w * 2,
    target_px_h: h * 2,
    ...overrides,
  };
}

export function makeFakeTexture(w = 64, h = 64, onDestroy?: () => void): GpuTextureLike {
  return {
    width: w,
    height: h,
    createView: () => ({}),
    destroy: () => {
      onDestroy?.();
    },
  };
}

export function makeFakeBitmap(w: number, h: number, counter?: { closed: number }): ImageBitmap {
  return {
    width: w,
    height: h,
    close: () => {
      if (counter) counter.closed += 1;
    },
  };
}

export function makeDrawableCanvasHarness(
  opts: {
    mode?: "captureElementImage" | "getElementImageDefaultSize";
    width?: number;
    height?: number;
  } = {},
) {
  const listeners = new Map<string, ((ev: Event) => void)[]>();
  const width = opts.width ?? 320;
  const height = opts.height ?? 240;
  let paintRequests = 0;
  const base = {
    content: "fallback",
    setAttribute: () => undefined,
    addEventListener(type: string, fn: (ev: Event) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), fn]);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    requestPaint() {
      paintRequests += 1;
    },
    ...(opts.mode === "getElementImageDefaultSize"
      ? { getElementImageDefaultSize: () => ({ width, height }) }
      : {
          captureElementImage: () => ({ width, height, close: () => undefined }),
          clearElementGeometry: () => undefined,
        }),
  };
  return {
    canvas: base as unknown as DrawableCanvasLike,
    getPaintRequests: () => paintRequests,
    dispatchPaint: (changedElements?: Element[]) => {
      const ev = { type: "paint", ...(changedElements !== undefined ? { changedElements } : {}) } as unknown as Event;
      for (const fn of listeners.get("paint") ?? []) fn(ev);
    },
  };
}

export function makeVirtualClock() {
  let now = 0;
  let nextTimerId = 1;
  let nextRafId = 1;
  const timers = new Map<number, { at: number; cb: () => void }>();
  const rafs = new Map<number, () => void>();

  const clock: LiveDrawableSchedulerClock = {
    requestFrame(cb) {
      const id = nextRafId++;
      rafs.set(id, cb);
      return id;
    },
    cancelFrame(id) {
      rafs.delete(id);
    },
    setTimer(cb, ms) {
      const id = nextTimerId++;
      timers.set(id, { at: now + ms, cb });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer(id) {
      timers.delete(id as unknown as number);
    },
    now() {
      return now;
    },
  };

  function advanceMs(deltaMs: number): void {
    const target = now + deltaMs;
    for (let step = 0; step < 1000; step += 1) {
      let soonestId: number | null = null;
      let soonestAt = target + 1;
      for (const [id, t] of timers) {
        if (t.at <= target && t.at < soonestAt) {
          soonestAt = t.at;
          soonestId = id;
        }
      }
      if (soonestId === null) break;
      const entry = timers.get(soonestId);
      timers.delete(soonestId);
      if (!entry) continue;
      now = entry.at;
      entry.cb();
    }
    now = target;
  }

  function flushFrames(): number {
    const pending = [...rafs.entries()];
    rafs.clear();
    for (const [, cb] of pending) cb();
    return pending.length;
  }

  return { clock, advanceMs, flushFrames, pendingTimers: () => timers.size, pendingFrames: () => rafs.size };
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
  let computeDispatches = 0;
  let submits = 0;
  let destroyedBuffers = 0;
  let destroyedResources = 0;
  let deviceDestroyed = 0;
  let unmappedCount = 0;
  let storageBufferRef: GpuBufferLike | null = null;
  let lastStorageQuads: Uint32Array | null = null;
  let lastFloatWrite: Float32Array | null = null;
  let resolveMap: (() => void) | null = null;
  let resolveLost: ((info: { reason?: string; message?: string }) => void) | null = null;
  const lostPromise = opts.withLost
    ? new Promise<{ reason?: string; message?: string }>((r) => {
        resolveLost = r;
      })
    : undefined;

  const makeBuffer = (size: number, trackInList: boolean): FakeGpuBuffer => {
    const buf: FakeGpuBuffer = {
      id: nextBufId++,
      size,
      destroyed: false,
      ...(opts.mapReadBuffer
        ? {
            mapAsync: () =>
              new Promise<void>((resolve) => {
                resolveMap = resolve;
              }),
            getMappedRange: () => opts.mapReadBuffer as ArrayBuffer,
            unmap: () => {
              unmappedCount += 1;
            },
          }
        : {}),
      destroy() {
        this.destroyed = true;
        destroyedBuffers += 1;
        destroyedResources += 1;
      },
    };
    if (trackInList) buffers.push(buf);
    return buf;
  };

  const uniformBuf = makeBuffer(opts.uniformSize ?? 32, false);
  const pipeline: GpuPipelineLike = { getBindGroupLayout: (idx) => ({ groupLayout: idx }) };

  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: opts.maxTextureDimension2D ?? 4096 },
    ...(lostPromise ? { lost: lostPromise } : {}),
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
        if (data instanceof Float32Array) {
          lastFloatWrite = new Float32Array(data);
        }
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
    ...(opts.withCompute
      ? {
          createComputePipeline: () => ({
            id: ++pipelinesCreated,
            getBindGroupLayout: (idx: number) => ({ groupLayout: idx }),
          }),
        }
      : {}),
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
          destroyedResources += 1;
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
      ...(opts.withCompute
        ? {
            beginComputePass: () => ({
              setPipeline: () => undefined,
              setBindGroup: () => undefined,
              dispatchWorkgroups: () => {
                computeDispatches += 1;
              },
              end: () => undefined,
            }),
          }
        : {}),
      copyBufferToBuffer: () => undefined,
      copyTextureToTexture: (_src, dst, size) => {
        textureCopies.push({ dstZ: dst.origin?.z, size });
      },
      finish: () => ({}),
    }),
    destroy: () => {
      deviceDestroyed += 1;
    },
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
    get computeDispatches() {
      return computeDispatches;
    },
    get submits() {
      return submits;
    },
    get destroyedBuffers() {
      return destroyedBuffers;
    },
    get destroyedResources() {
      return destroyedResources;
    },
    get deviceDestroyed() {
      return deviceDestroyed;
    },
    get unmappedCount() {
      return unmappedCount;
    },
    get lastStorageQuads() {
      return lastStorageQuads;
    },
    get lastFloatWrite() {
      return lastFloatWrite;
    },
    finishMap: () => resolveMap?.(),
    triggerLost: (info) => resolveLost?.(info),
    recordPass: () => createFakePass(),
  };
}
