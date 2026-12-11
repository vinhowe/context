import type { PassTimestampWrites } from "./gpu-pass-profiler.ts";
import { DRAW_OP_FLOATS, DRAW_OP_INK, type FrameView } from "./types.ts";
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
  USAGE_MAP_READ,
  USAGE_STORAGE,
  USAGE_UNIFORM,
} from "./webgpu-types.ts";

export {
  TEX_USAGE_COPY_DST,
  TEX_USAGE_COPY_SRC,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_MAP_READ,
};

const STRAIGHT_BLEND = {
  color: { srcFactor: "src-alpha", dstFactor: "one-minus-src-alpha", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
};

const PREMULT_BLEND = {
  color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
};

type BlendKind = "none" | "straight" | "premult";

export type ShaderSource = string | { readonly code: string; readonly vs: string; readonly fs: string };

/** Shared fullscreen triangle vertex shader (`vs_main`) outputting clip position and `[0, 1]` UVs. */
export const FULLSCREEN_VS_WGSL = /* wgsl */ `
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
`;

const shaderModuleCache = new WeakMap<GpuDeviceLike, Map<string, unknown>>();
const pipelineCache = new WeakMap<GpuDeviceLike, Map<string, GpuPipelineLike>>();

function getOrCreateCache<V>(root: WeakMap<GpuDeviceLike, Map<string, V>>, device: GpuDeviceLike): Map<string, V> {
  let map = root.get(device);
  if (!map) {
    map = new Map();
    root.set(device, map);
  }
  return map;
}

export function createPipeline(
  device: GpuDeviceLike,
  shader: ShaderSource,
  format: string,
  blend: BlendKind,
): GpuPipelineLike {
  const code = typeof shader === "string" ? shader : shader.code;
  const vs = typeof shader === "string" ? "vs_main" : shader.vs;
  const fs = typeof shader === "string" ? "fs_main" : shader.fs;
  const pipelines = getOrCreateCache(pipelineCache, device);
  const pipeKey = `${format}\0${blend}\0${vs}\0${fs}\0${code}`;
  const cached = pipelines.get(pipeKey);
  if (cached) return cached;

  const modules = getOrCreateCache(shaderModuleCache, device);
  let module = modules.get(code);
  if (!module) {
    module = device.createShaderModule({ code });
    modules.set(code, module);
  }
  const blendState = blend === "straight" ? STRAIGHT_BLEND : blend === "premult" ? PREMULT_BLEND : undefined;
  const pipeline = device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: vs },
    fragment: {
      module,
      entryPoint: fs,
      targets: [{ format, ...(blendState ? { blend: blendState } : {}) }],
    },
    primitive: { topology: "triangle-list" },
  });
  pipelines.set(pipeKey, pipeline);
  return pipeline;
}

export function createBindGroup(
  device: GpuDeviceLike,
  pipeline: GpuPipelineLike,
  resources: readonly unknown[],
  groupIndex = 0,
): unknown {
  return device.createBindGroup({
    layout: pipeline.getBindGroupLayout(groupIndex),
    entries: resources.map((entry, binding) =>
      typeof entry === "object" && entry !== null && "binding" in entry && "resource" in entry
        ? entry
        : { binding, resource: entry },
    ),
  });
}

export function createLinearSampler(device: GpuDeviceLike, opts?: { readonly mipmap?: boolean }): unknown {
  return device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    ...(opts?.mipmap ? { mipmapFilter: "linear" } : {}),
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
}

export function createUniformBuffer(
  device: GpuDeviceLike,
  size: number,
  initialData?: ArrayBufferView | ArrayBuffer,
): GpuBufferLike {
  const buf = device.createBuffer({ size, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  if (initialData) device.queue.writeBuffer(buf, 0, initialData);
  return buf;
}

/** Encode a single-triangle fullscreen render pass clearing `targetView` to transparent black. */
export function encodeFullscreenPass(
  encoder: GpuCommandEncoderLike,
  targetView: unknown,
  pipeline: GpuPipelineLike,
  bindGroup: unknown,
): void {
  const pass = beginColorPass(encoder, targetView, "clear", true);
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
}

/**
 * Power-of-two growable GPU storage buffer supporting full, retained-prefix, and append-only uploads
 * with strictly zero heap allocations on steady-state 120Hz frames.
 */
export class GrowableGpuBuffer {
  buffer: GpuBufferLike;
  private readonly device: GpuDeviceLike;
  private readonly usage: number;
  private uploadedLen = 0;
  private lastEpoch: bigint | null = null;
  private uploadedStaticFloats = 0;

  constructor(device: GpuDeviceLike, initialBytes = 4096, usage = USAGE_STORAGE | USAGE_COPY_DST) {
    this.device = device;
    this.usage = usage;
    this.buffer = device.createBuffer({ size: Math.max(4, initialBytes), usage });
  }

  get size(): number {
    return this.buffer.size;
  }

  ensureCapacity(byteLength: number): boolean {
    if (byteLength <= this.buffer.size) return false;
    let next = this.buffer.size;
    while (next < byteLength) next *= 2;
    this.buffer.destroy();
    this.buffer = this.device.createBuffer({ size: next, usage: this.usage });
    return true;
  }

  upload(data: ArrayBufferView): boolean {
    if (data.byteLength === 0) return false;
    const reallocated = this.ensureCapacity(data.byteLength);
    this.device.queue.writeBuffer(this.buffer, 0, data);
    return reallocated;
  }

  uploadRetained(data: Float32Array, staticFloats = 0, staticEpoch?: bigint): boolean {
    if (data.byteLength === 0) {
      this.lastEpoch = staticEpoch ?? null;
      this.uploadedStaticFloats = 0;
      return false;
    }
    const reallocated = this.ensureCapacity(data.byteLength);
    const canSkipStatic =
      !reallocated &&
      staticEpoch !== undefined &&
      staticEpoch > 0n &&
      this.lastEpoch === staticEpoch &&
      staticFloats >= 0 &&
      staticFloats <= data.length &&
      this.uploadedStaticFloats === staticFloats;
    if (canSkipStatic) {
      if (data.length > staticFloats) {
        this.device.queue.writeBuffer(this.buffer, staticFloats * 4, data.subarray(staticFloats));
      }
      return false;
    }
    this.device.queue.writeBuffer(this.buffer, 0, data);
    this.lastEpoch = staticEpoch ?? null;
    this.uploadedStaticFloats = staticFloats;
    return reallocated;
  }

  uploadAppendOnly(data: Float32Array | Uint32Array, epoch: bigint): boolean {
    if (this.lastEpoch !== epoch || data.length < this.uploadedLen) {
      this.uploadedLen = 0;
      this.lastEpoch = epoch;
    }
    if (data.length === 0 || data.length === this.uploadedLen) return false;
    if (this.ensureCapacity(data.byteLength)) {
      this.device.queue.writeBuffer(this.buffer, 0, data);
      this.uploadedLen = data.length;
      return true;
    }
    this.device.queue.writeBuffer(this.buffer, this.uploadedLen * 4, data.subarray(this.uploadedLen));
    this.uploadedLen = data.length;
    return false;
  }

  destroy(): void {
    this.buffer.destroy();
  }
}

export interface ExtraUniformBinding {
  readonly binding: number;
  readonly buffer: GpuBufferLike;
  readonly owned?: boolean;
}

export class DynamicStorageBuffer {
  bindGroup: unknown;
  private readonly device: GpuDeviceLike;
  private pipeline: GpuPipelineLike;
  private readonly uniformBuf: GpuBufferLike;
  private readonly extraBindings: readonly ExtraUniformBinding[];
  private readonly storage: GrowableGpuBuffer;

  constructor(
    device: GpuDeviceLike,
    pipeline: GpuPipelineLike,
    uniformBuf: GpuBufferLike,
    opts?: number | { readonly initialBytes?: number; readonly extraBindings?: readonly ExtraUniformBinding[] },
  ) {
    this.device = device;
    this.pipeline = pipeline;
    this.uniformBuf = uniformBuf;
    const initialBytes = typeof opts === "number" ? opts : (opts?.initialBytes ?? 4096);
    this.extraBindings = typeof opts === "number" ? [] : (opts?.extraBindings ?? []);
    this.storage = new GrowableGpuBuffer(device, initialBytes);
    this.bindGroup = this.makeBindGroup();
  }

  get buffer(): GpuBufferLike {
    return this.storage.buffer;
  }

  rebindPipeline(pipeline: GpuPipelineLike): void {
    this.pipeline = pipeline;
    this.bindGroup = this.makeBindGroup();
  }

  upload(data: Float32Array, staticFloats = 0, staticEpoch?: bigint): void {
    if (this.storage.uploadRetained(data, staticFloats, staticEpoch)) {
      this.bindGroup = this.makeBindGroup();
    }
  }

  destroy(): void {
    this.storage.destroy();
    for (const extra of this.extraBindings) {
      if (extra.owned) extra.buffer.destroy();
    }
  }

  private makeBindGroup(): unknown {
    return createBindGroup(this.device, this.pipeline, [
      { binding: 0, resource: { buffer: this.uniformBuf } },
      { binding: 1, resource: { buffer: this.storage.buffer } },
      ...this.extraBindings.map((extra) => ({ binding: extra.binding, resource: { buffer: extra.buffer } })),
    ]);
  }
}

export interface DecodedDrawOp {
  kind: number;
  start: number;
  count: number;
  opacity: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Decode one 8-float `DrawOp` record from Rust's unified draw-op stream. */
export function decodeDrawOp(ops: Float32Array, offset: number): DecodedDrawOp {
  return {
    kind: Math.round(ops[offset] ?? -1),
    start: Math.round(ops[offset + 1] ?? 0),
    count: Math.round(ops[offset + 2] ?? 0),
    opacity: ops[offset + 3] ?? 1,
    minX: ops[offset + 4] ?? 0,
    minY: ops[offset + 5] ?? 0,
    maxX: ops[offset + 6] ?? 0,
    maxY: ops[offset + 7] ?? 0,
  };
}

function f32At(buf: Float32Array, index: number, fallback = 0): number {
  return buf[index] ?? fallback;
}

const FALLBACK_COMP_FLOATS = 12;

function clampRange(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Pack translucent ink bounds from `drawOps` into a flat scratch buffer for offscreen compositing. */
function packCompositeEntries(
  frame: FrameView,
  scratch: Float32Array<ArrayBuffer>,
): { scratch: Float32Array<ArrayBuffer>; count: number } {
  const ops = frame.drawOps;
  const viewportW = frame.viewportW;
  const viewportH = frame.viewportH;
  const zoom = Math.max(frame.zoom, 1e-4);
  const ax = frame.anchorOffsetRelX ?? 0;
  const ay = frame.anchorOffsetRelY ?? 0;
  let buf = scratch;
  let count = 0;
  const invW = 1 / Math.max(1, viewportW);
  const invH = 1 / Math.max(1, viewportH);
  for (let i = 0; i + DRAW_OP_FLOATS <= ops.length; i += DRAW_OP_FLOATS) {
    if (Math.round(f32At(ops, i, -1)) !== DRAW_OP_INK) continue;
    if (Math.round(f32At(ops, i + 2, 0)) <= 0) continue;
    const opacity = f32At(ops, i + 3, 1);
    if (opacity >= 0.999) continue;
    const off = count * FALLBACK_COMP_FLOATS;
    if (off + FALLBACK_COMP_FLOATS > buf.length) {
      const next = new Float32Array(Math.max(off + FALLBACK_COMP_FLOATS, buf.length * 2));
      next.set(buf);
      buf = next;
    }
    const minX = clampRange((f32At(ops, i + 4) + ax) * zoom, 0, viewportW);
    const minY = clampRange((f32At(ops, i + 5) + ay) * zoom, 0, viewportH);
    const maxX = clampRange((f32At(ops, i + 6) + ax) * zoom, minX, viewportW);
    const maxY = clampRange((f32At(ops, i + 7) + ay) * zoom, minY, viewportH);
    buf.set(
      [minX, minY, maxX, maxY, minX * invW, minY * invH, maxX * invW, maxY * invH, viewportW, viewportH, opacity, 0],
      off,
    );
    count++;
  }
  return { scratch: buf, count };
}

/** True when the WebGPU swapchain format expects linear light values (scRGB / HDR float target). */
export function isLinearSurfaceFormat(format: string): boolean {
  return format === "rgba16float" || format === "rgba32float";
}

export interface FrameUniformBuffers {
  uniformBuf: GpuBufferLike;
  reticleBuf: GpuBufferLike;
  uniformScratch: Float32Array;
  reticleScratch: Float32Array;
}

/** Write camera and reticle uniforms to GPU uniform buffers without allocation. */
export function writeFrameUniforms(
  device: GpuDeviceLike,
  bufs: FrameUniformBuffers,
  frame: FrameView,
  surfaceMode: boolean | number = false,
): void {
  bufs.uniformScratch[0] = frame.originX;
  bufs.uniformScratch[1] = frame.originY;
  bufs.uniformScratch[2] = frame.viewportW;
  bufs.uniformScratch[3] = frame.viewportH;
  bufs.uniformScratch[4] = frame.zoom;
  bufs.uniformScratch[5] = frame.dpr;
  bufs.uniformScratch[6] = frame.isDark ? 1 : 0;
  bufs.uniformScratch[7] = typeof surfaceMode === "number" ? surfaceMode : surfaceMode ? 1 : 0;
  if (bufs.uniformScratch.length >= 12) {
    bufs.uniformScratch[8] = frame.anchorOffsetRelX ?? 0;
    bufs.uniformScratch[9] = frame.anchorOffsetRelY ?? 0;
    bufs.uniformScratch[10] = 0;
    bufs.uniformScratch[11] = 0;
  }
  device.queue.writeBuffer(bufs.uniformBuf, 0, bufs.uniformScratch);
  if (frame.reticle) {
    bufs.reticleScratch[0] = frame.reticle.x;
    bufs.reticleScratch[1] = frame.reticle.y;
    bufs.reticleScratch[2] = frame.reticle.radius;
    bufs.reticleScratch[3] = frame.reticle.kind === "pen" ? 1 : 2;
    bufs.reticleScratch[4] = frame.reticle.r;
    bufs.reticleScratch[5] = frame.reticle.g;
    bufs.reticleScratch[6] = frame.reticle.b;
    bufs.reticleScratch[7] = frame.reticle.a;
    device.queue.writeBuffer(bufs.reticleBuf, 0, bufs.reticleScratch);
  }
}

export function beginColorPass(
  encoder: GpuCommandEncoderLike,
  view: unknown,
  loadOp: "clear" | "load",
  opts: boolean | { transparent?: boolean; timestampWrites?: PassTimestampWrites | undefined } = false,
): GpuPassLike {
  const transparent = typeof opts === "boolean" ? opts : Boolean(opts.transparent);
  const timestampWrites = typeof opts === "boolean" ? undefined : opts.timestampWrites;
  const clearValue = transparent ? { r: 0, g: 0, b: 0, a: 0 } : { r: 0.02, g: 0.02, b: 0.03, a: 1 };
  return encoder.beginRenderPass({
    colorAttachments: [{ view, loadOp, storeOp: "store", clearValue }],
    ...(timestampWrites ? { timestampWrites } : {}),
  });
}

/** Offscreen scratch-target compositing helper for translucent `DRAW_OP_INK` strokes. */
export class InkCompositePass {
  private readonly device: GpuDeviceLike;
  private readonly compositeWgsl: string;
  private format: string;
  private readonly compositeBuf: GrowableGpuBuffer;
  private compositeScratch = new Float32Array(FALLBACK_COMP_FLOATS * 16);
  private compositePipeline: GpuPipelineLike;
  private sampler: unknown;
  private scratchTexture: GpuTextureLike | null = null;
  private scratchView: unknown = null;
  private compositeBindGroup: unknown = null;

  constructor(device: GpuDeviceLike, format: string, compositeWgsl: string) {
    this.device = device;
    this.format = format;
    this.compositeWgsl = compositeWgsl;
    this.compositeBuf = new GrowableGpuBuffer(device, this.compositeScratch.byteLength);
    this.sampler = device.createSampler({ magFilter: "nearest", minFilter: "nearest" });
    this.compositePipeline = this.makePipeline(format);
  }

  setTargetFormat(format: string): void {
    if (this.format === format) return;
    this.format = format;
    this.compositePipeline = this.makePipeline(format);
    this.scratchTexture?.destroy();
    this.scratchTexture = null;
    this.scratchView = null;
    this.compositeBindGroup = null;
  }

  prepare(frame: FrameView, pixelW: number, pixelH: number): void {
    const { scratch, count } = packCompositeEntries(frame, this.compositeScratch);
    this.compositeScratch = scratch;
    if (count > 0) {
      if (this.compositeBuf.upload(scratch.subarray(0, count * FALLBACK_COMP_FLOATS))) {
        this.compositeBindGroup = null;
      }
      this.ensureScratch(pixelW, pixelH);
    }
  }

  encodeIsolatedBatch(
    encoder: GpuCommandEncoderLike,
    mainView: unknown,
    pass: GpuPassLike,
    batch: {
      pipeline: GpuPipelineLike;
      bindGroup: unknown;
      items: readonly { start: number; count: number }[];
      firstCompIdx: number;
      passWrites?: ((label: string) => PassTimestampWrites | undefined) | undefined;
    },
  ): GpuPassLike {
    if (!this.scratchView || !this.compositeBindGroup || batch.items.length === 0) return pass;
    pass.end();
    const scratchPass = beginColorPass(encoder, this.scratchView, "clear", {
      transparent: true,
      timestampWrites: batch.passWrites?.("scratch"),
    });
    scratchPass.setPipeline(batch.pipeline);
    scratchPass.setBindGroup(0, batch.bindGroup);
    for (const item of batch.items) {
      scratchPass.draw(6, item.count, 0, item.start);
    }
    scratchPass.end();

    const resumed = beginColorPass(encoder, mainView, "load", { timestampWrites: batch.passWrites?.("comp") });
    resumed.setPipeline(this.compositePipeline);
    resumed.setBindGroup(0, this.compositeBindGroup);
    resumed.draw(6, batch.items.length, 0, batch.firstCompIdx);
    return resumed;
  }

  dispose(): void {
    this.compositeBuf.destroy();
    this.scratchTexture?.destroy();
  }

  private makePipeline(format: string): GpuPipelineLike {
    return createPipeline(
      this.device,
      { code: this.compositeWgsl, vs: "composite_vs", fs: "composite_fs" },
      format,
      "premult",
    );
  }

  private ensureScratch(pixelW: number, pixelH: number): void {
    if (this.scratchTexture?.width === pixelW && this.scratchTexture.height === pixelH && this.compositeBindGroup) {
      return;
    }
    this.scratchTexture?.destroy();
    this.scratchTexture = this.device.createTexture({
      size: [pixelW, pixelH],
      format: this.format,
      usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_SAMPLED,
    });
    this.scratchView = this.scratchTexture.createView();
    this.compositeBindGroup = createBindGroup(this.device, this.compositePipeline, [
      { buffer: this.compositeBuf.buffer },
      this.scratchView,
      this.sampler,
    ]);
  }
}

const DEFAULT_MAX_RECOVERIES = 3;
const DEFAULT_RECOVERY_WINDOW_MS = 30_000;
const DEFAULT_RECOVERY_BACKOFF_MS = [150, 500, 1500] as const;

export interface BoundedRecoveryOptions<T = void> {
  readonly maxRecoveries?: number;
  readonly windowMs?: number;
  readonly delayMs?: ((attempt: number) => number) | undefined;
  readonly canRecover?: () => boolean;
  readonly onLost?: (reason: string) => void;
  readonly onExhausted: (reason: string) => void;
  readonly recover: (attempt: number, reason: string) => Promise<T | null>;
  readonly onRecovered?: (value: T) => void;
  readonly disposeRecovered?: (value: T) => void;
}

export interface BoundedRecoveryScheduler {
  readonly trigger: (reason: string) => Promise<void>;
  readonly dispose: () => void;
}

/**
 * Sliding-window exponential-backoff recovery scheduler shared across main canvas and 3D chrome
 * WebGPU `device.lost` handlers (max 3 recoveries in 30s by default, cleanly cancellable on dispose).
 */
export function createBoundedRecoveryScheduler<T = void>(opts: BoundedRecoveryOptions<T>): BoundedRecoveryScheduler {
  const maxRecoveries = opts.maxRecoveries ?? DEFAULT_MAX_RECOVERIES;
  const windowMs = opts.windowMs ?? DEFAULT_RECOVERY_WINDOW_MS;
  let disposed = false;
  let recovering = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let cancelWait: (() => void) | null = null;
  let timestamps: number[] = [];
  const isDisposed = (): boolean => disposed;

  const waitDelay = (attempt: number): Promise<void> => {
    const ms = opts.delayMs?.(attempt) ?? DEFAULT_RECOVERY_BACKOFF_MS[attempt] ?? 1500;
    if (ms <= 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (cancelWait === finish) cancelWait = null;
        resolve();
      };
      cancelWait = finish;
      timer = setTimeout(finish, ms);
    });
  };

  const trigger = async (reason: string): Promise<void> => {
    if (isDisposed() || recovering || (opts.canRecover && !opts.canRecover())) return;
    opts.onLost?.(reason);
    const now = Date.now();
    timestamps = timestamps.filter((ts) => now - ts < windowMs);
    const attempt = timestamps.length;
    if (attempt >= maxRecoveries) {
      opts.onExhausted(reason);
      return;
    }
    timestamps.push(now);
    recovering = true;
    let recovered: T | null = null;
    try {
      await waitDelay(attempt);
      if (isDisposed() || (opts.canRecover && !opts.canRecover())) return;
      recovered = await opts.recover(attempt, reason);
    } finally {
      recovering = false;
    }
    if (recovered === null) return;
    if (isDisposed() || (opts.canRecover && !opts.canRecover())) {
      opts.disposeRecovered?.(recovered);
      return;
    }
    opts.onRecovered?.(recovered);
  };

  const dispose = (): void => {
    disposed = true;
    if (cancelWait) {
      cancelWait();
      cancelWait = null;
    } else if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  return { trigger, dispose };
}
