import { type GpuTexture, TEX_RENDER_ATTACHMENT, type ToolbarGpuState } from "#lib/gpu/toolbar-3d-types";

export interface MsaaTargets {
  readonly color: GpuTexture;
  readonly depth: GpuTexture;
  readonly width: number;
  readonly height: number;
}

export function ensureMsaaTargets(
  gpu: ToolbarGpuState,
  current: MsaaTargets | null,
  width: number,
  height: number,
): MsaaTargets {
  if (current && current.width === width && current.height === height) return current;
  current?.color.destroy();
  current?.depth.destroy();
  const color = gpu.device.createTexture({
    size: [width, height],
    sampleCount: 4,
    format: gpu.format,
    usage: TEX_RENDER_ATTACHMENT,
  });
  const depth = gpu.device.createTexture({
    size: [width, height],
    sampleCount: 4,
    format: "depth24plus",
    usage: TEX_RENDER_ATTACHMENT,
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

  pass.setVertexBuffer(0, gpu.meshVertBuf);
  pass.setIndexBuffer(gpu.meshIdxBuf, "uint32");
  pass.setPipeline(gpu.meshDepthPipe);
  pass.setBindGroup(0, gpu.meshDepthBG);
  for (let i = 0; i < gpu.ranges.length; i++) {
    const rg = gpu.ranges[i]!;
    pass.drawIndexed(rg.indexCount, 1, rg.indexStart, 0, i);
  }
  pass.setPipeline(gpu.meshPipe);
  pass.setBindGroup(0, gpu.meshBG);
  for (let i = 0; i < gpu.ranges.length; i++) {
    const rg = gpu.ranges[i]!;
    pass.drawIndexed(rg.indexCount, 1, rg.indexStart, 0, i);
  }
  pass.end();
  gpu.device.queue.submit([enc.finish()]);
}
