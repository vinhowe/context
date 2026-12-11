import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobCache, ImageSourceResult } from "../media/blob-cache.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import { computeGainMapWeight } from "./hdr-reconstruct.ts";
import { ImagePass } from "./image-pass.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { createFakeGpuDevice, makeTestFrame } from "./test-harness.ts";
import { resolveDisplayHdrHeadroom } from "./webgpu-surface.ts";

const makeFakeDevice = () => {
  const gpu = createFakeGpuDevice({ maxTextureDimension2D: 8192 });
  return { device: gpu.device, uniformBuf: gpu.uniformBuf, createdTextures: gpu.textures, copies: gpu.copies };
};

void describe("Desktop WebGPU HDR reconstruction & headroom adaptation", () => {
  void it("resolves desktop HDR headroom and ISO 21496-1 gain-map weight across SDR and HDR displays", () => {
    assert.equal(resolveDisplayHdrHeadroom(false, { highDynamicRangeHeadroom: 4 }), 1.0);
    assert.equal(resolveDisplayHdrHeadroom(true, {}), 3.5);
    assert.equal(resolveDisplayHdrHeadroom(true, { highDynamicRangeHeadroom: 4.5 }), 4.5);
    assert.equal(resolveDisplayHdrHeadroom(true, { highDynamicRangeHeadroom: 20 }), 8.0);

    const meta = {
      gainMapMin: [0.28, 0.28, 0.28] as const,
      gainMapMax: [3.28, 3.28, 3.28] as const,
      gamma: [1, 1, 1] as const,
      offsetSdr: [0.00001, 0.00001, 0.00001] as const,
      offsetHdr: [0.00001, 0.00001, 0.00001] as const,
      baseHeadroom: 0,
      alternateHeadroom: 2.3,
      baseRenditionIsHdr: false,
    };
    assert.equal(computeGainMapWeight(meta, 1.0), 0);
    assert.ok(Math.abs(computeGainMapWeight(meta, 3.5) - Math.log2(3.5) / 2.3) < 1e-6);
    assert.equal(computeGainMapWeight(meta, 8.0), 1);
  });

  void it("reconstructs gain-map and CICP HDR sources on GPU and evicts them when display headroom changes", async () => {
    const { device, uniformBuf, createdTextures, copies } = makeFakeDevice();
    const shaGain = "c".repeat(64);
    const shaCicp = "d".repeat(64);
    let fetches = 0;

    const blobCache = {
      getImageSource: (sha: string): Promise<ImageSourceResult> => {
        fetches++;
        if (sha === shaGain) {
          const base: ImageBitmap = { width: 400, height: 300, close: () => undefined };
          const gainMap: ImageBitmap = { width: 200, height: 150, close: () => undefined };
          return Promise.resolve({
            status: "loaded",
            isHdrOrWide: true,
            source: {
              kind: "gainmap",
              base,
              gainMap,
              width: 400,
              height: 300,
              meta: {
                gainMapMin: [0, 0, 0],
                gainMapMax: [2.5, 2.5, 2.5],
                gamma: [1, 1, 1],
                offsetSdr: [0.015625, 0.015625, 0.015625],
                offsetHdr: [0.015625, 0.015625, 0.015625],
                baseHeadroom: 0,
                alternateHeadroom: 2.5,
                baseRenditionIsHdr: false,
              },
              release: () => undefined,
            },
          });
        }
        const bitmap: ImageBitmap = { width: 256, height: 256, close: () => undefined };
        return Promise.resolve({
          status: "loaded",
          isHdrOrWide: true,
          source: {
            kind: "cicp",
            bitmap,
            width: 256,
            height: 256,
            cicp: { primaries: 9, transfer: 16, fullRange: true },
            release: () => undefined,
          },
        });
      },
      getImageBitmap: () => Promise.resolve({ status: "missing" } as const),
      getBlobBytes: () => Promise.resolve({ status: "missing" } as const),
      dispose: () => undefined,
    } as unknown as BlobCache;

    const pdfRasterizer = { requestPageBitmap: () => undefined, dispose: () => undefined } as unknown as PdfRasterizer;
    let dirtyCount = 0;
    const dirtyWaiters = new Set<() => void>();
    const waitForDirty = (target: number): Promise<void> =>
      dirtyCount >= target
        ? Promise.resolve()
        : new Promise((resolve) => {
            const check = (): void => {
              if (dirtyCount < target) return;
              dirtyWaiters.delete(check);
              resolve();
            };
            dirtyWaiters.add(check);
          });
    const pass = new ImagePass(device, "rgba16float", uniformBuf, {
      blobCache,
      pdfRasterizer,
      hdrHeadroom: 3.5,
      mediaContext: {
        onAssetReady: () => {
          dirtyCount++;
          for (const wake of [...dirtyWaiters]) wake();
        },
      },
    });
    const frame = makeTestFrame({
      imageQuads: new Float32Array(2 * IMAGE_FLOATS_PER_QUAD),
      imageAssets: [
        {
          texture_id: 1,
          kind: "media_image",
          sha256: shaGain,
          world_width: 400,
          world_height: 300,
          target_px_w: 400,
          target_px_h: 300,
        },
        {
          texture_id: 2,
          kind: "media_image",
          sha256: shaCicp,
          world_width: 256,
          world_height: 256,
          target_px_w: 256,
          target_px_h: 256,
        },
      ],
      imageAssetsEpoch: 1n,
    });

    pass.prepare(frame);
    await waitForDirty(2);
    assert.equal(fetches, 2);
    assert.equal(copies.length, 3);
    assert.ok(createdTextures.some((t) => t.format === "rgba16float" && t.size[0] === 400));
    assert.ok(createdTextures.some((t) => t.format === "rgba16float" && t.size[0] === 256));

    const prevDirty = dirtyCount;
    pass.setHdrHeadroom(1.0);
    assert.equal(dirtyCount, prevDirty + 1);
    pass.prepare(frame);
    await waitForDirty(prevDirty + 3);
    assert.equal(fetches, 4);
    pass.dispose();
  });
});
