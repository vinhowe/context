import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobBytesResult, BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { ImageTextureCache, snapshotCacheKey } from "./image-assets.ts";
import { ImagePass } from "./image-pass.ts";
import {
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import {
  collectVisibleAssetKeys,
  estimateTextureVramBytes,
  PhotoLodScheduler,
  selectPhotoLodBucket,
  upgradePhotoLodBucketIfNeeded,
} from "./photo-lod.ts";
import type { FrameView } from "./types.ts";
import type { GpuBufferLike, GpuDeviceLike, GpuTextureLike } from "./webgpu-types.ts";

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function packU23(val: number): number {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = val & 0x007f_ffff;
  return new Float32Array(buf)[0]!;
}

function makeFakeTexture(w: number, h: number, destroyed: string[], label: string): GpuTextureLike {
  return {
    width: w,
    height: h,
    createView: () => ({}),
    destroy: () => {
      destroyed.push(label);
    },
  };
}

function makeTestGpu(): {
  device: GpuDeviceLike;
  uniformBuf: GpuBufferLike;
  createdSizes: [number, number][];
  getLastFlags: () => number[];
} {
  let storageRef: GpuBufferLike | null = null;
  let lastFlags: number[] = [];
  const createdSizes: [number, number][] = [];
  const uniformBuf: GpuBufferLike = { size: 32, destroy: () => undefined };
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 4096 },
    queue: {
      writeBuffer: (buf, _off, data) => {
        if (buf === storageRef && data instanceof Float32Array) {
          const u32 = new Uint32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
          const count = Math.floor(u32.length / IMAGE_FLOATS_PER_QUAD);
          lastFlags = Array.from({ length: count }, (_, i) => u32[i * IMAGE_FLOATS_PER_QUAD + 10]! & 0x3);
        }
      },
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: (idx) => ({ groupLayout: idx }) }),
    createBuffer: ({ size }) => {
      storageRef = { size, destroy: () => undefined };
      return storageRef;
    },
    createTexture: (desc) => {
      createdSizes.push([desc.size[0], desc.size[1]]);
      return { width: desc.size[0], height: desc.size[1], createView: () => ({}), destroy: () => undefined };
    },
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
  return { device, uniformBuf, createdSizes, getLastFlags: () => lastFlags };
}

function makeFrame(quads: Float32Array, imageAssets: ImageAssetDescriptor[]): FrameView {
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 800,
    viewportH: 600,
    dpr: 2,
    isDark: false,
    rects: new Float32Array(0),
    inkSegments: new Float32Array(0),
    drawOps: new Float32Array(0),
    glyphs: new Float32Array(0),
    slugCurves: new Float32Array(0),
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads: quads,
    imageAssets,
    imageAssetsEpoch: 1n,
    reticle: null,
  };
}

void describe("photo-lod bucket, hysteresis, and VRAM accounting", () => {
  void it("picks power-of-2 buckets, enforces 1.15x upgrade hysteresis, and never re-decodes on zoom-out or ceiling", () => {
    assert.equal(selectPhotoLodBucket(64, 48, 4096), 128);
    assert.equal(selectPhotoLodBucket(128, 96, 4096), 128);
    assert.equal(selectPhotoLodBucket(180, 120, 4096), 256);
    assert.equal(selectPhotoLodBucket(256, 120, 4096), 256);
    assert.equal(selectPhotoLodBucket(257, 120, 4096), 512);
    assert.equal(selectPhotoLodBucket(1900, 1000, 4096), 2048);
    assert.equal(selectPhotoLodBucket(8000, 6000, 4096), 4096);
    assert.equal(selectPhotoLodBucket(0, 0, 4096), 1024);

    assert.equal(
      upgradePhotoLodBucketIfNeeded({
        currentBucket: 512,
        reachedCeiling: false,
        targetPxW: 560,
        targetPxH: 400,
        maxDim: 4096,
      }),
      null,
    );
    assert.equal(
      upgradePhotoLodBucketIfNeeded({
        currentBucket: 512,
        reachedCeiling: false,
        targetPxW: 620,
        targetPxH: 400,
        maxDim: 4096,
      }),
      1024,
    );
    assert.equal(
      upgradePhotoLodBucketIfNeeded({
        currentBucket: 512,
        reachedCeiling: true,
        targetPxW: 3000,
        targetPxH: 2000,
        maxDim: 4096,
      }),
      null,
    );
    assert.equal(
      upgradePhotoLodBucketIfNeeded({
        currentBucket: 1024,
        reachedCeiling: false,
        targetPxW: 200,
        targetPxH: 150,
        maxDim: 4096,
      }),
      null,
    );

    assert.equal(estimateTextureVramBytes(512, 512, "rgba8unorm", 1), 512 * 512 * 4);
    assert.equal(estimateTextureVramBytes(512, 512, "rgba8unorm", 10), Math.floor((512 * 512 * 4 * 4) / 3));
    assert.equal(estimateTextureVramBytes(512, 512, "rgba16float", 10), Math.floor((512 * 512 * 8 * 4) / 3));
  });

  void it("evicts non-visible textures first when VRAM byte budget is exceeded", () => {
    const destroyed: string[] = [];
    const cache = new ImageTextureCache(64, 4000, 2000);
    cache.setVisibleKeys(new Set(["img:visA", "img:visC"]));

    cache.store("img:visA", {
      texture: makeFakeTexture(10, 10, destroyed, "visA"),
      bindGroup: {},
      estimatedBytes: 900,
    });
    cache.store("img:offB", {
      texture: makeFakeTexture(10, 10, destroyed, "offB"),
      bindGroup: {},
      estimatedBytes: 900,
    });
    // Storing visC pushes total to 2700 > 2000 -> must evict off-screen offB even though visA is older!
    cache.store("img:visC", {
      texture: makeFakeTexture(10, 10, destroyed, "visC"),
      bindGroup: {},
      estimatedBytes: 900,
    });

    assert.deepEqual(destroyed, ["offB"]);
    assert.equal(cache.texByKey.has("img:visA"), true);
    assert.equal(cache.texByKey.has("img:visC"), true);
    assert.equal(cache.totalVramBytes, 1800);
    cache.dispose();
  });

  void it("upgrades photo LOD bucket in ImagePass without flashing loading placeholder", async () => {
    const gpu = makeTestGpu();
    const sha = "a".repeat(64);
    let fetchCount = 0;
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      lodUpgradeDebounceMs: 0,
      resizeImageBitmapImpl: (_bmp, width, height) => Promise.resolve({ width, height, close: () => undefined }),
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> => {
          fetchCount++;
          return Promise.resolve({ status: "loaded", bitmap: { width: 1600, height: 1200, close: () => undefined } });
        },
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
    });

    const quads = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    quads[11] = packU23(1);
    const lowDesc: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: sha,
      world_width: 400,
      world_height: 300,
      target_px_w: 200,
      target_px_h: 150,
    };

    pass.prepare(makeFrame(quads, [lowDesc]));
    await flushMicrotasks();
    assert.equal(fetchCount, 1);
    // 1x1 fallback texture is createdSizes[0]; first photo texture is downscaled to 256 bucket (256x192).
    assert.deepEqual(gpu.createdSizes.at(-1), [256, 192]);

    // Zoom in past hysteresis -> must stay in IMAGE_STATE_TEXTURE (no loading flash) while upgrading to 1024.
    const highDesc: ImageAssetDescriptor = { ...lowDesc, target_px_w: 900, target_px_h: 675 };
    pass.prepare(makeFrame(quads, [highDesc]));
    assert.deepEqual(gpu.getLastFlags(), [IMAGE_STATE_TEXTURE]);
    await flushMicrotasks();
    assert.equal(fetchCount, 2);
    assert.deepEqual(gpu.createdSizes.at(-1), [1024, 768]);

    // Zooming back out uses GPU mipmaps without re-decoding.
    pass.prepare(makeFrame(quads, [lowDesc]));
    await flushMicrotasks();
    assert.equal(fetchCount, 2);
    pass.dispose();
  });

  void it("never evicts currently-visible textures past maxCachedTextures (zero overview flicker)", () => {
    const destroyed: string[] = [];
    const cache = new ImageTextureCache(4, 4000, 1024 * 1024);
    const visible = new Set<string>();
    for (let i = 0; i < 10; i++) visible.add(`img:vis${i}`);
    cache.setVisibleKeys(visible);

    for (let i = 0; i < 10; i++) {
      cache.store(`img:vis${i}`, {
        texture: makeFakeTexture(128, 128, destroyed, `vis${i}`),
        bindGroup: {},
        estimatedBytes: 1000,
        lodBucket: 128,
      });
    }
    assert.deepEqual(destroyed, []);
    assert.equal(cache.texByKey.size, 10);

    // Once keys scroll offscreen, normal budget eviction trims them cleanly.
    cache.setVisibleKeys(new Set(["img:vis8", "img:vis9"]));
    cache.store("img:vis9", {
      texture: makeFakeTexture(128, 128, destroyed, "vis9-new"),
      bindGroup: {},
      estimatedBytes: 1000,
      lodBucket: 128,
    });
    assert.equal(cache.texByKey.size, 4);
    assert.equal(cache.texByKey.has("img:vis8"), true);
    assert.equal(cache.texByKey.has("img:vis9"), true);
    cache.dispose();
  });

  void it("demotes oversized visible textures in-place under VRAM pressure without loading flash", async () => {
    const gpu = makeTestGpu();
    const shaA = "a".repeat(64);
    const shaB = "b".repeat(64);
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      maxCachedBytes: 600_000,
      lodUpgradeDebounceMs: 0,
      resizeImageBitmapImpl: (_bmp, width, height) => Promise.resolve({ width, height, close: () => undefined }),
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> =>
          Promise.resolve({ status: "loaded", bitmap: { width: 1024, height: 1024, close: () => undefined } }),
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
    });

    const quads1 = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    quads1[11] = packU23(1);
    const bigA: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: shaA,
      world_width: 500,
      world_height: 500,
      target_px_w: 500,
      target_px_h: 500,
    };
    pass.prepare(makeFrame(quads1, [bigA]));
    await flushMicrotasks();
    assert.deepEqual(gpu.createdSizes.at(-1), [512, 512]);

    // Zoom out so A & B are both visible at 64px (bucket 128) while A is resident at 512px (~1.4 MB > 600 KB budget).
    const quads2 = new Float32Array(2 * IMAGE_FLOATS_PER_QUAD);
    quads2[11] = packU23(1);
    quads2[IMAGE_FLOATS_PER_QUAD + 11] = packU23(2);
    const smallA: ImageAssetDescriptor = { ...bigA, target_px_w: 64, target_px_h: 64 };
    const smallB: ImageAssetDescriptor = { ...smallA, texture_id: 2, sha256: shaB };
    pass.prepare(makeFrame(quads2, [smallA, smallB]));
    // A stays rendered (IMAGE_STATE_TEXTURE) throughout!
    assert.equal(gpu.getLastFlags()[0], IMAGE_STATE_TEXTURE);
    await flushMicrotasks();
    // Both A (demoted in-place to 128x128) and B (loaded at 128x128) render cleanly with zero loading flash!
    pass.prepare(makeFrame(quads2, [smallA, smallB]));
    assert.deepEqual(gpu.getLastFlags(), [IMAGE_STATE_TEXTURE, IMAGE_STATE_TEXTURE]);
    assert.deepEqual(gpu.createdSizes.at(-1), [128, 128]);
    pass.dispose();
  });

  void it("skips redundant quadStore uploads on unchanged retained static frames", async () => {
    let writeCount = 0;
    const gpu = makeTestGpu();
    const origWrite = gpu.device.queue.writeBuffer;
    gpu.device.queue.writeBuffer = (buf, off, data) => {
      writeCount++;
      origWrite(buf, off, data);
    };
    const sha = "c".repeat(64);
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> =>
          Promise.resolve({ status: "loaded", bitmap: { width: 64, height: 64, close: () => undefined } }),
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
    });

    const quads = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    quads[11] = packU23(1);
    const desc: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: sha,
      world_width: 100,
      world_height: 100,
      target_px_w: 100,
      target_px_h: 100,
    };
    const frame = { ...makeFrame(quads, [desc]), staticEpoch: 7n, staticImageQuadFloats: IMAGE_FLOATS_PER_QUAD };
    pass.prepare(frame);
    await flushMicrotasks();
    pass.prepare(frame); // uploads resolved texture state once
    const afterReadyWrites = writeCount;
    pass.prepare(frame); // retained hit -> zero upload
    pass.prepare(frame); // retained hit -> zero upload
    assert.equal(writeCount, afterReadyWrites);
    pass.dispose();
  });

  void it("retries visible missing media after cooldown and reflects widget_snapshot errors on retained frames", async () => {
    const gpu = makeTestGpu();
    const sha = "d".repeat(64);
    let now = 1000;
    let attempts = 0;
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      missingRetryCooldownMs: 4000,
      nowMs: () => now,
      createImageBitmapImpl: () => Promise.reject(new Error("corrupt snapshot")),
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> => {
          attempts++;
          if (attempts === 1) return Promise.resolve({ status: "missing" });
          return Promise.resolve({ status: "loaded", bitmap: { width: 64, height: 64, close: () => undefined } });
        },
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
    });

    const quads = new Float32Array(2 * IMAGE_FLOATS_PER_QUAD);
    quads[11] = packU23(1);
    quads[IMAGE_FLOATS_PER_QUAD + 11] = packU23(2);
    const imgDesc: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_image",
      sha256: sha,
      world_width: 100,
      world_height: 100,
      target_px_w: 100,
      target_px_h: 100,
    };
    const snapDesc: ImageAssetDescriptor = {
      texture_id: 2,
      kind: "widget_snapshot",
      data_url: "data:image/png;base64,AAAA",
      world_width: 100,
      world_height: 100,
      target_px_w: 100,
      target_px_h: 100,
    };
    const frame = {
      ...makeFrame(quads, [imgDesc, snapDesc]),
      staticEpoch: 9n,
      staticImageQuadFloats: 2 * IMAGE_FLOATS_PER_QUAD,
    };

    pass.prepare(frame);
    await flushMicrotasks();
    // Both async status changes bumped cacheVersion, so next retained frame reflects missing + corrupt.
    pass.prepare(frame);
    assert.deepEqual(gpu.getLastFlags(), [IMAGE_STATE_MISSING, IMAGE_STATE_CORRUPT]);
    assert.equal(attempts, 1);

    // Before cooldown elapses, retained static frame does not retry.
    now += 2000;
    pass.prepare(frame);
    assert.equal(attempts, 1);

    // After 4s cooldown elapses on the same staticEpoch, ImagePass bypasses fast-path and retries.
    now += 2500;
    pass.prepare(frame);
    await flushMicrotasks();
    pass.prepare(frame);
    assert.equal(attempts, 2);
    assert.deepEqual(gpu.getLastFlags(), [IMAGE_STATE_TEXTURE, IMAGE_STATE_CORRUPT]);
    pass.dispose();
  });

  void it("prunes expired offscreen missing entries and protects visible widget snapshots", () => {
    const cache = new ImageTextureCache(4, 4000, 1024 * 1024);
    const visible = new Set<string>();
    collectVisibleAssetKeys({
      assets: [
        { texture_id: 1, kind: "media_pdf_page", sha256: "p".repeat(64), page_index: 0 },
        { texture_id: 2, kind: "widget_snapshot", data_url_hash: 42 },
      ],
      visibleTexIds: new Set([1, 2]),
      quadCount: 2,
      latestPdfByPage: new Map(),
      resolveSnapshotKey: snapshotCacheKey,
      outKeys: visible,
    });
    assert.equal(visible.has("widget:h:42"), true);
    cache.setVisibleKeys(visible);

    const pdfKey = `pdf:${"p".repeat(64)}:0:256x256`;
    cache.setStatus("img:offscreen", "missing", 1000);
    cache.setStatus(pdfKey, "missing", 1000);
    assert.equal(cache.hasRetryableMissing(3000), false);
    assert.equal(cache.hasRetryableMissing(5500), true);
    // Expired offscreen entry was pruned cleanly; visible PDF entry stays until readStatus retries it.
    assert.equal(cache.statusByKey.has("img:offscreen"), false);
    assert.equal(cache.statusByKey.has(pdfKey), true);
    cache.dispose();
  });

  void it("bounds concurrent photo decodes, prioritizes largest visible first, and prunes offscreen", async () => {
    const sched = new PhotoLodScheduler(2);
    const started: string[] = [];
    const resolvers = new Map<string, () => void>();
    sched.setLoadRunner(
      (t) =>
        new Promise<void>((r) => {
          started.push(t.key);
          resolvers.set(t.key, r);
        }),
    );
    void sched.enqueueLoad({ key: "img:small", sha256: "1", bucket: 128, priority: 10, isUpgrade: false });
    void sched.enqueueLoad({ key: "img:big", sha256: "2", bucket: 512, priority: 900, isUpgrade: false });
    void sched.enqueueLoad({ key: "img:mid", sha256: "3", bucket: 256, priority: 300, isUpgrade: false });
    void sched.enqueueLoad({ key: "img:off", sha256: "4", bucket: 128, priority: 5, isUpgrade: false });
    sched.flushLoads();
    assert.deepEqual(started, ["img:big", "img:mid"]);
    const dropped: string[] = [];
    sched.prune(new Set(["img:big", "img:mid", "img:small"]), (k) => dropped.push(k));
    assert.deepEqual(dropped, ["img:off"]);
    resolvers.get("img:big")?.();
    await flushMicrotasks();
    assert.deepEqual(started, ["img:big", "img:mid", "img:small"]);
    sched.clear();
  });
});
