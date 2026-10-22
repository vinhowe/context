// One card's foil on the GPU: its canvas (a margin wider than the card all round, so the bloom
// can light the table), the scene drawn in high dynamic range, the bloom's chain of halvings with
// a pass down each and back up, the glare's diffraction spikes, and the composite onto the
// canvas. The icon's stamp is the card's own texture. Drawn only when how it looks has changed.
import { HDR, type Gpu } from "./gpu";
import type { Quirks } from "./quirks";
import { STAMP } from "./stamp";

/** How far past the card's edge the bloom may spill, in CSS pixels (holocss.ts sizes the canvas). */
export const MARGIN = 48;
/** How wide a foil mat round a picture is, in CSS pixels, when the card has one (holocss.ts). */
export const MAT = 10;
const LEVELS = 5;
const INSET = 10;
const BLOOM = 0.07;
const EXPOSURE = 0.8;

/** How the card is to look: its size, where its picture is, how it's turned, its foil. */
export interface Look {
  w: number;
  h: number;
  dpr: number;
  /** The picture box in the card (x, y, width, height); none, none to draw. */
  art: readonly [number, number, number, number] | null;
  rx: number;
  ry: number;
  /** Its foil's own pattern, metal and flaws (quirks.ts). */
  quirks: Quirks;
  /** What's in the picture box: the page's picture, the site's icon (full bleed), or nothing (the
   *  card's own foil). */
  picture: "page" | "icon" | "none";
  /** The picture inset in a mat of the card's own foil. */
  mat: boolean;
}

interface Pass {
  pipeline: GPURenderPipeline;
  bind: GPUBindGroup | null;
  view: GPUTextureView | null;
  /** Onto what's there (the bloom's way up), else cleared. */
  load: boolean;
  /** Cleared to nothing (the page's canvas), else to black. */
  clear?: boolean;
}

export class Surface {
  private readonly ctx: GPUCanvasContext;
  private readonly foilBuf: GPUBuffer;
  private readonly compBuf: GPUBuffer;
  private readonly stamp: GPUTexture;
  private readonly foilBind: GPUBindGroup;
  private readonly foilData = new Float32Array(36);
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
    this.foilBuf = uniform(144);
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

  /** A command encoder for a frame's cards (they share a GPU), and its sending. */
  encoder(): GPUCommandEncoder {
    return this.g.device.createCommandEncoder();
  }

  submit(enc: GPUCommandEncoder): void {
    this.g.device.queue.submit([enc.finish()]);
  }

  /** The site's icon, as the stamp (stamp.ts). */
  setStamp(px: Uint8Array<ArrayBuffer>): void {
    this.g.device.queue.writeTexture({ texture: this.stamp }, px, { bytesPerRow: STAMP * 4 }, [STAMP, STAMP]);
    this.drawn = "";
  }

  /** Draws the card as it's to look, if that's changed; true if it drew. */
  draw(look: Look, enc: GPUCommandEncoder): boolean {
    const W = Math.max(1, Math.round((look.w + 2 * MARGIN) * look.dpr));
    const H = Math.max(1, Math.round((look.h + 2 * MARGIN) * look.dpr));
    const as = JSON.stringify([W, H, look]);
    if (as === this.drawn) return false;
    this.drawn = as;
    if (this.sized !== `${String(W)}x${String(H)}`) this.targets(W, H);
    this.write(look, W, H);
    run(enc, { pipeline: this.g.foil, bind: this.foilBind, view: this.scene, load: false });
    for (const p of this.passes) run(enc, p);
    const page = this.ctx.getCurrentTexture().createView();
    run(enc, { pipeline: this.g.composite, bind: this.compBind, view: page, load: false, clear: true });
    return true;
  }

  private write(look: Look, W: number, H: number): void {
    const art = look.art ?? [-1000, -1000, 0, 0];
    const q = look.quirks;
    this.foilData.set([look.w, look.h, INSET, look.dpr, ...art, look.rx, look.ry, MARGIN, this.g.norm]);
    this.foilData.set(
      [{ page: 0, none: 1, icon: 2 }[look.picture], q.pattern, q.cell, q.tip, q.bias, q.spread, q.pitchLo, q.pitchHi],
      12,
    );
    this.foilData.set([...q.tint, q.eta, q.center[0] * look.w, q.center[1] * look.h, q.mirror, q.scratches], 20);
    this.foilData.set([...q.offset, q.artAngle, q.tile, q.sparkle, look.mat ? MAT : 0, 0, 0], 28);
    this.g.device.queue.writeBuffer(this.foilBuf, 0, this.foilData);
    this.compData.set([1 / W, 1 / H, look.w, look.h, MARGIN, look.dpr, BLOOM, EXPOSURE]);
    this.g.device.queue.writeBuffer(this.compBuf, 0, this.compData);
  }

  /** The scene and the bloom's halvings at this size, and every pass between them. */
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
    // The glints and their spikes, from the bloom's quarter-size copy before the way up adds onto it.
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

  /** A pass from `src` to `dst`: the source's size its uniform, `first` the bloom's first step down,
   *  `load` adding onto what's there. */
  private pass(
    pipeline: GPURenderPipeline,
    src: GPUTexture,
    dst: GPUTexture,
    how: { first?: boolean; load?: boolean } = {},
  ): Pass {
    const { device, sampler } = this.g;
    const buf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(buf, 0, new Float32Array([1 / src.width, 1 / src.height, how.first ? 1 : 0, 0]));
    const entries = [
      { binding: 0, resource: src.createView() },
      { binding: 1, resource: sampler },
      { binding: 2, resource: { buffer: buf } },
    ];
    const bind = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    return { pipeline, bind, view: dst.createView(), load: how.load ?? false };
  }
}

/** One full-screen pass. */
function run(enc: GPUCommandEncoder, { pipeline, bind, view, load, clear }: Pass): void {
  if (!bind || !view) return;
  const clearValue = { r: 0, g: 0, b: 0, a: clear ? 0 : 1 };
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view, loadOp: load ? "load" : "clear", storeOp: "store", clearValue }],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bind);
  pass.draw(3);
  pass.end();
}
