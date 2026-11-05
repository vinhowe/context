// One card on the GPU (Context's holo/surface.ts, for these cards): its canvas a margin wider than
// the card all round, so the bloom can light the table; the foil pass into the scene (the light the
// foil and laminate send) and the print (the face and words, never bloomed); the bloom's halvings,
// a pass down each and back up; the glints and their spikes; the composite onto the canvas. Drawn
// only when how it looks has changed.
import type { Face } from "./face";
import { HDR, type Gpu } from "./gpu";
import { metalOf } from "./light";
import type { Quirks } from "./quirks";

/** How far past the card's edge the glow may spill, in CSS pixels (the page sizes the canvas). */
export const MARGIN = 48;
const LEVELS = 5;
/** The foil border's width. */
const INSET = 17;
const BLOOM = 0.07;
/** Context's exposure, for its foil and laminate. */
const EXPOSURE = 0.8;
/** The print's own: the card's colours as Context's page shows its card under the foil. */
const PRINT = 13;
/** The foil's depth, as Context's. */
const METAL = 1;

/** How the card is to look: its size, how it's turned, its foil and its face. */
export interface Look {
  w: number;
  h: number;
  dpr: number;
  rx: number;
  ry: number;
  quirks: Quirks;
  face: Face;
}

interface Pass {
  pipeline: GPURenderPipeline;
  bind: GPUBindGroup;
  view: GPUTextureView;
  /** Onto what's there (the bloom's way up), else cleared. */
  load: boolean;
}

/** One full-screen pass. */
function run(enc: GPUCommandEncoder, { pipeline, bind, view, load }: Pass, clear = false): void {
  const pass = enc.beginRenderPass({
    colorAttachments: [
      { view, loadOp: load ? "load" : "clear", storeOp: "store", clearValue: { r: 0, g: 0, b: 0, a: clear ? 0 : 1 } },
    ],
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bind);
  pass.draw(3);
  pass.end();
}

interface Targets {
  scene: GPUTextureView;
  print: GPUTextureView;
  passes: Pass[];
  composite: GPUBindGroup;
}

export class Surface {
  private readonly ctx: GPUCanvasContext;
  private readonly foilBuf: GPUBuffer;
  private readonly compBuf: GPUBuffer;
  private readonly stamp: GPUTexture;
  private readonly foilData = new Float32Array(84);
  private foilBind: GPUBindGroup | null = null;
  private words: GPUTexture | null = null;
  private targets: Targets | null = null;
  private sized = "";
  private drawn = "";

  constructor(
    private readonly g: Gpu,
    private readonly canvas: HTMLCanvasElement,
  ) {
    const ctx = canvas.getContext("webgpu");
    if (!ctx) throw new Error("no webgpu canvas");
    this.ctx = ctx;
    ctx.configure({ device: g.device, format: g.format, alphaMode: "premultiplied" });
    const uniform = (size: number): GPUBuffer =>
      g.device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.foilBuf = uniform(this.foilData.byteLength);
    this.compBuf = uniform(32);
    // (Context's icon stamp, which these cards have no picture for.)
    this.stamp = g.device.createTexture({
      size: [1, 1],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
  }

  /** The words (white on black, their coverage), as the texture the face is printed from. */
  setWords(cv: HTMLCanvasElement): void {
    const { device } = this.g;
    this.words?.destroy();
    const words = device.createTexture({
      size: [cv.width, cv.height],
      format: "rgba8unorm",
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture({ source: cv }, { texture: words }, [cv.width, cv.height]);
    this.words = words;
    this.foilBind = device.createBindGroup({
      layout: this.g.foil.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.foilBuf } },
        { binding: 1, resource: { buffer: this.g.spectrum } },
        { binding: 2, resource: this.stamp.createView() },
        { binding: 3, resource: this.g.sampler },
        { binding: 4, resource: words.createView() },
      ],
    });
    this.drawn = "";
  }

  /** Draws the card as it's to look, if that's changed. */
  draw(look: Look): void {
    const W = Math.max(1, Math.round((look.w + 2 * MARGIN) * look.dpr));
    const H = Math.max(1, Math.round((look.h + 2 * MARGIN) * look.dpr));
    const as = JSON.stringify([W, H, look.w, look.h, look.rx, look.ry]);
    if (!this.foilBind || as === this.drawn) return;
    this.drawn = as;
    if (this.sized !== `${String(W)}x${String(H)}`) this.targets = this.make(W, H);
    const t = this.targets;
    if (!t) return;
    this.write(look, W, H);
    const enc = this.g.device.createCommandEncoder();
    const foil = enc.beginRenderPass({
      colorAttachments: [t.scene, t.print].map((view) => ({
        view,
        loadOp: "clear" as const,
        storeOp: "store" as const,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
      })),
    });
    foil.setPipeline(this.g.foil);
    foil.setBindGroup(0, this.foilBind);
    foil.draw(3);
    foil.end();
    for (const p of t.passes) run(enc, p);
    const page = this.ctx.getCurrentTexture().createView();
    run(enc, { pipeline: this.g.composite, bind: t.composite, view: page, load: false }, true);
    this.g.device.queue.submit([enc.finish()]);
  }

  /** The uniforms, as foil.wgsl's U lays them out (and the composite's). */
  private write(look: Look, W: number, H: number): void {
    const { quirks: q, face } = look;
    const d = this.foilData;
    d.set([look.w, look.h, INSET, look.dpr, -1000, -1000, 0, 0, look.rx, look.ry, MARGIN, 1]);
    d.set([0, q.pattern, q.cell, q.tip, q.bias, q.spread, q.pitchLo, q.pitchHi], 12);
    d.set([1, 1, 1, q.eta, q.center[0] * look.w, q.center[1] * look.h, q.mirror, q.scratches], 20);
    d.set([...q.offset, q.artAngle, q.tile, q.sparkle, 0, q.filmNm, q.filmAmount], 28);
    d.set([...q.bow, q.grain, METAL], 36);
    d.set([...face.body, PRINT, ...face.ink, face.relief], 40);
    d.set(face.dye, 48);
    d.set(metalOf(q.metal), 64);
    d.set(face.cells, 80);
    this.g.device.queue.writeBuffer(this.foilBuf, 0, d);
    const comp = new Float32Array([1 / W, 1 / H, look.w, look.h, MARGIN, look.dpr, BLOOM, EXPOSURE]);
    this.g.device.queue.writeBuffer(this.compBuf, 0, comp);
  }

  /** The scene, the print and the bloom's halvings at this size, and every pass between them. */
  private make(W: number, H: number): Targets {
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
    const print = this.texture(W, H).createView();
    const composite = this.g.device.createBindGroup({
      layout: this.g.composite.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: scene.createView() },
        { binding: 1, resource: (mips[0] ?? scene).createView() },
        { binding: 2, resource: this.g.sampler },
        { binding: 3, resource: { buffer: this.compBuf } },
        { binding: 4, resource: spikes.createView() },
        { binding: 5, resource: print },
      ],
    });
    const passes = [
      ...down,
      this.pass(this.g.glints, quarter, glints),
      this.pass(this.g.spikes, glints, spikes),
      ...up,
    ];
    return { scene: scene.createView(), print, passes, composite };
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

  /** Let its GPU memory go. */
  destroy(): void {
    this.words?.destroy();
    this.ctx.unconfigure();
  }
}
