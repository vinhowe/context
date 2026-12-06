import type { ToolbarGpuState } from "#lib/gpu/toolbar-3d-types";
import { type GpuTextureLike, TEX_USAGE_RENDER_TARGET } from "#lib/gpu/webgpu-types";

export interface MsaaTargets {
  readonly color: GpuTextureLike;
  readonly depth: GpuTextureLike;
  readonly width: number;
  readonly height: number;
}

export function ensureMsaaTargets(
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

export function encodeToolbarFrame(gpu: ToolbarGpuState, msaa: MsaaTargets, iconCount: number): void {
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
