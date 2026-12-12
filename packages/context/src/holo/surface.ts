// WebGPU holographic foil renderer for trading cards: shared GPU device/pipelines, CIE 1931
// spectral table, icon stamp extraction, and per-card HDR + bloom + glint/spike render surface.
import COMPOSITE from "./composite.wgsl?raw";
import DOWN from "./down.wgsl?raw";
import FOIL from "./foil.wgsl?raw";
import GLINTS from "./glints.wgsl?raw";
import type { Quirks } from "./quirks";
import SPIKES from "./spikes.wgsl?raw";
import UP from "./up.wgsl?raw";

/** How far past the card's edge the bloom may spill, in CSS pixels. */
export const MARGIN = 48;
/** How wide a foil mat round a picture is, in CSS pixels, when the card has one. */
export const MAT = 10;

const HDR: GPUTextureFormat = "rgba16float";
const STAMP = 128;
const WAVELENGTHS = 16;
const LEVELS = 5;
const INSET = 10;
const BLOOM = 0.07;
const EXPOSURE = 0.8;

const ADD: GPUBlendState = {
  color: { srcFactor: "one", dstFactor: "one", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
};

interface Gpu {
  device: GPUDevice;
  format: GPUTextureFormat;
  foil: GPURenderPipeline;
  down: GPURenderPipeline;
  up: GPURenderPipeline;
  glints: GPURenderPipeline;
  spikes: GPURenderPipeline;
  composite: GPURenderPipeline;
  sampler: GPUSampler;
  spectrum: GPUBuffer;
  norm: number;
}

const lobe = (x: number, mu: number, below: number, above: number): number => {
  const t = (x - mu) / (x < mu ? below : above);
  return Math.exp(-0.5 * t * t);
};

function rgbOf(l: number): [number, number, number] {
  const X =
    1.056 * lobe(l, 599.8, 37.9, 31.0) + 0.362 * lobe(l, 442.0, 16.0, 26.7) - 0.065 * lobe(l, 501.1, 20.4, 26.2);
  const Y = 0.821 * lobe(l, 568.8, 46.9, 40.5) + 0.286 * lobe(l, 530.9, 16.3, 31.1);
  const Z = 1.217 * lobe(l, 437.0, 11.8, 36.0) + 0.681 * lobe(l, 459.0, 26.0, 13.8);
  return [
    3.2406 * X - 1.5372 * Y - 0.4986 * Z,
    -0.9689 * X + 1.8758 * Y + 0.0415 * Z,
    0.0557 * X - 0.204 * Y + 1.057 * Z,
  ];
}

function spectrum(): { table: Float32Array<ArrayBuffer>; norm: number } {
  const table = new Float32Array(WAVELENGTHS * 4);
  const sum = [0, 0, 0];
  const rgbs = Array.from({ length: WAVELENGTHS }, (_, k) => rgbOf(400 + (300 / WAVELENGTHS) * (k + 0.5)));
  for (const rgb of rgbs) rgb.forEach((v, c) => (sum[c] = (sum[c] ?? 0) + v));
  rgbs.forEach((rgb, k) => rgb.forEach((v, c) => (table[k * 4 + c] = v / (sum[c] ?? 1))));
  return { table, norm: 1 };
}

async function compiled(device: GPUDevice, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ code });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === "error");
  if (errors.length)
    throw new Error(errors.map((m) => `${String(m.lineNum)}:${String(m.linePos)} ${m.message}`).join("\n"));
  return module;
}

function pipeline(
  device: GPUDevice,
  module: GPUShaderModule,
  format: GPUTextureFormat,
  blend?: GPUBlendState,
): GPURenderPipeline {
  return device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets: [{ format, ...(blend ? { blend } : {}) }] },
    primitive: { topology: "triangle-list" },
  });
}

async function makeGpu(): Promise<Gpu | null> {
  if (!("gpu" in navigator)) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) return null;
    const device = await adapter.requestDevice();
    const format = navigator.gpu.getPreferredCanvasFormat();
    const [foil, down, up, glints, spikes, composite] = await Promise.all([
      compiled(device, FOIL),
      compiled(device, DOWN),
      compiled(device, UP),
      compiled(device, GLINTS),
      compiled(device, SPIKES),
      compiled(device, COMPOSITE),
    ]);
    const { table, norm } = spectrum();
    const spec = device.createBuffer({
      size: table.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(spec, 0, table);
    return {
      device,
      format,
      foil: pipeline(device, foil, HDR),
      down: pipeline(device, down, HDR),
      up: pipeline(device, up, HDR, ADD),
      glints: pipeline(device, glints, HDR),
      spikes: pipeline(device, spikes, HDR),
      composite: pipeline(device, composite, format),
      sampler: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
      spectrum: spec,
      norm,
    };
  } catch (e) {
    console.warn("Context: no foil", e);
    return null;
  }
}

let gpuPromise: Promise<Gpu | null> | undefined;

/** The page's GPU work, made on first asking. */
export const holoGpu = (): Promise<Gpu | null> => (gpuPromise ??= makeGpu());

function onGround(px: Uint8ClampedArray): boolean {
  for (let i = 0; i < STAMP; i++) {
    const edges = [i, (STAMP - 1) * STAMP + i, i * STAMP, i * STAMP + STAMP - 1];
    if (edges.some((p) => (px[p * 4 + 3] ?? 0) < 240)) return false;
  }
  return true;
}

function shapeAt(px: Uint8ClampedArray, i: number, ground: readonly number[] | null): number {
  const a = px[i * 4 + 3] ?? 0;
  if (!ground) return a;
  let d = 0;
  for (let c = 0; c < 3; c++) d += Math.abs((px[i * 4 + c] ?? 0) - (ground[c] ?? 0));
  return Math.min(255, d) * (a / 255);
}

/** Extract an icon data URL into an alpha-mask stamp texture for embossed foil holograms. */
export async function stampOf(icon: string | undefined): Promise<Uint8Array<ArrayBuffer>> {
  const out = new Uint8Array(STAMP * STAMP * 4);
  if (!icon) return out;
  const img = new Image();
  img.src = icon;
  try {
    await img.decode();
  } catch {
    return out;
  }
  const cv = document.createElement("canvas");
  cv.width = cv.height = STAMP;
  const g = cv.getContext("2d", { willReadFrequently: true });
  if (!g) return out;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, 0, 0, STAMP, STAMP);
  const px = g.getImageData(0, 0, STAMP, STAMP).data;
  const ground = onGround(px) ? [px[0] ?? 0, px[1] ?? 0, px[2] ?? 0] : null;
  for (let i = 0; i < STAMP * STAMP; i++) out.set([255, 255, 255, shapeAt(px, i, ground)], i * 4);
  return out;
}

/** How the card is to look: its size, where its picture is, how it's turned, its foil. */
export interface Look {
  w: number;
  h: number;
  dpr: number;
  art: readonly [number, number, number, number] | null;
  rx: number;
  ry: number;
  quirks: Quirks;
  iconOnly: boolean;
  mat: boolean;
}

interface Pass {
  pipeline: GPURenderPipeline;
  bind: GPUBindGroup | null;
  view: GPUTextureView | null;
  load: boolean;
  clear?: boolean;
}

function runPass(enc: GPUCommandEncoder, { pipeline: pipe, bind, view, load, clear }: Pass): void {
  if (!bind || !view) return;
  const pass = enc.beginRenderPass({
    colorAttachments: [
      { view, loadOp: load ? "load" : "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: clear ? 0 : 1 } },
    ],
  });
  pass.setPipeline(pipe);
  pass.setBindGroup(0, bind);
  pass.draw(3);
  pass.end();
}

export class Surface {
  private readonly ctx: GPUCanvasContext;
  private readonly foilBuf: GPUBuffer;
  private readonly compBuf: GPUBuffer;
  private readonly stamp: GPUTexture;
  private readonly foilBind: GPUBindGroup;
  private readonly foilData = new Float32Array(40);
  private readonly compData = new Float32Array(8);
  private passes: Pass[] = [];
  private scene: GPUTextureView | null = null;
  private compBind: GPUBindGroup | null = null;
  private sized = "";
  private drawn = "";

  constructor(
    private readonly g: Gpu,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const { device } = g;
    const ctx = canvas.getContext("webgpu");
    if (!ctx) throw new Error("no webgpu canvas");
    this.ctx = ctx;
    ctx.configure({ device, format: g.format, alphaMode: "premultiplied" });
    const uniform = (size: number): GPUBuffer =>
      device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.foilBuf = uniform(160);
    this.compBuf = uniform(32);
    this.stamp = device.createTexture({
      size: [STAMP, STAMP],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    this.foilBind = device.createBindGroup({
      layout: g.foil.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.foilBuf } },
        { binding: 1, resource: { buffer: g.spectrum } },
        { binding: 2, resource: this.stamp.createView() },
        { binding: 3, resource: g.sampler },
      ],
    });
  }

  encoder(): GPUCommandEncoder {
    return this.g.device.createCommandEncoder();
  }

  submit(enc: GPUCommandEncoder): void {
    this.g.device.queue.submit([enc.finish()]);
  }

  setStamp(px: Uint8Array<ArrayBuffer>): void {
    this.g.device.queue.writeTexture({ texture: this.stamp }, px, { bytesPerRow: STAMP * 4 }, [STAMP, STAMP]);
    this.drawn = "";
  }

  draw(look: Look, enc: GPUCommandEncoder): boolean {
    const W = Math.max(1, Math.round((look.w + 2 * MARGIN) * look.dpr));
    const H = Math.max(1, Math.round((look.h + 2 * MARGIN) * look.dpr));
    const as = JSON.stringify([W, H, look]);
    if (as === this.drawn) return false;
    this.drawn = as;
    if (this.sized !== `${String(W)}x${String(H)}`) this.targets(W, H);
    this.write(look, W, H);
    runPass(enc, { pipeline: this.g.foil, bind: this.foilBind, view: this.scene, load: false });
    for (const p of this.passes) runPass(enc, p);
    const page = this.ctx.getCurrentTexture().createView();
    runPass(enc, { pipeline: this.g.composite, bind: this.compBind, view: page, load: false, clear: true });
    return true;
  }

  private write(look: Look, W: number, H: number): void {
    const art = look.art ?? [-1000, -1000, 0, 0];
    const q = look.quirks;
    this.foilData.set([look.w, look.h, INSET, look.dpr, ...art, look.rx, look.ry, MARGIN, this.g.norm]);
    this.foilData.set([look.iconOnly ? 1 : 0, q.pattern, q.cell, q.tip, q.bias, q.spread, q.pitchLo, q.pitchHi], 12);
    this.foilData.set([...q.tint, q.eta, q.center[0] * look.w, q.center[1] * look.h, q.mirror, q.scratches], 20);
    this.foilData.set([...q.offset, q.artAngle, q.tile, q.sparkle, look.mat ? MAT : 0, q.filmNm, q.filmAmount], 28);
    this.foilData.set([...q.bow, q.grain, 0], 36);
    this.g.device.queue.writeBuffer(this.foilBuf, 0, this.foilData);
    this.compData.set([1 / W, 1 / H, look.w, look.h, MARGIN, look.dpr, BLOOM, EXPOSURE]);
    this.g.device.queue.writeBuffer(this.compBuf, 0, this.compData);
  }

  private targets(W: number, H: number): void {
    this.sized = `${String(W)}x${String(H)}`;
    this.canvas.width = W;
    this.canvas.height = H;
    const scene = this.texture(W, H);
    const mips = Array.from({ length: LEVELS }, (_, i) =>
      this.texture(Math.max(1, W >> (i + 1)), Math.max(1, H >> (i + 1))),
    );
    const chain = [scene, ...mips];
    const down = mips.map((m, i) => this.pass(this.g.down, chain[i] ?? scene, m, { first: i === 0 }));
    const up = mips
      .slice(1)
      .reverse()
      .map((m, i) => this.pass(this.g.up, m, mips[LEVELS - 2 - i] ?? scene, { load: true }));
    const quarter = mips[1] ?? scene;
    const glints = this.texture(quarter.width, quarter.height);
    const spikes = this.texture(quarter.width, quarter.height);
    this.passes = [...down, this.pass(this.g.glints, quarter, glints), this.pass(this.g.spikes, glints, spikes), ...up];
    this.scene = scene.createView();
    this.compBind = this.g.device.createBindGroup({
      layout: this.g.composite.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.scene },
        { binding: 1, resource: (mips[0] ?? scene).createView() },
        { binding: 2, resource: this.g.sampler },
        { binding: 3, resource: { buffer: this.compBuf } },
        { binding: 4, resource: spikes.createView() },
      ],
    });
  }

  private texture(w: number, h: number): GPUTexture {
    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    return this.g.device.createTexture({ size: [w, h], format: HDR, usage });
  }

  private pass(
    pipe: GPURenderPipeline,
    src: GPUTexture,
    dst: GPUTexture,
    how: { first?: boolean; load?: boolean } = {},
  ): Pass {
    const { device, sampler } = this.g;
    const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, new Float32Array([1 / src.width, 1 / src.height, how.first ? 1 : 0, 0]));
    const bind = device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: src.createView() },
        { binding: 1, resource: sampler },
        { binding: 2, resource: { buffer: buf } },
      ],
    });
    return { pipeline: pipe, bind, view: dst.createView(), load: how.load ?? false };
  }
}
