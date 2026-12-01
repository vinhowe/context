import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobBytesResult, BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { ImagePass } from "./image-pass.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import type { FrameView } from "./types.ts";
import type { GpuBufferLike, GpuDeviceLike } from "./webgpu-types.ts";

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function packU23(val: number): number {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = val & 0x007f_ffff;
  return new Float32Array(buf)[0] ?? 0;
}

function makeMinimalDevice(): { device: GpuDeviceLike; uniformBuf: GpuBufferLike } {
  const uniformBuf: GpuBufferLike = { size: 32, destroy: () => undefined };
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 2048 },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: (idx) => ({ groupLayout: idx }) }),
    createBuffer: ({ size }) => ({ size, destroy: () => undefined }),
    createTexture: (desc) => ({
      width: desc.size[0],
      height: desc.size[1],
      createView: () => ({}),
      destroy: () => undefined,
    }),
    createSampler: () => ({}),
    createBindGroup: (desc) => desc,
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
  return { device, uniformBuf };
}

function makeQuadArray(texIds: number[]): Float32Array {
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
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 800,
    viewportH: 600,
    dpr: 1,
    isDark: false,
    rects: new Float32Array(0),
    inkSegments: new Float32Array(0),
    drawOps: new Float32Array(0),
    glyphs: new Float32Array(0),
    slugCurves: new Float32Array(0),
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads,
    imageAssets,
    imageAssetsEpoch: 1n,
    reticle: null,
  };
}

void describe("ImagePass status reporting", () => {
  void it("reports media asset status transitions to onAssetStatusChange and re-reports on context change", async () => {
    const { device, uniformBuf } = makeMinimalDevice();
    const shaOk = "1".repeat(64);
    const shaMiss = "2".repeat(64);
    const events: { sha: string; page: number | undefined; status: string }[] = [];
    const onAssetStatusChange = (sha: string, page: number | undefined, status: string): void => {
      events.push({ sha, page, status });
    };

    const pass = new ImagePass(device, "bgra8unorm", uniformBuf, {
      blobCache: {
        getImageBitmap: (sha: string): Promise<ImageBitmapResult> =>
          Promise.resolve(
            sha === shaOk
              ? { status: "loaded", bitmap: { width: 32, height: 32, close: () => undefined } }
              : { status: "missing" },
          ),
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
      mediaContext: {
        boardId: "b1",
        isGuest: false,
        onAssetStatusChange,
      },
    });

    const quads = makeQuadArray([1, 2]);
    const assets: ImageAssetDescriptor[] = [
      {
        texture_id: 1,
        kind: "media_image",
        sha256: shaOk,
        world_width: 100,
        world_height: 80,
        target_px_w: 100,
        target_px_h: 80,
      },
      {
        texture_id: 2,
        kind: "media_image",
        sha256: shaMiss,
        world_width: 100,
        world_height: 80,
        target_px_w: 100,
        target_px_h: 80,
      },
    ];
    pass.prepare(makeFrame(quads, assets));
    await flushMicrotasks();
    assert.deepEqual(
      events.filter((e) => e.sha === shaOk),
      [
        { sha: shaOk, page: undefined, status: "loading" },
        { sha: shaOk, page: undefined, status: "loaded" },
      ],
    );
    assert.deepEqual(
      events.filter((e) => e.sha === shaMiss),
      [
        { sha: shaMiss, page: undefined, status: "loading" },
        { sha: shaMiss, page: undefined, status: "missing" },
      ],
    );

    events.length = 0;
    pass.prepare(makeFrame(quads, assets));
    assert.equal(events.length, 0);

    pass.setMediaContext({
      boardId: "b2",
      isGuest: false,
      onAssetStatusChange,
    });
    const firstAsset = assets[0];
    assert.ok(firstAsset);
    pass.prepare(makeFrame(quads, [firstAsset]));
    assert.deepEqual(events.slice(), [{ sha: shaOk, page: undefined, status: "loaded" }]);
    pass.dispose();
  });

  void it("retries missing blobs after the 4s cooldown matching MetalImagePass", async () => {
    const { device, uniformBuf } = makeMinimalDevice();
    const shaRetry = "3".repeat(64);
    let now = 10_000;
    let available = false;
    let fetches = 0;
    const events: string[] = [];

    const pass = new ImagePass(device, "bgra8unorm", uniformBuf, {
      missingRetryCooldownMs: 4000,
      nowMs: () => now,
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> => {
          fetches += 1;
          return Promise.resolve(
            available
              ? { status: "loaded", bitmap: { width: 32, height: 32, close: () => undefined } }
              : { status: "missing" },
          );
        },
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
      mediaContext: {
        boardId: "b-retry",
        isGuest: false,
        onAssetStatusChange: (_sha, _page, status) => {
          events.push(status);
        },
      },
    });

    const quads = makeQuadArray([1]);
    const assets: ImageAssetDescriptor[] = [
      {
        texture_id: 1,
        kind: "media_image",
        sha256: shaRetry,
        world_width: 100,
        world_height: 80,
        target_px_w: 100,
        target_px_h: 80,
      },
    ];
    pass.prepare(makeFrame(quads, assets));
    await flushMicrotasks();
    assert.equal(fetches, 1);
    assert.deepEqual(events, ["loading", "missing"]);

    available = true;
    now = 13_999;
    pass.prepare(makeFrame(quads, assets));
    await flushMicrotasks();
    assert.equal(fetches, 1, "must stay cached before 4000ms cooldown expires");

    now = 14_000;
    pass.prepare(makeFrame(quads, assets));
    await flushMicrotasks();
    assert.equal(fetches, 2, "must retry fetch once 4000ms cooldown elapses");
    assert.deepEqual(events, ["loading", "missing", "loading", "loaded"]);
    pass.dispose();
  });
});
