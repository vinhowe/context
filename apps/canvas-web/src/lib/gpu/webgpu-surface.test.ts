import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BlobCache, ImageSourceResult } from "../media/blob-cache.ts";
import { wrapBitmapImageSource } from "../media/hdr-image.ts";
import type { PdfRasterizer } from "../media/pdf-rasterizer.ts";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { selectUploadTextureFormat } from "./image-pass-setup.ts";
import { ImagePass } from "./image-pass.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { LiveFrameTexturePool } from "./live-frame-pool.ts";
import type { FrameView } from "./types.ts";
import {
  computeCanvasBackingSize,
  configureDefaultWebGpuSurface,
  configureWebGpuSurface,
  type MatchMediaFn,
  reconfigureSurfaceToneMapping,
  switchSurfaceHdrMode,
  watchDisplayDynamicRange,
} from "./webgpu-surface.ts";
import type { GpuBufferLike, GpuCanvasConfigureDesc, GpuCanvasContextLike, GpuDeviceLike } from "./webgpu-types.ts";

function makeFakeDevice() {
  const createdTextures: { size: [number, number] | [number, number, number]; format: string; usage: number }[] = [];
  const copies: {
    source: unknown;
    format: string;
    colorSpace?: string | undefined;
    premult?: boolean | undefined;
  }[] = [];
  const uniformBuf: GpuBufferLike = { size: 32, destroy: () => undefined };
  const formatByTex = new WeakMap<object, string>();
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 8192 },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture: (src, dest) => {
        copies.push({
          source: src.source,
          format: formatByTex.get(dest.texture) ?? "unknown",
          colorSpace: dest.colorSpace,
          premult: dest.premultipliedAlpha,
        });
      },
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => ({ size: d.size, destroy: () => undefined }),
    createTexture: (d) => {
      createdTextures.push({ ...d });
      const tex = {
        width: d.size[0],
        height: d.size[1],
        createView: () => ({}),
        destroy: () => undefined,
      };
      formatByTex.set(tex, d.format);
      return tex;
    },
    createSampler: () => ({}),
    createBindGroup: (d) => d,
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
  return { device, uniformBuf, createdTextures, copies };
}

void describe("WebGPU HDR surface negotiation (ctx-47137d)", () => {
  void it("caps oversampled scaled-4K backing stores above 4K while preserving native MacBook Pro & iPad DPR", () => {
    // LG HDR 4K scaled "Looks like 3008x1692" @ dpr=2 (6016x3384 = 20.4 MP) -> capped to 4096x2304 (9.44 MP > 4K)
    const scaled4k = computeCanvasBackingSize(3008, 1692, 2);
    assert.equal(scaled4k.pixelW, 4096);
    assert.equal(scaled4k.pixelH, 2304);
    assert.ok(scaled4k.effectiveDpr > 1.35 && scaled4k.effectiveDpr < 1.37);

    // 16" MacBook Pro (1728x1117 @ dpr=2) & iPad Pro (1366x1024 @ dpr=2) stay 100% native
    assert.deepEqual(computeCanvasBackingSize(1728, 1117, 2), { pixelW: 3456, pixelH: 2234, effectiveDpr: 2 });
    assert.deepEqual(computeCanvasBackingSize(1366, 1024, 2), { pixelW: 2732, pixelH: 2048, effectiveDpr: 2 });
  });

  void it("defaults to fast 8-bit display-p3 and promotes/demotes rgba16float HDR on demand", () => {
    const { device } = makeFakeDevice();
    const calls: GpuCanvasConfigureDesc[] = [];
    const ctx: GpuCanvasContextLike = {
      configure: (desc) => calls.push(desc),
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };

    const def = configureDefaultWebGpuSurface(ctx, device, "bgra8unorm", {
      matchMediaImpl: () => ({ matches: true }),
    });
    assert.equal(def.format, "bgra8unorm");
    assert.equal(def.colorSpace, "display-p3");
    assert.equal(def.surfaceMode, 2);
    assert.equal(def.isLinear, false);
    assert.equal(def.hdrCapable, true);
    assert.equal(def.hdrDisplayActive, true);

    const promoted = switchSurfaceHdrMode(ctx, device, def, true);
    assert.equal(promoted.format, "rgba16float");
    assert.equal(promoted.surfaceMode, 1);
    assert.equal(promoted.toneMappingMode, "extended");

    const demoted = switchSurfaceHdrMode(ctx, device, promoted, false);
    assert.equal(demoted.format, "bgra8unorm");
    assert.equal(demoted.colorSpace, "display-p3");
    assert.equal(demoted.surfaceMode, 2);
  });

  void it("configures rgba16float scRGB with toneMapping extended on HDR displays and standard on SDR displays", () => {
    const { device } = makeFakeDevice();
    const calls: GpuCanvasConfigureDesc[] = [];
    const ctx: GpuCanvasContextLike = {
      configure: (desc) => calls.push(desc),
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };

    const hdrCfg = configureWebGpuSurface(ctx, device, "bgra8unorm", {
      matchMediaImpl: () => ({ matches: true }),
    });
    assert.equal(hdrCfg.format, "rgba16float");
    assert.equal(hdrCfg.isLinear, true);
    assert.equal(hdrCfg.toneMappingMode, "extended");
    assert.equal(hdrCfg.supportsToneMapping, true);
    assert.equal(calls.at(-1)?.format, "rgba16float");
    assert.equal(calls.at(-1)?.colorSpace, "srgb");
    assert.deepEqual(calls.at(-1)?.toneMapping, { mode: "extended" });

    const sdrCfg = configureWebGpuSurface(ctx, device, "bgra8unorm", {
      matchMediaImpl: () => ({ matches: false }),
    });
    assert.equal(sdrCfg.format, "rgba16float");
    assert.equal(sdrCfg.isLinear, true);
    assert.equal(sdrCfg.toneMappingMode, "standard");
    assert.deepEqual(calls.at(-1)?.toneMapping, { mode: "standard" });
  });

  void it("falls back cleanly from toneMapping -> legacy rgba16float -> preferred 8-bit SDR swapchain", () => {
    const { device } = makeFakeDevice();
    const legacyCalls: GpuCanvasConfigureDesc[] = [];
    const legacyCtx: GpuCanvasContextLike = {
      configure: (desc) => {
        legacyCalls.push(desc);
        if (desc.toneMapping) throw new TypeError("toneMapping unsupported");
      },
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const legacy = configureWebGpuSurface(legacyCtx, device, "bgra8unorm", {
      matchMediaImpl: () => ({ matches: true }),
    });
    assert.equal(legacy.format, "rgba16float");
    assert.equal(legacy.isLinear, true);
    assert.equal(legacy.supportsToneMapping, false);
    assert.equal(legacyCalls.length, 2);

    const sdrCalls: GpuCanvasConfigureDesc[] = [];
    const sdrOnlyCtx: GpuCanvasContextLike = {
      configure: (desc) => {
        sdrCalls.push(desc);
        if (desc.format === "rgba16float") throw new TypeError("float swapchain unsupported");
      },
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };
    const fallback = configureWebGpuSurface(sdrOnlyCtx, device, "bgra8unorm", {
      matchMediaImpl: () => ({ matches: true }),
    });
    assert.equal(fallback.format, "bgra8unorm");
    assert.equal(fallback.isLinear, false);
    assert.equal(fallback.toneMappingMode, "standard");
    assert.equal(sdrCalls.length, 3);
  });

  void it("reconfigures toneMapping mode live on (dynamic-range: high) display transitions without rebuilding pipelines", () => {
    const { device } = makeFakeDevice();
    const calls: GpuCanvasConfigureDesc[] = [];
    const ctx: GpuCanvasContextLike = {
      configure: (desc) => calls.push(desc),
      getCurrentTexture: () => ({ createView: () => ({}) }),
    };

    let matches = false;
    const listeners = new Set<() => void>();
    const matchMediaImpl: MatchMediaFn = () => ({
      get matches() {
        return matches;
      },
      addEventListener: (_t, fn) => listeners.add(fn),
      removeEventListener: (_t, fn) => listeners.delete(fn),
    });

    let cfg = configureWebGpuSurface(ctx, device, "bgra8unorm", { matchMediaImpl });
    assert.equal(cfg.toneMappingMode, "standard");

    const stop = watchDisplayDynamicRange((hdrActive) => {
      cfg = reconfigureSurfaceToneMapping(ctx, device, cfg, hdrActive);
    }, matchMediaImpl);

    matches = true;
    for (const fn of listeners) fn();
    assert.equal(cfg.toneMappingMode, "extended");
    assert.deepEqual(calls.at(-1)?.toneMapping, { mode: "extended" });

    matches = false;
    for (const fn of listeners) fn();
    assert.equal(cfg.toneMappingMode, "standard");
    assert.deepEqual(calls.at(-1)?.toneMapping, { mode: "standard" });

    stop();
    assert.equal(listeners.size, 0);
  });
});

void describe("Extended-sRGB target GPU texture format selection & HDR reconstruction (ctx-47137d)", () => {
  void it("picks rgba16float for HDR/wide-gamut images and rgba8unorm for SDR on extendedSRGB & SDR targets", () => {
    assert.equal(selectUploadTextureFormat(true, true), "rgba16float");
    assert.equal(selectUploadTextureFormat(true, false), "rgba8unorm");
    assert.equal(selectUploadTextureFormat(false, true), "rgba8unorm");
    assert.equal(selectUploadTextureFormat(false, false), "rgba8unorm");
  });

  void it("uploads HDR media images into rgba16float and SDR media images into rgba8unorm on extendedSRGB targets", async () => {
    const { device, uniformBuf, createdTextures, copies } = makeFakeDevice();
    const shaHdr = "a".repeat(64);
    const shaSdr = "b".repeat(64);
    const fakeElement = { tagName: "IMG" } as unknown as HTMLImageElement;
    let releasedHdr = 0;
    let closedSdr = 0;

    const blobCache = {
      getImageSource: (sha: string): Promise<ImageSourceResult> => {
        if (sha === shaHdr) {
          return Promise.resolve({
            status: "loaded",
            isHdrOrWide: true,
            source: {
              kind: "image",
              element: fakeElement,
              width: 320,
              height: 200,
              release: () => {
                releasedHdr++;
              },
            },
          });
        }
        const bmp: ImageBitmap = {
          width: 120,
          height: 80,
          close: () => {
            closedSdr++;
          },
        };
        return Promise.resolve({ status: "loaded", isHdrOrWide: false, source: wrapBitmapImageSource(bmp) });
      },
      getImageBitmap: () => Promise.resolve({ status: "missing" } as const),
      getBlobBytes: () => Promise.resolve({ status: "missing" } as const),
      dispose: () => undefined,
    } as unknown as BlobCache;

    const pdfRasterizer = {
      requestPageBitmap: () => undefined,
      dispose: () => undefined,
    } as unknown as PdfRasterizer;

    let readyCount = 0;
    let resolveBothReady!: () => void;
    const bothReady = new Promise<void>((r) => {
      resolveBothReady = r;
    });
    const pass = new ImagePass(device, "rgba16float", uniformBuf, {
      blobCache,
      pdfRasterizer,
      mediaContext: {
        onAssetReady: () => {
          readyCount++;
          if (readyCount === 2) resolveBothReady();
        },
      },
    });
    const assets: ImageAssetDescriptor[] = [
      {
        texture_id: 1,
        kind: "media_image",
        sha256: shaHdr,
        world_width: 320,
        world_height: 200,
        target_px_w: 320,
        target_px_h: 200,
      },
      {
        texture_id: 2,
        kind: "media_image",
        sha256: shaSdr,
        world_width: 120,
        world_height: 80,
        target_px_w: 120,
        target_px_h: 80,
      },
    ];
    const quads = new Float32Array(2 * IMAGE_FLOATS_PER_QUAD);
    const z = new Float32Array(0);
    const frame: FrameView = {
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
      imageQuads: quads,
      imageAssets: assets,
      imageAssetsEpoch: 1n,
      reticle: null,
    };

    pass.prepare(frame);
    await bothReady;

    assert.equal(releasedHdr, 1);
    assert.equal(closedSdr, 1);
    assert.equal(copies.length, 2);
    const [hdrCopy, sdrCopy] = copies;
    assert.ok(hdrCopy && sdrCopy);
    assert.equal(hdrCopy.source, fakeElement);
    assert.equal(hdrCopy.format, "rgba16float");
    assert.equal(hdrCopy.colorSpace, "srgb");
    assert.equal(hdrCopy.premult, true);
    assert.equal(sdrCopy.format, "rgba8unorm");
    assert.equal(sdrCopy.colorSpace, "srgb");
    assert.ok(createdTextures.some((t) => t.format === "rgba16float" && t.size[0] === 320));
    assert.ok(createdTextures.some((t) => t.format === "rgba8unorm" && t.size[0] === 120));
    pass.dispose();
  });

  void it("creates rgba8unorm live frame textures for zero-copy VideoFrame uploads", () => {
    const { device, createdTextures } = makeFakeDevice();
    const pool = new LiveFrameTexturePool({
      device,
      pipeline: { getBindGroupLayout: () => ({}) },
      sampler: {},
      maxDim: 4096,
    });
    const fakeFrame = {
      displayWidth: 8,
      displayHeight: 4,
      codedWidth: 8,
      codedHeight: 4,
      close: () => undefined,
    } as unknown as VideoFrame;
    pool.uploadVideoFrame("f1", fakeFrame, 1);
    assert.equal(createdTextures[0]?.format, "rgba8unorm");
    pool.dispose();
  });
});
