import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobBytesResult, BlobCache, ImageBitmapResult } from "../media/blob-cache.ts";
import type { PdfPageBitmapRequest, PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { decodeDataUrlBlob, ImageTextureCache } from "./image-assets.ts";
import { ImagePass } from "./image-pass.ts";
import {
  IMAGE_FLAG_BORDER,
  IMAGE_FLAG_LOCKED,
  IMAGE_FLOATS_PER_QUAD,
  IMAGE_STATE_CORRUPT,
  IMAGE_STATE_MISSING,
  IMAGE_STATE_TEXTURE,
} from "./image-shader.ts";
import { createFakeGpuDevice, flushMicrotasks, makeTestFrame, packU23 } from "./test-harness.ts";

const makeTestDevice = () => createFakeGpuDevice({ maxTextureDimension2D: 2048 });
const makeFrame = (imageQuads: Float32Array, imageAssets: ImageAssetDescriptor[]) =>
  makeTestFrame({ imageQuads, imageAssets, imageAssetsEpoch: 1n });

void describe("ImagePass M5 parity guards", () => {
  void it("preserves IMAGE_STATE_CORRUPT on texId 0 without downgrading to MISSING", () => {
    const gpu = makeTestDevice();
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      blobCache: { dispose: () => undefined } as unknown as BlobCache,
      pdfRasterizer: { dispose: () => undefined } as unknown as PdfRasterizer,
    });
    const entries = [
      { texId: 0, flags: IMAGE_STATE_CORRUPT | IMAGE_FLAG_BORDER },
      { texId: 0, flags: IMAGE_FLAG_LOCKED },
      { texId: 0, flags: IMAGE_STATE_MISSING },
      { texId: 42, flags: 0 },
    ];
    const quads = new Float32Array(entries.length * IMAGE_FLOATS_PER_QUAD);
    for (let i = 0; i < entries.length; i++) {
      const base = i * IMAGE_FLOATS_PER_QUAD;
      quads[base + 2] = 100;
      quads[base + 3] = 80;
      quads[base + 10] = packU23(entries[i]!.flags);
      quads[base + 11] = packU23(entries[i]!.texId);
      quads[base + 15] = 1;
    }
    pass.prepare(makeFrame(quads, []));
    const uploaded = gpu.lastStorageQuads!;
    assert.equal(uploaded[10], IMAGE_STATE_CORRUPT | IMAGE_FLAG_BORDER);
    assert.equal(uploaded[16 + 10], IMAGE_FLAG_LOCKED | IMAGE_STATE_CORRUPT);
    assert.equal(uploaded[32 + 10], IMAGE_STATE_MISSING);
    assert.equal(uploaded[48 + 10], IMAGE_STATE_MISSING);
    pass.dispose();
  });

  void it("resolves offscreen imageAssets prefetch even when quadCount is 0", async () => {
    const gpu = makeTestDevice();
    const shaOffscreen = "9".repeat(64);
    const statuses: string[] = [];
    let readyCount = 0;
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      blobCache: {
        getImageBitmap: (): Promise<ImageBitmapResult> =>
          Promise.resolve({ status: "loaded", bitmap: { width: 24, height: 24, close: () => undefined } }),
        getBlobBytes: (): Promise<BlobBytesResult> => Promise.resolve({ status: "missing" }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer,
      mediaContext: {
        onAssetReady: () => readyCount++,
        onAssetStatusChange: (_sha: string, _page: number | undefined, st: string) => statuses.push(st),
      },
    });
    const desc: ImageAssetDescriptor = {
      texture_id: 7,
      kind: "media_image",
      sha256: shaOffscreen,
      world_width: 100,
      world_height: 80,
      target_px_w: 100,
      target_px_h: 80,
    };
    pass.prepare(makeFrame(new Float32Array(0), [desc]));
    const rec = gpu.recordPass();
    pass.encode(rec.pass, 0, 1);
    assert.equal(rec.draws.length, 0);
    await flushMicrotasks();
    assert.equal(readyCount, 1);
    assert.deepEqual(statuses, ["loading", "loaded"]);
    pass.dispose();
  });

  void it("re-requests cancelled PDF zoom bucket after LRU eviction and decodes unescaped-% SVG data_url", async () => {
    const svgUrl = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="100%"></svg>';
    const svgBlob = decodeDataUrlBlob(svgUrl);
    assert.ok(svgBlob !== null);
    assert.equal(await svgBlob.text(), '<svg xmlns="http://www.w3.org/2000/svg" width="100%"></svg>');

    const gpu = makeTestDevice();
    const pendingPdf: PdfPageBitmapRequest[] = [];
    const shaPdf = "e".repeat(64);
    const shaImg = "f".repeat(64);
    const pass = new ImagePass(gpu.device, "bgra8unorm", gpu.uniformBuf, {
      maxCachedTextures: 1,
      createImageBitmapImpl: () => Promise.resolve({ width: 48, height: 48, close: () => undefined }),
      blobCache: {
        getImageBitmap: (sha: string): Promise<ImageBitmapResult> =>
          Promise.resolve(
            sha === shaImg
              ? { status: "loaded", bitmap: { width: 16, height: 16, close: () => undefined } }
              : { status: "missing" },
          ),
        getBlobBytes: (): Promise<BlobBytesResult> =>
          Promise.resolve({
            status: "loaded",
            mime: "application/pdf",
            bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]),
          }),
        dispose: () => undefined,
      } as unknown as BlobCache,
      pdfRasterizer: {
        requestPageBitmap: (req: PdfPageBitmapRequest) => pendingPdf.push(req),
        dispose: () => undefined,
      } as unknown as PdfRasterizer,
    });

    const quads = new Float32Array(IMAGE_FLOATS_PER_QUAD);
    quads[2] = 100;
    quads[3] = 80;
    quads[11] = packU23(1);
    quads[15] = 1;
    const low: ImageAssetDescriptor = {
      texture_id: 1,
      kind: "media_pdf_page",
      sha256: shaPdf,
      page_index: 0,
      world_width: 300,
      world_height: 400,
      target_px_w: 300,
      target_px_h: 400,
    };
    const hi: ImageAssetDescriptor = { ...low, target_px_w: 900, target_px_h: 1200 };
    const tick = flushMicrotasks;
    pass.prepare(makeFrame(quads, [low]));
    await tick();
    pass.prepare(makeFrame(quads, [hi]));
    await tick();
    assert.equal(pendingPdf.length, 2);

    pendingPdf[1]!.onReady({ width: 1152, height: 1536, close: () => undefined });
    await tick();
    pass.prepare(
      makeFrame(quads, [
        {
          texture_id: 1,
          kind: "media_image",
          sha256: shaImg,
          world_width: 100,
          world_height: 80,
          target_px_w: 100,
          target_px_h: 80,
        },
      ]),
    );
    await tick();

    pass.prepare(makeFrame(quads, [low]));
    await tick();
    assert.equal(pendingPdf.length, 3);
    pendingPdf[2]!.onReady({ width: 384, height: 512, close: () => undefined });
    await tick();
    pass.prepare(makeFrame(quads, [low]));
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_TEXTURE);

    pass.prepare(
      makeFrame(quads, [
        {
          texture_id: 1,
          kind: "widget_snapshot",
          data_url: svgUrl,
          world_width: 100,
          world_height: 80,
          target_px_w: 100,
          target_px_h: 80,
        },
      ]),
    );
    await tick();
    pass.prepare(
      makeFrame(quads, [
        {
          texture_id: 1,
          kind: "widget_snapshot",
          data_url: svgUrl,
          world_width: 100,
          world_height: 80,
          target_px_w: 100,
          target_px_h: 80,
        },
      ]),
    );
    assert.equal(gpu.lastStorageQuads![10], IMAGE_STATE_TEXTURE);
    pass.dispose();
  });

  void it("destroys superseded PDF resolution-bucket texture on higher-res commit while retaining until commit", () => {
    const cache = new ImageTextureCache(16);
    const destroyed: string[] = [];
    const makeEntry = (label: string) => ({
      texture: {
        width: 100,
        height: 100,
        createView: () => ({}),
        destroy: () => destroyed.push(label),
      },
      bindGroup: { label },
    });

    const pageKey = `pdf:${"a".repeat(64)}:0`;
    const lowKey = `${pageKey}:384x512`;
    const hiKey = `${pageKey}:1536x2048`;

    cache.store(lowKey, makeEntry("low"), pageKey);
    assert.deepEqual(destroyed, []);
    assert.equal(cache.touchLatestPdf(pageKey)?.bindGroup, cache.touch(lowKey)?.bindGroup);

    cache.beginPendingPdf(pageKey, hiKey);
    assert.equal(cache.touchLatestPdf(pageKey)?.bindGroup, cache.touch(lowKey)?.bindGroup);
    assert.deepEqual(destroyed, []);

    cache.store(hiKey, makeEntry("hi"), pageKey);
    assert.deepEqual(destroyed, ["low"]);
    assert.equal(cache.touch(lowKey), null);
    assert.equal(cache.touch(hiKey)?.bindGroup && (cache.touch(hiKey)!.bindGroup as { label: string }).label, "hi");

    cache.store(hiKey, makeEntry("hi-refresh"), pageKey);
    assert.deepEqual(destroyed, ["low", "hi"]);
    cache.dispose();
    assert.deepEqual(destroyed, ["low", "hi", "hi-refresh"]);
  });
});
