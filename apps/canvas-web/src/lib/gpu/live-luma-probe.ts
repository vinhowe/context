/**
 * Zero-stall async 5-texel WebGPU compute luminance probe for live offscreen widget textures
 * (`html-in-canvas` / Electron `liveFrames`). Never touches the swapchain and dispatches zero
 * GPU work unless a live widget actually overlaps a floating chrome element (e.g. 3D logo).
 */
import type { LiveDrawableUvRect } from "./live-drawable-slice.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

const BUF_MAP_READ = 0x0001;
const BUF_COPY_SRC = 0x0004;
const BUF_COPY_DST = 0x0008;
const BUF_UNIFORM = 0x0040;
const BUF_STORAGE = 0x0080;
const MAP_READ = 0x0001;
const MAX_SAMPLES = 5;
const UNIFORM_FLOATS = MAX_SAMPLES * 4 + 4;
const OUTPUT_BYTES = 256;

const LIVE_LUMA_PROBE_WGSL = /* wgsl */ `
struct ProbeParams {
  samples: array<vec4<f32>, 5>, // x=u, y=v, z=weight, w=valid
  flags: vec4<f32>,             // x=count, y=isLinear
};

@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: ProbeParams;
@group(0) @binding(2) var<storage, read_write> outBuf: array<f32>;

fn srgb_to_linear(v: f32) -> f32 {
  let c = clamp(v, 0.0, 1.0);
  return select(pow((c + 0.055) / 1.055, 2.4), c / 12.92, c <= 0.04045);
}

@compute @workgroup_size(1)
fn main() {
  let dims = textureDimensions(srcTex, 0);
  let maxX = max(i32(dims.x) - 1, 0);
  let maxY = max(i32(dims.y) - 1, 0);
  let isLinear = params.flags.y > 0.5;
  var totalLum: f32 = 0.0;
  var totalWeight: f32 = 0.0;
  for (var i: u32 = 0u; i < 5u; i = i + 1u) {
    let s = params.samples[i];
    if (s.w <= 0.5) { continue; }
    let x = clamp(i32(round(clamp(s.x, 0.0, 1.0) * f32(maxX))), 0, maxX);
    let y = clamp(i32(round(clamp(s.y, 0.0, 1.0) * f32(maxY))), 0, maxY);
    let px = textureLoad(srcTex, vec2<i32>(x, y), 0);
    let a = clamp(px.a, 0.0, 1.0);
    var r = px.r;
    var g = px.g;
    var b = px.b;
    if (!isLinear) {
      let invA = select(1.0, 1.0 / a, a > 0.001);
      r = srgb_to_linear(r * invA);
      g = srgb_to_linear(g * invA);
      b = srgb_to_linear(b * invA);
    } else if (a > 0.001) {
      r = r / a;
      g = g / a;
      b = b / a;
    }
    let yLum = max(0.0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    let l = min(1.0, pow(yLum, 1.0 / 3.0)) * a;
    totalLum = totalLum + l * s.z;
    totalWeight = totalWeight + s.z;
  }
  outBuf[0] = select(-1.0, totalLum / totalWeight, totalWeight > 0.0);
}
`;

export type LiveProbeStatus = "dispatched" | "busy" | "unavailable";

export interface LiveTextureSlot {
  readonly texture: GpuTextureLike;
  readonly uvRect?: LiveDrawableUvRect | undefined;
}

export interface LiveSamplePoint {
  readonly u: number;
  readonly v: number;
  readonly weight: number;
}

interface ProbeResources {
  readonly pipeline: GpuPipelineLike;
  readonly uniformBuf: GpuBufferLike;
  readonly storageBuf: GpuBufferLike;
  readonly readBuf: GpuBufferLike;
}

/** Remap a quad UV `[0..1]` into a sliced texture's `[u0, v0, u1, v1]` sub-rect. */
export function remapSlicedUv(u: number, v: number, uvRect?: LiveDrawableUvRect): readonly [number, number] {
  if (!uvRect) return [u, v];
  const du = uvRect.u1 - uvRect.u0;
  const dv = uvRect.v1 - uvRect.v0;
  if (du <= 1e-5 || dv <= 1e-5) return [u, v];
  return [(u - uvRect.u0) / du, (v - uvRect.v0) / dv];
}

function packProbeUniforms(out: Float32Array, points: readonly LiveSamplePoint[], uvRect?: LiveDrawableUvRect): void {
  out.fill(0);
  const count = Math.min(points.length, MAX_SAMPLES);
  for (let i = 0; i < count; i++) {
    const pt = points[i];
    if (!pt) continue;
    const [ru, rv] = remapSlicedUv(pt.u, pt.v, uvRect);
    const off = i * 4;
    out[off] = ru;
    out[off + 1] = rv;
    out[off + 2] = pt.weight;
    out[off + 3] = 1;
  }
  out[MAX_SAMPLES * 4] = count;
  out[MAX_SAMPLES * 4 + 1] = 0;
}

function readSingleFloatAndUnmap(buf: GpuBufferLike): number | null {
  try {
    const range = buf.getMappedRange?.(0, 4);
    const val = range ? new Float32Array(range)[0] : undefined;
    buf.unmap?.();
    return typeof val === "number" && Number.isFinite(val) && val >= 0 ? val : null;
  } catch {
    try {
      buf.unmap?.();
    } catch {
      // Buffer already unmapped or destroyed.
    }
    return null;
  }
}

export class LiveTextureLumaProbe {
  private readonly device: GpuDeviceLike;
  private res: ProbeResources | null = null;
  private readonly uniformData = new Float32Array(UNIFORM_FLOATS);
  private initFailed = false;
  private inFlight = false;
  private disposed = false;

  constructor(device: GpuDeviceLike) {
    this.device = device;
  }

  get isAvailable(): boolean {
    return (
      !this.disposed &&
      !this.initFailed &&
      typeof this.device.createComputePipeline === "function" &&
      typeof this.device.createBuffer === "function"
    );
  }

  /** Dispatch one non-blocking 5-texel readback; returns `"busy"` if a probe is already in flight. */
  probe(slot: LiveTextureSlot, points: readonly LiveSamplePoint[], onResult: (luma: number) => void): LiveProbeStatus {
    if (this.inFlight) return "busy";
    if (points.length === 0) return "unavailable";
    const res = this.ensureResources();
    if (!res || typeof res.readBuf.mapAsync !== "function") return "unavailable";

    const enc = this.device.createCommandEncoder();
    if (typeof enc.beginComputePass !== "function" || typeof enc.copyBufferToBuffer !== "function") {
      return "unavailable";
    }

    const bg = this.makeBindGroup(res, slot.texture);
    if (!bg) return "unavailable";

    packProbeUniforms(this.uniformData, points, slot.uvRect);
    this.device.queue.writeBuffer(res.uniformBuf, 0, this.uniformData);
    const pass = enc.beginComputePass();
    pass.setPipeline(res.pipeline);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(res.storageBuf, 0, res.readBuf, 0, 4);
    this.device.queue.submit([enc.finish()]);
    this.scheduleReadback(res.readBuf, onResult);
    return "dispatched";
  }

  dispose(): void {
    this.disposed = true;
    this.res?.uniformBuf.destroy();
    this.res?.storageBuf.destroy();
    this.res?.readBuf.destroy();
    this.res = null;
  }

  private makeBindGroup(res: ProbeResources, texture: GpuTextureLike): unknown {
    try {
      return this.device.createBindGroup({
        layout: res.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texture.createView() },
          { binding: 1, resource: { buffer: res.uniformBuf } },
          { binding: 2, resource: { buffer: res.storageBuf } },
        ],
      });
    } catch {
      return null;
    }
  }

  private scheduleReadback(readBuf: GpuBufferLike, onResult: (luma: number) => void): void {
    if (typeof readBuf.mapAsync !== "function") return;
    this.inFlight = true;
    void readBuf.mapAsync(MAP_READ, 0, 4).then(
      () => {
        this.inFlight = false;
        if (this.disposed) return;
        const lum = readSingleFloatAndUnmap(readBuf);
        if (lum !== null) onResult(lum);
      },
      () => {
        this.inFlight = false;
      },
    );
  }

  private ensureResources(): ProbeResources | null {
    if (this.res) return this.res;
    if (!this.isAvailable || typeof this.device.createComputePipeline !== "function") return null;
    try {
      const mod = this.device.createShaderModule({ code: LIVE_LUMA_PROBE_WGSL });
      const pipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: mod, entryPoint: "main" },
      });
      const uniformBuf = this.device.createBuffer({ size: UNIFORM_FLOATS * 4, usage: BUF_UNIFORM | BUF_COPY_DST });
      const storageBuf = this.device.createBuffer({ size: OUTPUT_BYTES, usage: BUF_STORAGE | BUF_COPY_SRC });
      const readBuf = this.device.createBuffer({ size: OUTPUT_BYTES, usage: BUF_MAP_READ | BUF_COPY_DST });
      this.res = { pipeline, uniformBuf, storageBuf, readBuf };
      return this.res;
    } catch {
      this.initFailed = true;
      return null;
    }
  }
}
