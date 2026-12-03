import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildContextLogoAsset } from "./context-logo-3d-asset.ts";
import { createToolbarGpuState, disposeToolbarGpuState } from "./toolbar-3d-setup.ts";

function installMockWebGpu() {
  const counts = {
    requestAdapter: 0,
    requestDevice: 0,
    createShaderModule: 0,
    destroyDevice: 0,
    destroyResource: 0,
  };
  const noopBuf = {
    destroy: () => {
      counts.destroyResource++;
    },
  };
  const noopTex = {
    createView: () => ({}),
    destroy: () => {
      counts.destroyResource++;
    },
  };
  const noopPipe = { getBindGroupLayout: () => ({}) };
  const noopEnc = {
    beginRenderPass: () => ({ setPipeline() {}, setBindGroup() {}, draw() {}, end() {} }),
    beginComputePass: () => ({ setPipeline() {}, setBindGroup() {}, dispatchWorkgroups() {}, end() {} }),
    finish: () => ({}),
  };
  const device = {
    lost: new Promise<unknown>(() => undefined),
    queue: { writeBuffer() {}, submit() {} },
    createShaderModule: () => {
      counts.createShaderModule++;
      return {};
    },
    createRenderPipeline: () => noopPipe,
    createComputePipeline: () => noopPipe,
    createBuffer: () => noopBuf,
    createTexture: () => noopTex,
    createSampler: () => ({}),
    createBindGroup: () => ({}),
    createCommandEncoder: () => noopEnc,
    destroy: () => {
      counts.destroyDevice++;
    },
  };
  const gpu = {
    requestAdapter: () => {
      counts.requestAdapter++;
      return Promise.resolve({
        requestDevice: () => {
          counts.requestDevice++;
          return Promise.resolve(device);
        },
      });
    },
    getPreferredCanvasFormat: () => "bgra8unorm",
  };
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "gpu");
  Object.defineProperty(globalThis.navigator, "gpu", { value: gpu, configurable: true, writable: true });
  return {
    counts,
    restore: () => {
      if (prevDescriptor) Object.defineProperty(globalThis.navigator, "gpu", prevDescriptor);
      else delete (globalThis.navigator as unknown as { gpu?: unknown }).gpu;
    },
  };
}

function makeMockCanvas(): HTMLCanvasElement {
  return {
    getContext: (kind: string) =>
      kind === "webgpu" ? { configure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) } : null,
  } as unknown as HTMLCanvasElement;
}

void describe("shared chrome WebGPU device (toolbar-3d-setup)", () => {
  void it("coalesces concurrent toolbar + logo creation onto one GPUDevice and ref-counts disposal", async () => {
    const mock = installMockWebGpu();
    try {
      const asset = buildContextLogoAsset();
      const [g1, g2] = await Promise.all([
        createToolbarGpuState(makeMockCanvas(), asset),
        createToolbarGpuState(makeMockCanvas(), asset),
      ]);
      assert.ok(g1 && g2, "both surfaces should acquire GPU state");
      assert.equal(g1.device, g2.device, "toolbar and logo must share one GPUDevice");
      assert.equal(g1.meshPipe, g2.meshPipe, "toolbar and logo must share compiled render pipelines");
      assert.equal(mock.counts.requestDevice, 1, "only one chrome GPUDevice should be requested");
      assert.equal(mock.counts.createShaderModule, 2, "bake + mesh WGSL should compile once total");

      disposeToolbarGpuState(g1);
      assert.equal(mock.counts.destroyDevice, 0, "shared device must stay alive while another surface holds a ref");
      disposeToolbarGpuState(g1); // idempotent double-dispose guard
      assert.equal(mock.counts.destroyDevice, 0, "duplicate dispose must not underflow refCount");

      disposeToolbarGpuState(g2);
      assert.equal(mock.counts.destroyDevice, 1, "shared device should destroy once the last surface disposes");
    } finally {
      mock.restore();
    }
  });
});
