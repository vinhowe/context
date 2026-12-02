import { WGSL_TOOLBAR_BAKE } from "#lib/gpu/toolbar-3d-bake-shader";
import { buildToolbarTubeMeshes, type ToolbarIconsAsset } from "#lib/gpu/toolbar-3d-mesh";
import { WGSL_TOOLBAR_MESH } from "#lib/gpu/toolbar-3d-mesh-shader";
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
  SHADOW_ATLAS_SIZE,
  TEX_BINDING,
  TEX_RENDER_ATTACHMENT,
  type ToolbarGpuState,
} from "#lib/gpu/toolbar-3d-types";

interface PackedBakeBuffers {
  readonly bezBuf: GpuBuffer;
  readonly chBuf: GpuBuffer;
  readonly bakeTileBuf: GpuBuffer;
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
  asset.icons.forEach((ic, i) => {
    tiles.set([(i % 3) / 3, Math.floor(i / 3) / 3, 1 / 3, 1 / 3, ic.chunkStart, ic.chunkCount, ic.rEst, 0], i * 8);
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
  device: GpuDevice,
  packed: PackedBakeBuffers,
  targets: { shadowAtlas: GpuTexture; meshVertBuf: GpuBuffer; iconCount: number; vertCount: number },
): void {
  const bakeMod = device.createShaderModule({ code: WGSL_TOOLBAR_BAKE });
  const bakeShadowPipe = device.createRenderPipeline({
    layout: "auto",
    vertex: { module: bakeMod, entryPoint: "vs_bake" },
    fragment: { module: bakeMod, entryPoint: "fs_bake_shadow", targets: [{ format: "r8unorm" }] },
    primitive: { topology: "triangle-list" },
  });
  const bakeShadowBG = device.createBindGroup({
    layout: bakeShadowPipe.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: packed.bezBuf } },
      { binding: 1, resource: { buffer: packed.chBuf } },
      { binding: 2, resource: { buffer: packed.bakeTileBuf } },
    ],
  });
  const bakeVertPipe = device.createComputePipeline({
    layout: "auto",
    compute: { module: bakeMod, entryPoint: "cs_bake_verts" },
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

function buildRenderPipelines(
  device: GpuDevice,
  format: string,
): {
  shadowPipe: GpuPipeline;
  meshDepthPipe: GpuPipeline;
  meshPipe: GpuPipeline;
} {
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

function buildRuntimeBindGroups(
  device: GpuDevice,
  pipes: { shadowPipe: GpuPipeline; meshDepthPipe: GpuPipeline; meshPipe: GpuPipeline },
  res: { instBuf: GpuBuffer; globalsBuf: GpuBuffer; shadowAtlas: GpuTexture },
): { shadowBG: unknown; meshDepthBG: unknown; meshBG: unknown } {
  const shadowSamp = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
  });
  const commonEntries = [
    { binding: 0, resource: { buffer: res.instBuf } },
    { binding: 1, resource: { buffer: res.globalsBuf } },
  ];
  return {
    shadowBG: device.createBindGroup({
      layout: pipes.shadowPipe.getBindGroupLayout(0),
      entries: [
        ...commonEntries,
        { binding: 2, resource: res.shadowAtlas.createView() },
        { binding: 3, resource: shadowSamp },
      ],
    }),
    meshDepthBG: device.createBindGroup({ layout: pipes.meshDepthPipe.getBindGroupLayout(0), entries: commonEntries }),
    meshBG: device.createBindGroup({ layout: pipes.meshPipe.getBindGroupLayout(0), entries: commonEntries }),
  };
}

export async function createToolbarGpuState(
  canvas: HTMLCanvasElement,
  asset: ToolbarIconsAsset,
): Promise<ToolbarGpuState | null> {
  const gpu = (
    navigator as unknown as {
      gpu?: {
        requestAdapter(): Promise<{ requestDevice(): Promise<GpuDevice> } | null>;
        getPreferredCanvasFormat(): string;
      };
    }
  ).gpu;
  if (!gpu) return null;

  const adapter = await gpu.requestAdapter();
  if (!adapter) return null;
  const device = await adapter.requestDevice();
  const format = gpu.getPreferredCanvasFormat();
  const ctx = canvas.getContext("webgpu") as unknown as GpuContext | null;
  if (!ctx) {
    device.destroy();
    return null;
  }
  ctx.configure({ device, format, alphaMode: "premultiplied" });

  const geo = buildToolbarTubeMeshes(asset);
  const meshVertBuf = device.createBuffer({
    size: geo.vertData.byteLength,
    usage: BUF_VERTEX | BUF_STORAGE | BUF_COPY_DST,
  });
  device.queue.writeBuffer(meshVertBuf, 0, geo.vertData);
  const meshIdxBuf = device.createBuffer({ size: geo.idxData.byteLength, usage: BUF_INDEX | BUF_COPY_DST });
  device.queue.writeBuffer(meshIdxBuf, 0, geo.idxData);

  const shadowAtlas = device.createTexture({
    size: [SHADOW_ATLAS_SIZE, SHADOW_ATLAS_SIZE],
    format: "r8unorm",
    usage: TEX_RENDER_ATTACHMENT | TEX_BINDING,
  });

  const packed = packBezierBuffers(device, asset);
  runStartupBake(device, packed, { shadowAtlas, meshVertBuf, iconCount: asset.icons.length, vertCount: geo.vertCount });
  packed.bezBuf.destroy();
  packed.chBuf.destroy();
  packed.bakeTileBuf.destroy();

  const instBuf = device.createBuffer({ size: asset.icons.length * 24 * 4, usage: BUF_STORAGE | BUF_COPY_DST });
  const globalsBuf = device.createBuffer({ size: 32, usage: BUF_UNIFORM | BUF_COPY_DST });
  const pipes = buildRenderPipelines(device, format);
  const bgs = buildRuntimeBindGroups(device, pipes, { instBuf, globalsBuf, shadowAtlas });

  return {
    device,
    format,
    ctx,
    ...pipes,
    ...bgs,
    instBuf,
    globalsBuf,
    meshVertBuf,
    meshIdxBuf,
    shadowAtlas,
    ranges: geo.ranges,
  };
}
