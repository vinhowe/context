import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { ImagePass } from "./image-pass.ts";
import { createFakeGpuDevice, flushMicrotasks, makeImageQuadArray, makeTestFrame } from "./test-harness.ts";
import type { GpuPassLike } from "./webgpu-types.ts";

const makeFrame = (imageQuads: Float32Array, imageAssets: ImageAssetDescriptor[]) =>
  makeTestFrame({ imageQuads, imageAssets, imageAssetsEpoch: 1n });

void describe("ImagePass hot-path reuse", () => {
  void it("takes zero-upload fast path on empty frames and updates bind groups on format rebind", async () => {
    const gpu = createFakeGpuDevice({ maxTextureDimension2D: 2048 });
    const { device, uniformBuf } = gpu;
    const getWriteBufferCalls = () => gpu.writes.length;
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
    const oneQuad = makeFrame(makeImageQuadArray([1]), [asset]);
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
