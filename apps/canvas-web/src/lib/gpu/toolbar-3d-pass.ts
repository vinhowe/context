import type { ToolbarMeshPack } from "#lib/gpu/toolbar-3d-mesh";
import { disposeToolbarGpuState, watchToolbarGpuRecovery } from "#lib/gpu/toolbar-3d-setup";
import type { ToolbarGpuState } from "#lib/gpu/toolbar-3d-types";
import { type GpuTextureLike, TEX_USAGE_RENDER_TARGET } from "#lib/gpu/webgpu-types";

interface MsaaTargets {
  readonly color: GpuTextureLike;
  readonly depth: GpuTextureLike;
  readonly width: number;
  readonly height: number;
}

function ensureMsaaTargets(
  gpu: ToolbarGpuState,
  current: MsaaTargets | null,
  width: number,
  height: number,
): MsaaTargets {
  if (current?.width === width && current.height === height) return current;
  current?.color.destroy();
  current?.depth.destroy();
  const color = gpu.device.createTexture({
    size: [width, height],
    sampleCount: 4,
    format: gpu.format,
    usage: TEX_USAGE_RENDER_TARGET,
  });
  const depth = gpu.device.createTexture({
    size: [width, height],
    sampleCount: 4,
    format: "depth24plus",
    usage: TEX_USAGE_RENDER_TARGET,
  });
  return { color, depth, width, height };
}

function encodeToolbarFrame(gpu: ToolbarGpuState, msaa: MsaaTargets, iconCount: number): void {
  const enc = gpu.device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [
      {
        view: msaa.color.createView(),
        resolveTarget: gpu.ctx.getCurrentTexture().createView(),
        clearValue: { r: 0, g: 0, b: 0, a: 0 },
        loadOp: "clear",
        storeOp: "discard",
      },
    ],
    depthStencilAttachment: {
      view: msaa.depth.createView(),
      depthClearValue: 1.0,
      depthLoadOp: "clear",
      depthStoreOp: "discard",
    },
  });
  pass.setPipeline(gpu.shadowPipe);
  pass.setBindGroup(0, gpu.shadowBG);
  pass.draw(6, iconCount);

  pass.setIndexBuffer?.(gpu.meshIdxBuf, "uint32");
  pass.setPipeline(gpu.meshDepthPipe);
  pass.setBindGroup(0, gpu.meshDepthBG);
  for (const [i, rg] of gpu.ranges.entries()) {
    pass.drawIndexed?.(rg.indexCount, 1, rg.indexStart, 0, i);
  }
  pass.setPipeline(gpu.meshPipe);
  pass.setBindGroup(0, gpu.meshBG);
  for (const [i, rg] of gpu.ranges.entries()) {
    pass.drawIndexed?.(rg.indexCount, 1, rg.indexStart, 0, i);
  }
  pass.end();
  gpu.device.queue.submit([enc.finish()]);
}

export interface Chrome3DSurfaceHostOptions {
  readonly canvas: HTMLCanvasElement;
  readonly resizeTarget: Element;
  readonly pack: ToolbarMeshPack;
  readonly initialGpu: ToolbarGpuState;
  readonly maxDtSec?: number;
  readonly onResize: () => void;
  readonly onThemeChange: () => void;
  readonly onFrame: (gpu: ToolbarGpuState, dt: number) => boolean;
}

/**
 * Shared WebGPU chrome surface lifecycle host for `Toolbar3DRenderer` and `Logo3DRenderer`:
 * manages GPU device-lost recovery, 4× MSAA targets, ResizeObserver, theme observers, and demand-driven rAF loop.
 */
export class Chrome3DSurfaceHost {
  private gpu: ToolbarGpuState | null;
  private msaa: MsaaTargets | null = null;
  private readonly recovery: { dispose: () => void };
  private readonly resizeObserver: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private readonly mediaDark: MediaQueryList | null;
  private readonly maxDtSec: number;
  private rafId: number | null = null;
  private lastTs = 0;
  disposed = false;

  constructor(private readonly opts: Chrome3DSurfaceHostOptions) {
    this.gpu = opts.initialGpu;
    this.maxDtSec = opts.maxDtSec ?? 0.033;
    this.recovery = watchToolbarGpuRecovery({
      canvas: opts.canvas,
      pack: opts.pack,
      initialGpu: opts.initialGpu,
      onLost: () => this.releaseGpuResources(),
      onRecovered: (next) => {
        this.gpu = next;
        this.wake();
      },
    });
    this.resizeObserver = new ResizeObserver(() => opts.onResize());
    this.resizeObserver.observe(opts.resizeTarget);
    this.themeObserver = new MutationObserver(() => opts.onThemeChange());
    this.themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    this.mediaDark =
      typeof globalThis.matchMedia === "function" ? globalThis.matchMedia("(prefers-color-scheme: dark)") : null;
    this.mediaDark?.addEventListener("change", this.handleThemeChange);
  }

  wake(): void {
    if (this.disposed || this.rafId !== null) return;
    this.lastTs = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
  }

  submit(gpu: ToolbarGpuState, globalsData: Float32Array, instData: Float32Array, iconCount: number): void {
    gpu.device.queue.writeBuffer(gpu.globalsBuf, 0, globalsData);
    gpu.device.queue.writeBuffer(gpu.instBuf, 0, instData);
    this.msaa = ensureMsaaTargets(gpu, this.msaa, this.opts.canvas.width, this.opts.canvas.height);
    encodeToolbarFrame(gpu, this.msaa, iconCount);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.rafId !== null) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.resizeObserver.disconnect();
    this.themeObserver.disconnect();
    this.mediaDark?.removeEventListener("change", this.handleThemeChange);
    this.recovery.dispose();
    this.releaseGpuResources();
  }

  private readonly handleThemeChange = (): void => this.opts.onThemeChange();

  private readonly tick = (now: number): void => {
    this.rafId = null;
    const gpu = this.gpu;
    if (this.disposed || !gpu) return;
    const dt = Math.min(this.maxDtSec, Math.max(0.001, (now - this.lastTs) / 1000));
    this.lastTs = now;
    if (this.opts.onFrame(gpu, dt)) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  private releaseGpuResources(): void {
    this.msaa?.color.destroy();
    this.msaa?.depth.destroy();
    this.msaa = null;
    if (this.gpu) {
      disposeToolbarGpuState(this.gpu);
      this.gpu = null;
    }
  }
}
