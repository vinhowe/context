// The foil's GPU work (WebGPU), made once a page and only when a card is first shown: the device,
// the pipelines of the four passes (the foil in high dynamic range, foil.wgsl; the bloom's halvings
// down and up, down.wgsl and up.wgsl; the glints and their diffraction spikes, glints.wgsl and
// spikes.wgsl; the composite for
// the page, composite.wgsl), a sampler, and
// the spectrum the foil sums over. None without WebGPU: the cards are then a flat stand-in.
import FOIL from "./foil.wgsl?raw";
import DOWN from "./down.wgsl?raw";
import UP from "./up.wgsl?raw";
import COMPOSITE from "./composite.wgsl?raw";
import SPIKES from "./spikes.wgsl?raw";
import GLINTS from "./glints.wgsl?raw";
import { spectrum } from "./spectrum";

/** The format the scene and the bloom are drawn in: brighter than white can be kept. */
export const HDR: GPUTextureFormat = "rgba16float";

export interface Gpu {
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

async function compiled(device: GPUDevice, code: string): Promise<GPUShaderModule> {
  const module = device.createShaderModule({ code });
  const errors = (await module.getCompilationInfo()).messages.filter((m) => m.type === "error");
  if (errors.length)
    throw new Error(errors.map((m) => `${String(m.lineNum)}:${String(m.linePos)} ${m.message}`).join("\n"));
  return module;
}

/** The bloom's way up adds onto the level above. */
const ADD: GPUBlendState = {
  color: { srcFactor: "one", dstFactor: "one", operation: "add" },
  alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
};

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

async function make(): Promise<Gpu | null> {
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

let made: Promise<Gpu | null> | undefined;

/** The page's GPU work, made on first asking. */
export const holoGpu = (): Promise<Gpu | null> => (made ??= make());
