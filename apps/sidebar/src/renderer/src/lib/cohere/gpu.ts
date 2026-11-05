// The cards' GPU work (WebGPU), made once and only when a card is first shown in full: the device,
// the six passes' pipelines (shaders/: the foil, into the scene and the print; the bloom's halvings
// down and up; the glints and their spikes; the composite for the page), a sampler, and the room's
// light at each wavelength. None without WebGPU: the cards are then as they are in the corner.
import FOIL from "./shaders/foil.wgsl?raw";
import DOWN from "./shaders/down.wgsl?raw";
import UP from "./shaders/up.wgsl?raw";
import GLINTS from "./shaders/glints.wgsl?raw";
import SPIKES from "./shaders/spikes.wgsl?raw";
import COMPOSITE from "./shaders/composite.wgsl?raw";
import { spectrum } from "./light";

/** What the scene, the print and the bloom are drawn in: brighter than white can be kept. */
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

function pipeline(device: GPUDevice, module: GPUShaderModule, targets: GPUColorTargetState[]): GPURenderPipeline {
  return device.createRenderPipeline({
    layout: "auto",
    vertex: { module, entryPoint: "vs" },
    fragment: { module, entryPoint: "fs", targets },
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
    const [foil, down, up, glints, spikes, composite] = await Promise.all(
      [FOIL, DOWN, UP, GLINTS, SPIKES, COMPOSITE].map((code) => compiled(device, code)),
    );
    if (!foil || !down || !up || !glints || !spikes || !composite) return null;
    const table = spectrum();
    const spec = device.createBuffer({
      size: table.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(spec, 0, table);
    const hdr = [{ format: HDR }];
    return {
      device,
      format,
      foil: pipeline(device, foil, [{ format: HDR }, { format: HDR }]),
      down: pipeline(device, down, hdr),
      up: pipeline(device, up, [{ format: HDR, blend: ADD }]),
      glints: pipeline(device, glints, hdr),
      spikes: pipeline(device, spikes, hdr),
      composite: pipeline(device, composite, [{ format }]),
      sampler: device.createSampler({ magFilter: "linear", minFilter: "linear" }),
      spectrum: spec,
    };
  } catch (e) {
    console.warn("[cohere] no foil", e);
    return null;
  }
}

let made: Promise<Gpu | null> | undefined;

/** The page's GPU work, made on first asking. */
export const cardGpu = (): Promise<Gpu | null> => (made ??= make());
