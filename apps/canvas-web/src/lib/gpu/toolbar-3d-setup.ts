import { WGSL_TOOLBAR_BAKE } from "./generated-toolbar-bake-shader.ts";
import { WGSL_TOOLBAR_MESH } from "./generated-toolbar-mesh-shader.ts";
import type { ToolbarMeshPack } from "./toolbar-3d-mesh.ts";
import { SHADOW_ATLAS_SIZE, type ToolbarGpuState } from "./toolbar-3d-types.ts";
import {
  type GpuBufferLike,
  type GpuCanvasContextLike,
  type GpuDeviceLike,
  type GpuPipelineLike,
  type GpuRuntime,
  type GpuTextureLike,
  TEX_USAGE_RENDER_TARGET,
  TEX_USAGE_SAMPLED,
  USAGE_COPY_DST,
  USAGE_INDEX,
  USAGE_STORAGE,
  USAGE_UNIFORM,
} from "./webgpu-types.ts";

interface PackedBakeBuffers {
  readonly bezBuf: GpuBufferLike;
  readonly chBuf: GpuBufferLike;
  readonly bakeTileBuf: GpuBufferLike;
}

interface SharedChromeGpu {
  readonly device: GpuDeviceLike;
  readonly format: string;
  readonly bakeShadowPipe: GpuPipelineLike;
  readonly bakeVertPipe: GpuPipelineLike;
  readonly shadowPipe: GpuPipelineLike;
  readonly meshDepthPipe: GpuPipelineLike;
  readonly meshPipe: GpuPipelineLike;
  readonly shadowSamp: unknown;
  readonly lostListeners: Set<(reason: string) => void>;
  refCount: number;
  destroyed: boolean;
}

let sharedChromeGpu: SharedChromeGpu | null = null;
let sharedChromePending: Promise<SharedChromeGpu | null> | null = null;

function getWebGpuApi(): GpuRuntime | null {
  return (navigator as unknown as { gpu?: GpuRuntime }).gpu ?? null;
}

function buildBakePipelines(
  device: GpuDeviceLike,
): { bakeShadowPipe: GpuPipelineLike; bakeVertPipe: GpuPipelineLike } | null {
  if (!device.createComputePipeline) return null;
  const bakeMod = device.createShaderModule({ code: WGSL_TOOLBAR_BAKE });
  const bakeShadowPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: bakeMod, entryPoint: "vs_toolbar_bake" },
    fragment: { module: bakeMod, entryPoint: "fs_toolbar_bake_shadow", targets: [{ format: "r8unorm" }] },
    primitive: { topology: "triangle-list" },
  });
  const bakeVertPipe = device.createComputePipeline({
    layout: "auto",
    compute: { module: bakeMod, entryPoint: "cs_toolbar_bake_verts" },
  });
  return { bakeShadowPipe, bakeVertPipe };
}

function buildRenderPipelines(
  device: GpuDeviceLike,
  format: string,
): { shadowPipe: GpuPipelineLike; meshDepthPipe: GpuPipelineLike; meshPipe: GpuPipelineLike } {
  const meshMod = device.createShaderModule({ code: WGSL_TOOLBAR_MESH });
  const premulBlend = {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
  };
  const shadowPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_toolbar_shadow" },
    fragment: { module: meshMod, entryPoint: "fs_toolbar_shadow", targets: [{ format, blend: premulBlend }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: "depth24plus", depthWriteEnabled: false, depthCompare: "always" },
    multisample: { count: 4 },
  });
  const meshDepthPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_toolbar_mesh" },
    fragment: { module: meshMod, entryPoint: "fs_toolbar_depth", targets: [{ format, writeMask: 0 }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
    multisample: { count: 4 },
  });
  const meshPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_toolbar_mesh" },
    fragment: { module: meshMod, entryPoint: "fs_toolbar_mesh", targets: [{ format, blend: premulBlend }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth24plus", depthWriteEnabled: false, depthCompare: "equal" },
    multisample: { count: 4 },
  });
  return { shadowPipe, meshDepthPipe, meshPipe };
}

async function createSharedChromeGpu(): Promise<SharedChromeGpu | null> {
  const gpu = getWebGpuApi();
  if (!gpu) return null;
  const adapter = await gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const format = gpu.getPreferredCanvasFormat();
  const bakePipes = buildBakePipelines(device);
  if (!bakePipes) {
    device.destroy();
    return null;
  }
  const renderPipes = buildRenderPipelines(device, format);
  const shadowSamp = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const entry: SharedChromeGpu = {
    device,
    format,
    ...bakePipes,
    ...renderPipes,
    shadowSamp,
    lostListeners: new Set(),
    refCount: 0,
    destroyed: false,
  };
  void device.lost?.then((info) => {
    entry.destroyed = true;
    if (sharedChromeGpu === entry) sharedChromeGpu = null;
    if (info.reason === "destroyed") return;
    const reason = (info.message?.length ? info.message : info.reason) ?? "lost";
    console.error(`[canvas-web] 3D chrome WebGPU device lost: ${reason}`);
    const listeners = [...entry.lostListeners];
    entry.lostListeners.clear();
    for (const cb of listeners) cb(reason);
  });
  return entry;
}

/** Acquire the single shared WebGPU device + compiled pipelines used by all 3D Canvas chrome (toolbar + logo). */
async function acquireSharedChromeGpu(): Promise<SharedChromeGpu | null> {
  if (sharedChromeGpu && !sharedChromeGpu.destroyed) {
    sharedChromeGpu.refCount += 1;
    return sharedChromeGpu;
  }
  sharedChromePending ??= createSharedChromeGpu().finally(() => {
    sharedChromePending = null;
  });
  const entry = await sharedChromePending;
  if (!entry || entry.destroyed) return null;
  sharedChromeGpu = entry;
  entry.refCount += 1;
  return entry;
}

function releaseSharedChromeGpu(entry: SharedChromeGpu): void {
  if (entry.destroyed) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  if (entry.refCount === 0) {
    entry.destroyed = true;
    entry.lostListeners.clear();
    if (sharedChromeGpu === entry) sharedChromeGpu = null;
    entry.device.destroy();
  }
}

function uploadBakeBuffers(device: GpuDeviceLike, pack: ToolbarMeshPack): PackedBakeBuffers {
  const bezBuf = device.createBuffer({ size: pack.bezData.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
  device.queue.writeBuffer(bezBuf, 0, pack.bezData);
  const chBuf = device.createBuffer({ size: pack.chunkData.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
  device.queue.writeBuffer(chBuf, 0, pack.chunkData);
  const bakeTileBuf = device.createBuffer({ size: pack.tileData.byteLength, usage: USAGE_STORAGE | USAGE_COPY_DST });
  device.queue.writeBuffer(bakeTileBuf, 0, pack.tileData);
  return { bezBuf, chBuf, bakeTileBuf };
}

function runStartupBake(
  core: SharedChromeGpu,
  packed: PackedBakeBuffers,
  targets: { shadowAtlas: GpuTextureLike; meshVertBuf: GpuBufferLike; iconCount: number; vertCount: number },
): void {
  const { device, bakeShadowPipe, bakeVertPipe } = core;
  const bakeShadowBG = device.createBindGroup({
    layout: bakeShadowPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: packed.bezBuf } },
      { binding: 1, resource: { buffer: packed.chBuf } },
      { binding: 2, resource: { buffer: packed.bakeTileBuf } },
    ],
  });
  const bakeVertBG0 = device.createBindGroup({
    layout: bakeVertPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: packed.bezBuf } },
      { binding: 1, resource: { buffer: packed.chBuf } },
    ],
  });
  const bakeParamsBuf = device.createBuffer({ size: 16, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  device.queue.writeBuffer(bakeParamsBuf, 0, new Uint32Array([targets.vertCount, 0, 0, 0]));
  const bakeVertBG1 = device.createBindGroup({
    layout: bakeVertPipe.getBindGroupLayout(1),
    entries: [
      { binding: 0, resource: { buffer: targets.meshVertBuf } },
      { binding: 1, resource: { buffer: bakeParamsBuf } },
    ],
  });

  const enc = device.createCommandEncoder();
  const passS = enc.beginRenderPass({
    colorAttachments: [
      {
        view: targets.shadowAtlas.createView(),
        clearValue: { r: 1, g: 0, b: 0, a: 1 },
        loadOp: "clear",
        storeOp: "store",
      },
    ],
  });
  passS.setPipeline(bakeShadowPipe);
  passS.setBindGroup(0, bakeShadowBG);
  passS.draw(6, targets.iconCount);
  passS.end();

  const passV = enc.beginComputePass?.();
  if (passV) {
    passV.setPipeline(bakeVertPipe);
    passV.setBindGroup(0, bakeVertBG0);
    passV.setBindGroup(1, bakeVertBG1);
    passV.dispatchWorkgroups(Math.ceil(targets.vertCount / 64));
    passV.end();
  }
  device.queue.submit([enc.finish()]);
  bakeParamsBuf.destroy();
}

function buildRuntimeBindGroups(
  core: SharedChromeGpu,
  res: { instBuf: GpuBufferLike; globalsBuf: GpuBufferLike; shadowAtlas: GpuTextureLike; meshVertBuf: GpuBufferLike },
): { shadowBG: unknown; meshDepthBG: unknown; meshBG: unknown } {
  const { device, shadowPipe, meshDepthPipe, meshPipe, shadowSamp } = core;
  const commonEntries = [
    { binding: 0, resource: { buffer: res.instBuf } },
    { binding: 1, resource: { buffer: res.globalsBuf } },
  ];
  const meshDepthEntries = [
    { binding: 0, resource: { buffer: res.instBuf } },
    { binding: 4, resource: { buffer: res.meshVertBuf } },
  ];
  const meshEntries = [...commonEntries, { binding: 4, resource: { buffer: res.meshVertBuf } }];
  return {
    shadowBG: device.createBindGroup({
      layout: shadowPipe.getBindGroupLayout(0),
      entries: [
        ...commonEntries,
        { binding: 2, resource: res.shadowAtlas.createView() },
        { binding: 3, resource: shadowSamp },
      ],
    }),
    meshDepthBG: device.createBindGroup({ layout: meshDepthPipe.getBindGroupLayout(0), entries: meshDepthEntries }),
    meshBG: device.createBindGroup({ layout: meshPipe.getBindGroupLayout(0), entries: meshEntries }),
  };
}

function subscribeChromeDeviceLost(core: SharedChromeGpu): (cb: (reason: string) => void) => () => void {
  return (cb) => {
    if (core.destroyed) return () => undefined;
    core.lostListeners.add(cb);
    return () => {
      core.lostListeners.delete(cb);
    };
  };
}

/** Destroy per-surface buffers/textures and decrement the shared chrome GPU device ref count. */
export function disposeToolbarGpuState(gpu: ToolbarGpuState): void {
  gpu.shadowAtlas.destroy();
  gpu.instBuf.destroy();
  gpu.globalsBuf.destroy();
  gpu.meshVertBuf.destroy();
  gpu.meshIdxBuf.destroy();
  gpu.releaseDevice();
}

export async function createToolbarGpuState(
  canvas: HTMLCanvasElement,
  pack: ToolbarMeshPack,
): Promise<ToolbarGpuState | null> {
  const core = await acquireSharedChromeGpu();
  if (!core) return null;

  const ctx = canvas.getContext("webgpu") as unknown as GpuCanvasContextLike | null;
  if (!ctx) {
    releaseSharedChromeGpu(core);
    return null;
  }
  ctx.configure({ device: core.device, format: core.format, alphaMode: "premultiplied" });

  const meshVertBuf = core.device.createBuffer({
    size: pack.vertData.byteLength,
    usage: USAGE_STORAGE | USAGE_COPY_DST,
  });
  core.device.queue.writeBuffer(meshVertBuf, 0, pack.vertData);
  const meshIdxBuf = core.device.createBuffer({ size: pack.idxData.byteLength, usage: USAGE_INDEX | USAGE_COPY_DST });
  core.device.queue.writeBuffer(meshIdxBuf, 0, pack.idxData);

  const shadowAtlas = core.device.createTexture({
    size: [SHADOW_ATLAS_SIZE, SHADOW_ATLAS_SIZE],
    format: "r8unorm",
    usage: TEX_USAGE_RENDER_TARGET | TEX_USAGE_SAMPLED,
  });

  const packed = uploadBakeBuffers(core.device, pack);
  runStartupBake(core, packed, { shadowAtlas, meshVertBuf, iconCount: pack.icons.length, vertCount: pack.vertCount });
  packed.bezBuf.destroy();
  packed.chBuf.destroy();
  packed.bakeTileBuf.destroy();

  const instBuf = core.device.createBuffer({ size: pack.icons.length * 24 * 4, usage: USAGE_STORAGE | USAGE_COPY_DST });
  const globalsBuf = core.device.createBuffer({ size: 32, usage: USAGE_UNIFORM | USAGE_COPY_DST });
  const bgs = buildRuntimeBindGroups(core, { instBuf, globalsBuf, shadowAtlas, meshVertBuf });

  let released = false;
  return {
    device: core.device,
    format: core.format,
    ctx,
    shadowPipe: core.shadowPipe,
    meshDepthPipe: core.meshDepthPipe,
    meshPipe: core.meshPipe,
    ...bgs,
    instBuf,
    globalsBuf,
    meshVertBuf,
    meshIdxBuf,
    shadowAtlas,
    ranges: pack.ranges,
    onDeviceLost: subscribeChromeDeviceLost(core),
    releaseDevice: () => {
      if (released) return;
      released = true;
      releaseSharedChromeGpu(core);
    },
  };
}

const CHROME_MAX_RECOVERIES = 3;
const CHROME_RECOVERY_WINDOW_MS = 30_000;
const CHROME_RECOVERY_BACKOFF_MS = [150, 500, 1500] as const;

export interface ToolbarGpuRecoveryOpts {
  canvas: HTMLCanvasElement;
  pack: ToolbarMeshPack;
  initialGpu: ToolbarGpuState;
  onLost: () => void;
  onRecovered: (gpu: ToolbarGpuState) => void;
  delayMs?: (attempt: number) => number;
}

/**
 * Watch a 3D chrome WebGPU surface (toolbar or logo) for unexpected `device.lost` and rebuild it
 * with bounded exponential backoff (max 3 recoveries in 30s) so 3D chrome recovers alongside the canvas.
 */
export function watchToolbarGpuRecovery(opts: ToolbarGpuRecoveryOpts): { dispose: () => void } {
  let disposed = false;
  let recovering = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unsub: () => void = () => undefined;
  let timestamps: number[] = [];
  const isDisposed = (): boolean => disposed;

  const waitDelay = (attempt: number): Promise<void> => {
    const ms = opts.delayMs?.(attempt) ?? CHROME_RECOVERY_BACKOFF_MS[attempt] ?? 1500;
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      timer = setTimeout(() => {
        timer = null;
        resolve();
      }, ms);
    });
  };

  const handleLost = async (reason: string): Promise<void> => {
    if (isDisposed() || recovering) return;
    unsub();
    unsub = () => undefined;
    opts.onLost();
    const now = Date.now();
    timestamps = timestamps.filter((t) => now - t < CHROME_RECOVERY_WINDOW_MS);
    if (timestamps.length >= CHROME_MAX_RECOVERIES) {
      console.error(`[canvas-web] 3D chrome WebGPU device lost repeatedly: ${reason}`);
      return;
    }
    const attempt = timestamps.length;
    timestamps.push(now);
    recovering = true;
    await waitDelay(attempt);
    if (isDisposed()) return;
    const next = await createToolbarGpuState(opts.canvas, opts.pack).catch(() => null);
    recovering = false;
    if (!next) return;
    if (isDisposed()) {
      disposeToolbarGpuState(next);
      return;
    }
    unsub = next.onDeviceLost((r) => void handleLost(r));
    opts.onRecovered(next);
  };

  unsub = opts.initialGpu.onDeviceLost((r) => void handleLost(r));
  return {
    dispose: () => {
      disposed = true;
      unsub();
      unsub = () => undefined;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}
