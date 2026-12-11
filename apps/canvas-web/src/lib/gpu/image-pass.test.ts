import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobBytesResult, BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfPageBitmapRequest, PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { ImagePass } from "./image-pass.ts";
import {
  IMAGE_FLAG_BORDER,
  IMAGE_FLAG_LOCKED,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_LOADING,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import {
  createFakeGpuDevice,
  type FakeGpuHarness,
  makeImageQuadArray,
  makeTestFrame,
  packU23,
} from "./test-harness.ts";
import { TEX_USAGE_COPY_DST, TEX_USAGE_RENDER_TARGET, TEX_USAGE_SAMPLED } from "./webgpu-helpers.ts";
import type { FrameView } from "./types.ts";

const makeFakeGpu = () => createFakeGpuDevice({ maxTextureDimension2D: 2048 });
const makeFrame = (imageQuads: Float32Array, imageAssets: ImageAssetDescriptor[]) =>
  makeTestFrame({ imageQuads, imageAssets, imageAssetsEpoch: 1n });

function makeBitmap(w: number, h: number, counter: { closed: number }): ImageBitmap {
  return {
    width: w,
    height: h,
    close: () => {
      counter.closed++;
    },
  };
}

function imgAsset(texture_id: number, sha256: string): ImageAssetDescriptor {
  return {
    texture_id,
    kind: "media_image",
    sha256,
    world_width: 100,
    world_height: 80,
    target_px_w: 100,
    target_px_h: 80,
  };
}

function widgetAsset(texture_id: number, data_url: string): ImageAssetDescriptor {
  return {
    texture_id,
    kind: "widget_snapshot",
    data_url,
    world_width: 100,
    world_height: 80,
    target_px_w: 100,
    target_px_h: 80,
  };
}

async function tick(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

function pdfAsset(sha256: string, target_px_w: number, target_px_h: number): ImageAssetDescriptor {
  return {
    texture_id: 1,
    kind: "media_pdf_page",
    sha256,
    page_index: 0,
    world_width: 300,
    world_height: 400,
    target_px_w,
    target_px_h,
  };
}

function makePass(
  gpu: FakeGpuHarness,
  opts: {
    getImageBitmap?: (sha: string) => Promise<ImageBitmapResult>;
    getBlobBytes?: () => Promise<BlobBytesResult>;
    pendingPdf?: PdfPageBitmapRequest[];
    extra?: Record<string, unknown>;
  } = {},
): ImagePass {
  const blobCache = {
    getImageBitmap: opts.getImageBitmap ?? (() => Promise.resolve({ status: "missing" } as const)),
    getBlobBytes: opts.getBlobBytes ?? (() => Promise.resolve({ status: "missing" } as const)),
    dispose: () => undefined,
  } as unknown as BlobCache;
  const pdfRasterizer = {
    requestPageBitmap: (req: PdfPageBitmapRequest) => opts.pendingPdf?.push(req),
    dispose: () => undefined,
  } as unknown as PdfRasterizer;
  return new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, { blobCache, pdfRasterizer, ...opts.extra });
}

void describe("ImagePass", () => {
  void it("batches contiguous texture runs, patches effective_flags without mutating WASM input, and clamps usages", async () => {
    const gpu = makeFakeGpu();
    const closed = { closed: 0 };
    let readyCount = 0;
    let resolveAllReady!: () => void;
    const allReady = new Promise<void>((r) => {
      resolveAllReady = r;
    });
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    const shaMissing = "c".repeat(64);

    const pass = makePass(gpu, {
      getImageBitmap: (sha) => {
        if (sha === shaA) return Promise.resolve({ status: "loaded", bitmap: makeBitmap(64, 64, closed) });
        if (sha === shaB) return Promise.resolve({ status: "loaded", bitmap: makeBitmap(32, 32, closed) });
        return Promise.resolve({ status: "missing" });
      },
      extra: {
        mediaContext: {
          onAssetReady: () => {
            readyCount++;
            if (readyCount === 3) resolveAllReady();
          },
        },
      },
    });

    assert.deepEqual(gpu.samplerConfigs[0], {
      magFilter: "linear",
      minFilter: "linear",
      mipmapFilter: "linear",
      addressModeU: "clamp-to-edge",
      addressModeV: "clamp-to-edge",
    });
    assert.equal(gpu.textures[0]!.usage, TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST);

    const rawQuads = makeImageQuadArray([
      { texId: 1, flags: IMAGE_FLAG_LOCKED | IMAGE_FLAG_BORDER },
      { texId: 1, flags: IMAGE_FLAG_BORDER },
      { texId: 2, flags: 0 },
      { texId: 1, flags: 0 },
      { texId: 3, flags: IMAGE_FLAG_LOCKED },
    ]);
    const origFlag0 = packU23(IMAGE_FLAG_LOCKED | IMAGE_FLAG_BORDER);
    const assets: ImageAssetDescriptor[] = [imgAsset(1, shaA), imgAsset(2, shaB), imgAsset(3, shaMissing)];

    pass.prepare(makeFrame(rawQuads, assets));
    assert.equal(rawQuads[10], origFlag0);
    assert.equal(gpu.lastStorageQuads![10], IMAGE_FLAG_LOCKED | IMAGE_FLAG_BORDER | IMAGE_STATE_LOADING);

    await allReady;
    assert.equal(readyCount, 3);
    pass.prepare(makeFrame(rawQuads, assets));
    assert.equal(gpu.lastStorageQuads![10], IMAGE_FLAG_LOCKED | IMAGE_FLAG_BORDER | IMAGE_STATE_TEXTURE);
    assert.equal(gpu.lastStorageQuads![4 * 16 + 10], IMAGE_FLAG_LOCKED | IMAGE_STATE_MISSING);
    assert.equal(gpu.textures[1]!.usage, TEX_USAGE_SAMPLED | TEX_USAGE_COPY_DST | TEX_USAGE_RENDER_TARGET);
    assert.deepEqual(
      gpu.copies.map((c) => Boolean(c.premult)),
      [true, true],
    );

    const rec = gpu.recordPass();
    pass.encode(rec.pass, 0, 5);
    assert.equal(rec.draws.length, 4);
    assert.deepEqual(
      rec.draws.map((d) => [d.instanceCount, d.firstInstance]),
      [
        [2, 0],
        [1, 2],
        [1, 3],
        [1, 4],
      ],
    );
    assert.equal(rec.draws[0]!.bindGroup1, rec.draws[2]!.bindGroup1);
    assert.notEqual(rec.draws[0]!.bindGroup1, rec.draws[1]!.bindGroup1);
    pass.dispose();
  });

  void it("retains prior PDF texture while a higher-resolution zoom bucket rasterizes", async () => {
    const gpu = makeFakeGpu();
    const closed = { closed: 0 };
    const shaPdf = "d".repeat(64);
    const pendingPdf: PdfPageBitmapRequest[] = [];
    let readyCount = 0;

    const pass = makePass(gpu, {
      pendingPdf,
      getBlobBytes: () =>
        Promise.resolve({
          status: "loaded",
          mime: "application/pdf",
          bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
        }),
      extra: { mediaContext: { onAssetReady: () => readyCount++ } },
    });

    const quads = makeImageQuadArray([{ texId: 1 }]);
    const lowDesc = pdfAsset(shaPdf, 300, 400);
    pass.prepare(makeFrame(quads, [lowDesc]));
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_LOADING);
    await tick();
    assert.equal(pendingPdf.length, 1);

    pendingPdf[0]!.onReady(makeBitmap(384, 512, closed));
    await tick();
    assert.equal(readyCount, 1);

    const hiDesc = pdfAsset(shaPdf, 900, 1200);
    pass.prepare(makeFrame(quads, [hiDesc]));
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_TEXTURE);
    const recMidZoom = gpu.recordPass();
    pass.encode(recMidZoom.pass, 0, 1);

    await tick();
    assert.equal(pendingPdf.length, 2);
    pendingPdf[1]!.onReady(makeBitmap(1152, 1536, closed));
    await tick();
    assert.equal(readyCount, 2);

    pass.prepare(makeFrame(quads, [hiDesc]));
    const recAfterZoom = gpu.recordPass();
    pass.encode(recAfterZoom.pass, 0, 1);
    assert.notEqual(recMidZoom.draws[0]!.bindGroup1, recAfterZoom.draws[0]!.bindGroup1);
    pass.dispose();
  });

  void it("validates widget_snapshot data_urls and cleans up textures/bitmaps on dispose()", async () => {
    const gpu = makeFakeGpu();
    const closed = { closed: 0 };
    let resolveDecode!: (b: ImageBitmap) => void;
    let decodeCalls = 0;

    const pass = makePass(gpu, {
      extra: {
        createImageBitmapImpl: () => {
          decodeCalls++;
          return new Promise((res) => {
            resolveDecode = res;
          });
        },
      },
    });

    const quads = makeImageQuadArray([{ texId: 1 }, { texId: 2 }]);
    const assets: ImageAssetDescriptor[] = [
      widgetAsset(1, "data:image/png;base64,AQID"),
      widgetAsset(2, "data:image/svg+xml,<svg><script>alert(1)</script></svg>"),
    ];
    pass.prepare(makeFrame(quads, assets));
    assert.equal(decodeCalls, 1);
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_LOADING);
    assert.equal(gpu.lastStorageQuads![16 + 10], IMAGE_STATE_CORRUPT);

    pass.dispose();
    resolveDecode(makeBitmap(40, 40, closed));
    await tick();
    assert.equal(closed.closed, 1);
    assert.equal(gpu.textures[0]!.destroyed, true);
    assert.equal(gpu.destroyedBuffers, 2);
  });

  void it("keys widget_snapshot by data_url_hash and fetches data_url lazily only on cold cache miss", async () => {
    const gpu = makeFakeGpu();
    const closed = { closed: 0 };
    let dataUrlReads = 0;
    let decodeCalls = 0;

    const pass = makePass(gpu, {
      extra: {
        mediaContext: {
          getImageAssetDataUrl: (tid: number) => {
            dataUrlReads += 1;
            return tid === 7 ? "data:image/png;base64,AQID" : null;
          },
        },
        createImageBitmapImpl: () => {
          decodeCalls += 1;
          return Promise.resolve(makeBitmap(64, 48, closed));
        },
      },
    });

    const quads = makeImageQuadArray([{ texId: 7 }]);
    const hashOnlyDesc: ImageAssetDescriptor = {
      texture_id: 7,
      kind: "widget_snapshot",
      data_url_hash: 9_007_199_254_740_123,
      world_width: 240,
      world_height: 160,
      target_px_w: 240,
      target_px_h: 160,
    };

    pass.prepare(makeFrame(quads, [hashOnlyDesc]));
    assert.equal(dataUrlReads, 1);
    assert.equal(decodeCalls, 1);
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_LOADING);

    await tick();
    // Subsequent frames with the same hash hit the GPU cache in O(1) with zero lazy reads.
    pass.prepare(makeFrame(quads, [hashOnlyDesc]));
    pass.prepare(makeFrame(quads, [hashOnlyDesc]));
    assert.equal(dataUrlReads, 1);
    assert.equal(decodeCalls, 1);
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_TEXTURE);

    pass.dispose();
  });

  void it("preserves in-flight photo loads across tile bakes and tiled composite frames", async () => {
    const gpu = makeFakeGpu();
    let fetchCount = 0;
    let resolveLoad!: (res: ImageBitmapResult) => void;
    const pass = makePass(gpu, {
      getImageBitmap: () => {
        fetchCount += 1;
        return new Promise<ImageBitmapResult>((r) => {
          resolveLoad = r;
        });
      },
    });
    const sha = "a".repeat(64);
    const desc: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: sha,
      world_width: 200,
      world_height: 150,
      target_px_w: 200,
      target_px_h: 150,
    };
    // Tile bake starts loading the photo.
    pass.prepare(makeFrame(makeImageQuadArray([{ texId: 1 }]), [desc]), true);
    assert.equal(fetchCount, 1);
    // An empty tile bake and a tiled composite frame (0 direct image quads, non-empty tileCompositeQuads)
    // must NOT clear or cancel the in-flight photo load.
    pass.prepare(makeFrame(new Float32Array(0), []), true);
    const compositeFrame: FrameView = {
      ...makeFrame(new Float32Array(0), []),
      tileCompositeQuads: new Float32Array(12),
    };
    pass.prepare(compositeFrame);
    // Re-baking the photo tile while still in flight must NOT re-trigger a duplicate fetch.
    pass.prepare(makeFrame(makeImageQuadArray([{ texId: 1 }]), [desc]), true);
    assert.equal(fetchCount, 1);

    resolveLoad({ status: "loaded", bitmap: makeBitmap(64, 64, { closed: 0 }) });
    await tick();
    pass.prepare(makeFrame(makeImageQuadArray([{ texId: 1 }]), [desc]), true);
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_TEXTURE);
    pass.dispose();
  });
});
