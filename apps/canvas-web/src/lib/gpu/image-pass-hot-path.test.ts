import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { ImagePass } from "./image-pass.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import type { FrameView } from "./types.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuPassLike } from "./webgpu-types.ts";

function packU23(val: number): number {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = val & 0x007f_ffff;
  return new Float32Array(buf)[0] ?? 0;
}

function makeQuadArray(texIds: readonly number[]): Float32Array {
  const out = new Float32Array(texIds.length * IMAGE_FLOATS_PER_QUAD);
  for (let i = 0; i < texIds.length; i++) {
    const base = i * IMAGE_FLOATS_PER_QUAD;
    out[base + 2] = 100;
    out[base + 3] = 80;
    out[base + 6] = 1;
    out[base + 7] = 1;
    out[base + 11] = packU23(texIds[i] ?? 0);
    out[base + 15] = 1;
  }
  return out;
}

function makeFrame(imageQuads: Float32Array, imageAssets: ImageAssetDescriptor[]): FrameView {
  const z = new Float32Array(0);
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 800,
    viewportH: 600,
    dpr: 1,
    isDark: false,
    rects: z,
    inkSegments: z,
    drawOps: z,
    glyphs: z,
    slugCurves: z,
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads,
    imageAssets,
    imageAssetsEpoch: 1n,
    reticle: null,
  };
}

function makeFakeDevice() {
  let writeBufferCalls = 0;
  let bindGroupCounter = 0;
  const uniformBuf: GpuBufferLike = { size: 32, destroy: () => undefined };
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 2048 },
    queue: {
      writeBuffer: () => {
        writeBufferCalls++;
      },
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: (idx) => ({ idx }) }),
    createBuffer: ({ size }) => ({ size, destroy: () => undefined }),
    createTexture: (desc) => ({
      width: desc.size[0],
      height: desc.size[1],
      createView: () => ({}),
      destroy: () => undefined,
    }),
    createSampler: () => ({}),
    createBindGroup: (desc) => ({ id: ++bindGroupCounter, desc }),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => undefined,
        setBindGroup: () => undefined,
        draw: () => undefined,
        end: () => undefined,
      }),
      finish: () => ({}),
    }),
    destroy: () => undefined,
  };
  return { device, uniformBuf, getWriteBufferCalls: () => writeBufferCalls };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

void describe("ImagePass hot-path reuse", () => {
  void it("takes zero-upload fast path on empty frames and updates bind groups on format rebind", async () => {
    const { device, uniformBuf, getWriteBufferCalls } = makeFakeDevice();
    const bitmap: ImageBitmap = { width: 64, height: 64, close: () => undefined };
    const blobCache = {
      getImageBitmap: (): Promise<ImageBitmapResult> => Promise.resolve({ status: "loaded", bitmap }),
      getBlobBytes: () => Promise.resolve({ status: "missing" } as const),
      dispose: () => undefined,
    } as unknown as BlobCache;
    const pdfRasterizer = { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer;
    const pass = new ImagePass(device, "bgra8unorm", uniformBuf, { blobCache, pdfRasterizer });

    const empty = makeFrame(new Float32Array(0), []);
    const afterInitWrites = getWriteBufferCalls();
    pass.prepare(empty);
    pass.prepare(empty);
    assert.equal(getWriteBufferCalls(), afterInitWrites, "empty frames must never upload quad staging buffers");

    const asset: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: "a".repeat(64),
      world_width: 100,
      world_height: 80,
      target_px_w: 64,
      target_px_h: 64,
    };
    const oneQuad = makeFrame(makeQuadArray([1]), [asset]);
    pass.prepare(oneQuad);
    await flushMicrotasks();
    pass.prepare(oneQuad);

    const seenGroups: unknown[] = [];
    const recordPass = (): GpuPassLike => ({
      setPipeline: () => undefined,
      setBindGroup: (idx, group) => {
        if (idx === 1) seenGroups.push(group);
      },
      draw: () => undefined,
      end: () => undefined,
    });
    pass.encode(recordPass(), 0, 1);
    const sdrGroup = seenGroups[0];
    assert.ok(sdrGroup, "loaded image should bind texture group");

    // Rebinding swapchain format invalidates cached ResolvedSlot bindGroup references cleanly.
    pass.setTargetFormat("rgba16float");
    pass.prepare(oneQuad);
    pass.encode(recordPass(), 0, 1);
    assert.notEqual(seenGroups[1], sdrGroup, "format rebind must refresh cached texture bindGroup");

    // Transitioning back to an empty frame clears active state without throwing or uploading.
    const writesBeforeEmpty = getWriteBufferCalls();
    pass.prepare(empty);
    pass.prepare(empty);
    assert.equal(getWriteBufferCalls(), writesBeforeEmpty);
    pass.dispose();
  });
});
