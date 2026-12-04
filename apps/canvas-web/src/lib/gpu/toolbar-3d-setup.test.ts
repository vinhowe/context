import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { buildContextLogoMeshPack, buildToolbarMeshPack } from "./toolbar-3d-mesh.ts";
import { createToolbarGpuState, disposeToolbarGpuState, watchToolbarGpuRecovery } from "./toolbar-3d-setup.ts";
import { SHADOW_ATLAS_GRID, type ToolbarGpuState } from "./toolbar-3d-types.ts";

function installMockWebGpu() {
  const counts = {
    requestAdapter: 0,
    requestDevice: 0,
    createShaderModule: 0,
    destroyDevice: 0,
    destroyResource: 0,
  };
  const lostResolvers: ((info: { reason?: string; message?: string }) => void)[] = [];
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
  const makeDevice = () => {
    let resolveLost!: (info: { reason?: string; message?: string }) => void;
    const lost = new Promise<{ reason?: string; message?: string }>((r) => {
      resolveLost = r;
    });
    lostResolvers.push(resolveLost);
    return {
      lost,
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
  };
  const gpu = {
    requestAdapter: () => {
      counts.requestAdapter++;
      return Promise.resolve({
        requestDevice: () => {
          counts.requestDevice++;
          return Promise.resolve(makeDevice());
        },
      });
    },
    getPreferredCanvasFormat: () => "bgra8unorm",
  };
  const prevDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, "gpu");
  Object.defineProperty(globalThis.navigator, "gpu", { value: gpu, configurable: true, writable: true });
  return {
    counts,
    triggerDeviceLost: (idx: number, info: { reason?: string; message?: string }) => {
      lostResolvers[idx]?.(info);
    },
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
      const pack = buildContextLogoMeshPack();
      const [g1, g2] = await Promise.all([
        createToolbarGpuState(makeMockCanvas(), pack),
        createToolbarGpuState(makeMockCanvas(), pack),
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

  void it("recovers both 3D chrome surfaces onto one new shared device on device.lost and trips breaker after 3 losses", async () => {
    const mock = installMockWebGpu();
    const prevErr = console.error;
    console.error = () => undefined;
    try {
      const pack = buildContextLogoMeshPack();
      const c1 = makeMockCanvas();
      const c2 = makeMockCanvas();
      const state: { g1: ToolbarGpuState | null; g2: ToolbarGpuState | null } = {
        g1: await createToolbarGpuState(c1, pack),
        g2: await createToolbarGpuState(c2, pack),
      };
      assert.ok(state.g1 && state.g2);

      let resolveRec1: (() => void) | null = null;
      let resolveRec2: (() => void) | null = null;
      let lost1 = 0;
      let lost2 = 0;
      const r1 = watchToolbarGpuRecovery({
        canvas: c1,
        pack,
        initialGpu: state.g1,
        delayMs: () => 0,
        onLost: () => {
          lost1 += 1;
          if (state.g1) disposeToolbarGpuState(state.g1);
          state.g1 = null;
        },
        onRecovered: (next) => {
          state.g1 = next;
          resolveRec1?.();
        },
      });
      const r2 = watchToolbarGpuRecovery({
        canvas: c2,
        pack,
        initialGpu: state.g2,
        delayMs: () => 0,
        onLost: () => {
          lost2 += 1;
          if (state.g2) disposeToolbarGpuState(state.g2);
          state.g2 = null;
        },
        onRecovered: (next) => {
          state.g2 = next;
          resolveRec2?.();
        },
      });

      // 3 transient losses each rebuild both surfaces onto a single shared GPUDevice.
      for (let i = 0; i < 3; i++) {
        const p1 = new Promise<void>((r) => {
          resolveRec1 = r;
        });
        const p2 = new Promise<void>((r) => {
          resolveRec2 = r;
        });
        mock.triggerDeviceLost(i, { reason: "unknown", message: "Instance dropped" });
        await Promise.all([p1, p2]);
        assert.notEqual(state.g1, null);
        assert.notEqual(state.g2, null);
        assert.equal(state.g1.device, state.g2.device, "recovered toolbar + logo must coalesce onto one shared device");
        assert.equal(mock.counts.requestDevice, i + 2);
      }

      // 4th loss trips the breaker instead of requesting another device.
      mock.triggerDeviceLost(3, { reason: "unknown", message: "Instance dropped" });
      await Promise.resolve();
      await Promise.resolve();
      assert.equal(lost1, 4);
      assert.equal(lost2, 4);
      assert.equal(state.g1, null);
      assert.equal(state.g2, null);
      assert.equal(mock.counts.requestDevice, 4);
      r1.dispose();
      r2.dispose();
    } finally {
      console.error = prevErr;
      mock.restore();
    }
  });

  void it("fits all 12 toolbar-icons-bezier.json icons inside the 4x4 shadow atlas grid", () => {
    const raw = readFileSync(new URL("./toolbar-icons-bezier.json", import.meta.url), "utf8");
    const pack = buildToolbarMeshPack(raw);
    assert.deepEqual(
      pack.icons.map((ic) => ic.id),
      ["select", "lasso", "hand", "text", "card", "section", "connector", "ink", "eraser", "media", "website", "plus"],
    );
    assert.ok(pack.vertCount > 5_000, "bundled toolbar mesh should generate > 5000 vertices");
    assert.ok(
      pack.icons.length <= SHADOW_ATLAS_GRID * SHADOW_ATLAS_GRID,
      `atlas ${SHADOW_ATLAS_GRID}x${SHADOW_ATLAS_GRID} must fit all ${pack.icons.length} icons`,
    );
  });
});
