import { WGSL_TOOLBAR_BAKE } from "./toolbar-3d-bake-shader.ts";
import { buildToolbarTubeMeshes, type ToolbarIconsAsset } from "./toolbar-3d-mesh.ts";
import { WGSL_TOOLBAR_MESH } from "./toolbar-3d-mesh-shader.ts";
import {
  BUF_COPY_DST,
  BUF_INDEX,
  BUF_STORAGE,
  BUF_UNIFORM,
  BUF_VERTEX,
  type GpuBuffer,
  type GpuContext,
  type GpuDevice,
  type GpuPipeline,
  type GpuTexture,
  SHADOW_ATLAS_GRID,
  SHADOW_ATLAS_SIZE,
  TEX_BINDING,
  TEX_RENDER_ATTACHMENT,
  type ToolbarGpuState,
} from "./toolbar-3d-types.ts";

interface PackedBakeBuffers {
  readonly bezBuf: GpuBuffer;
  readonly chBuf: GpuBuffer;
  readonly bakeTileBuf: GpuBuffer;
}

interface SharedChromeGpu {
  readonly device: GpuDevice;
  readonly format: string;
  readonly bakeShadowPipe: GpuPipeline;
  readonly bakeVertPipe: GpuPipeline;
  readonly shadowPipe: GpuPipeline;
  readonly meshDepthPipe: GpuPipeline;
  readonly meshPipe: GpuPipeline;
  readonly shadowSamp: unknown;
  readonly lostListeners: Set<(reason: string) => void>;
  refCount: number;
  destroyed: boolean;
}

interface WebGpuApiLike {
  requestAdapter(): Promise<{ requestDevice(): Promise<GpuDevice> } | null>;
  getPreferredCanvasFormat(): string;
}

let sharedChromeGpu: SharedChromeGpu | null = null;
let sharedChromePending: Promise<SharedChromeGpu | null> | null = null;

function getWebGpuApi(): WebGpuApiLike | null {
  return (navigator as unknown as { gpu?: WebGpuApiLike }).gpu ?? null;
}

function buildBakePipelines(device: GpuDevice): { bakeShadowPipe: GpuPipeline; bakeVertPipe: GpuPipeline } {
  const bakeMod = device.createShaderModule({ code: WGSL_TOOLBAR_BAKE });
  const bakeShadowPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: bakeMod, entryPoint: "vs_bake" },
    fragment: { module: bakeMod, entryPoint: "fs_bake_shadow", targets: [{ format: "r8unorm" }] },
    primitive: { topology: "triangle-list" },
  });
  const bakeVertPipe = device.createComputePipeline({
    layout: "auto",
    compute: { module: bakeMod, entryPoint: "cs_bake_verts" },
  });
  return { bakeShadowPipe, bakeVertPipe };
}

function buildRenderPipelines(
  device: GpuDevice,
  format: string,
): { shadowPipe: GpuPipeline; meshDepthPipe: GpuPipeline; meshPipe: GpuPipeline } {
  const meshMod = device.createShaderModule({ code: WGSL_TOOLBAR_MESH });
  const premulBlend = {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha", operation: "add" },
  };
  const vertLayout = [
    {
      arrayStride: 48,
      attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x4" },
        { shaderLocation: 1, offset: 16, format: "float32x4" },
        { shaderLocation: 2, offset: 32, format: "float32x4" },
      ],
    },
  ];
  const shadowPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_shadow" },
    fragment: { module: meshMod, entryPoint: "fs_shadow", targets: [{ format, blend: premulBlend }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: "depth24plus", depthWriteEnabled: false, depthCompare: "always" },
    multisample: { count: 4 },
  });
  const meshDepthPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_mesh", buffers: vertLayout },
    fragment: { module: meshMod, entryPoint: "fs_mesh", targets: [{ format, writeMask: 0 }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: "depth24plus", depthWriteEnabled: true, depthCompare: "less" },
    multisample: { count: 4 },
  });
  const meshPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: meshMod, entryPoint: "vs_mesh", buffers: vertLayout },
    fragment: { module: meshMod, entryPoint: "fs_mesh", targets: [{ format, blend: premulBlend }] },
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
    if (info?.reason === "destroyed") return;
    const reason = (info?.message?.length ? info.message : info?.reason) ?? "lost";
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

function packBezierBuffers(device: GpuDevice, asset: ToolbarIconsAsset): PackedBakeBuffers {
  const bezF32 = new Float32Array(asset.beziers.length * 12);
  asset.beziers.forEach((bz, i) => {
    const [Ax, Ay, Az] = bz.A;
    const [Bx, By, Bz] = bz.B;
    const [Cx, Cy, Cz] = bz.C;
    const bx = Ax - 2 * Bx + Cx;
    const by = Ay - 2 * By + Cy;
    const bz_ = Az - 2 * Bz + Cz;
    const bb = bx * bx + by * by + bz_ * bz_;
    const o = i * 12;
    bezF32.set([Ax, Ay, Az, bz.r, Bx - Ax, By - Ay, Bz - Az, bb], o);
    if (bb >= 1e-4) {
      bezF32.set([bx, by, bz_, 1.0 / bb], o + 8);
    } else {
      const bax = Cx - Ax;
      const bay = Cy - Ay;
      const baz = Cz - Az;
      const ba2 = bax * bax + bay * bay + baz * baz;
      bezF32.set([bax, bay, baz, ba2 > 1e-10 ? 1.0 / ba2 : 0.0], o + 8);
    }
  });

  const chF32 = new Float32Array(asset.chunks.length * 8);
  asset.chunks.forEach((c, i) => {
    chF32.set([c.bmin[0], c.bmin[1], c.bmin[2], c.start, c.bmax[0], c.bmax[1], c.bmax[2], c.count], i * 8);
  });

  const tiles = new Float32Array(asset.icons.length * 8);
  const invGrid = 1 / SHADOW_ATLAS_GRID;
  asset.icons.forEach((ic, i) => {
    tiles.set(
      [
        (i % SHADOW_ATLAS_GRID) * invGrid,
        Math.floor(i / SHADOW_ATLAS_GRID) * invGrid,
        invGrid,
        invGrid,
        ic.chunkStart,
        ic.chunkCount,
        ic.rEst,
        0,
      ],
      i * 8,
    );
  });

  const bezBuf = device.createBuffer({ size: bezF32.byteLength, usage: BUF_STORAGE | BUF_COPY_DST });
  device.queue.writeBuffer(bezBuf, 0, bezF32);
  const chBuf = device.createBuffer({ size: chF32.byteLength, usage: BUF_STORAGE | BUF_COPY_DST });
  device.queue.writeBuffer(chBuf, 0, chF32);
  const bakeTileBuf = device.createBuffer({ size: tiles.byteLength, usage: BUF_STORAGE | BUF_COPY_DST });
  device.queue.writeBuffer(bakeTileBuf, 0, tiles);
  return { bezBuf, chBuf, bakeTileBuf };
}

function runStartupBake(
  core: SharedChromeGpu,
  packed: PackedBakeBuffers,
  targets: { shadowAtlas: GpuTexture; meshVertBuf: GpuBuffer; iconCount: number; vertCount: number },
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
  const bakeVertBG1 = device.createBindGroup({
    layout: bakeVertPipe.getBindGroupLayout(1),
    entries: [{ binding: 0, resource: { buffer: targets.meshVertBuf } }],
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

  const passV = enc.beginComputePass();
  passV.setPipeline(bakeVertPipe);
  passV.setBindGroup(0, bakeVertBG0);
  passV.setBindGroup(1, bakeVertBG1);
  passV.dispatchWorkgroups(Math.ceil(targets.vertCount / 64));
  passV.end();
  device.queue.submit([enc.finish()]);
}

function buildRuntimeBindGroups(
  core: SharedChromeGpu,
  res: { instBuf: GpuBuffer; globalsBuf: GpuBuffer; shadowAtlas: GpuTexture },
): { shadowBG: unknown; meshDepthBG: unknown; meshBG: unknown } {
  const { device, shadowPipe, meshDepthPipe, meshPipe, shadowSamp } = core;
  const commonEntries = [
    { binding: 0, resource: { buffer: res.instBuf } },
    { binding: 1, resource: { buffer: res.globalsBuf } },
  ];
  return {
    shadowBG: device.createBindGroup({
      layout: shadowPipe.getBindGroupLayout(0),
      entries: [
        ...commonEntries,
        { binding: 2, resource: res.shadowAtlas.createView() },
        { binding: 3, resource: shadowSamp },
      ],
    }),
    meshDepthBG: device.createBindGroup({ layout: meshDepthPipe.getBindGroupLayout(0), entries: commonEntries }),
    meshBG: device.createBindGroup({ layout: meshPipe.getBindGroupLayout(0), entries: commonEntries }),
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
  asset: ToolbarIconsAsset,
): Promise<ToolbarGpuState | null> {
  const core = await acquireSharedChromeGpu();
  if (!core) return null;

  const ctx = canvas.getContext("webgpu") as unknown as GpuContext | null;
  if (!ctx) {
    releaseSharedChromeGpu(core);
    return null;
  }
  ctx.configure({ device: core.device, format: core.format, alphaMode: "premultiplied" });

  const geo = buildToolbarTubeMeshes(asset);
  const meshVertBuf = core.device.createBuffer({
    size: geo.vertData.byteLength,
    usage: BUF_VERTEX | BUF_STORAGE | BUF_COPY_DST,
  });
  core.device.queue.writeBuffer(meshVertBuf, 0, geo.vertData);
  const meshIdxBuf = core.device.createBuffer({ size: geo.idxData.byteLength, usage: BUF_INDEX | BUF_COPY_DST });
  core.device.queue.writeBuffer(meshIdxBuf, 0, geo.idxData);

  const shadowAtlas = core.device.createTexture({
    size: [SHADOW_ATLAS_SIZE, SHADOW_ATLAS_SIZE],
    format: "r8unorm",
    usage: TEX_RENDER_ATTACHMENT | TEX_BINDING,
  });

  const packed = packBezierBuffers(core.device, asset);
  runStartupBake(core, packed, { shadowAtlas, meshVertBuf, iconCount: asset.icons.length, vertCount: geo.vertCount });
  packed.bezBuf.destroy();
  packed.chBuf.destroy();
  packed.bakeTileBuf.destroy();

  const instBuf = core.device.createBuffer({ size: asset.icons.length * 24 * 4, usage: BUF_STORAGE | BUF_COPY_DST });
  const globalsBuf = core.device.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST });
  const bgs = buildRuntimeBindGroups(core, { instBuf, globalsBuf, shadowAtlas });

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
    ranges: geo.ranges,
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
  asset: ToolbarIconsAsset;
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
    const next = await createToolbarGpuState(opts.canvas, opts.asset).catch(() => null);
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
