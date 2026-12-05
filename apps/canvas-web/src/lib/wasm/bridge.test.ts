import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import type { WasmCanvas } from "$canvas-wasm";
import type { FrameQuery } from "#lib/wasm/bridge-helpers";
import type { ImageAssetDescriptor } from "#lib/wasm/types";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "$canvas-wasm") {
      return { url: "mock:$canvas-wasm", shortCircuit: true };
    }
    if (specifier.startsWith("#lib/") && !specifier.endsWith(".ts")) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "mock:$canvas-wasm") {
      return {
        format: "module",
        source:
          'export function staticCallJson() { return "{}"; }\nexport function injectPngCicpChunk(b) { return b; }\nexport class WasmCanvas {}\nexport default async function() { return {}; }',
        shortCircuit: true,
      };
    }
    return nextLoad(url, context);
  },
});

const { createFrameViewReader } = await import("./bridge.ts");

interface FakeCanvasConfig {
  imageQuadCount: number;
  drawOpCount?: number;
  allBufferCount?: number;
  assetsEpoch: bigint;
  assetsJson: string;
  onPrepareFrame?: () => void;
  onImageAssetsJson?: () => void;
  neededFallbackScripts?: number;
  onRegisterFont?: (key: string, bytes: Uint8Array) => boolean;
}

function makeFakeWasmCanvas(config: FakeCanvasConfig): {
  canvas: WasmCanvas;
  imageAssetsJsonCalls: () => number;
} {
  let assetsCalls = 0;
  const fake = {
    setDpr: () => undefined,
    setThemeDark: () => undefined,
    prepareFrame: () => {
      config.onPrepareFrame?.();
    },
    neededFallbackScripts: () => config.neededFallbackScripts ?? 0,
    registerFont: (key: string, bytes: Uint8Array) => config.onRegisterFont?.(key, bytes) ?? false,
    needsRedraw: () => false,
    imageQuadDataPtr: () => 0,
    imageQuadFloatCount: () => config.imageQuadCount,
    imageAssetsEpoch: () => config.assetsEpoch,
    callJson: (raw: string) => {
      const req = JSON.parse(raw) as { op: string };
      if (req.op === "image_assets") {
        assetsCalls += 1;
        config.onImageAssetsJson?.();
        return config.assetsJson;
      }
      return "null";
    },
    cameraOriginX: () => 0,
    cameraOriginY: () => 0,
    cameraZoom: () => 1,
    rectDataPtr: () => 0,
    rectFloatCount: () => config.allBufferCount ?? 0,
    inkDataPtr: () => 0,
    inkFloatCount: () => config.allBufferCount ?? 0,
    drawOpDataPtr: () => 0,
    drawOpFloatCount: () => config.drawOpCount ?? config.allBufferCount ?? 0,
    glyphDataPtr: () => 0,
    glyphFloatCount: () => config.allBufferCount ?? 0,
    slugCurveDataPtr: () => 0,
    slugCurveFloatCount: () => config.allBufferCount ?? 0,
    slugBandDataPtr: () => 0,
    slugBandU32Count: () => config.allBufferCount ?? 0,
    slugEpoch: () => 1n,
  };
  return {
    canvas: fake as unknown as WasmCanvas,
    imageAssetsJsonCalls: () => assetsCalls,
  };
}

const DEFAULT_QUERY: FrameQuery = {
  viewportW: 1280,
  viewportH: 720,
  dpr: 1,
  isDark: false,
  reticle: null,
};

void describe("createFrameViewReader", () => {
  void it("reads offscreen imageAssets descriptors when quadLen === 0 and epoch > 0n", () => {
    const offscreen: ImageAssetDescriptor[] = [
      {
        texture_id: 1,
        kind: "media_image",
        sha256: "a".repeat(64),
        mime: "image/png",
        world_width: 640,
        world_height: 480,
        target_px_w: 640,
        target_px_h: 480,
      },
    ];
    const config: FakeCanvasConfig = {
      imageQuadCount: 0,
      assetsEpoch: 1n,
      assetsJson: JSON.stringify(offscreen),
    };
    const { canvas, imageAssetsJsonCalls } = makeFakeWasmCanvas(config);
    const readFrameView = createFrameViewReader(canvas, new WebAssembly.Memory({ initial: 1 }), 7n);

    const view1 = readFrameView(DEFAULT_QUERY);
    assert.equal(view1.imageQuads.length, 0);
    assert.equal(view1.imageAssetsEpoch, 1n);
    assert.deepEqual(view1.imageAssets, offscreen);
    assert.equal(imageAssetsJsonCalls(), 1);

    const view2 = readFrameView(DEFAULT_QUERY);
    assert.deepEqual(view2.imageAssets, offscreen);
    assert.equal(imageAssetsJsonCalls(), 1);

    config.assetsEpoch = 2n;
    config.assetsJson = "[]";
    const view3 = readFrameView(DEFAULT_QUERY);
    assert.equal(view3.imageAssetsEpoch, 2n);
    assert.deepEqual(view3.imageAssets, []);
    assert.equal(imageAssetsJsonCalls(), 2);
  });

  void it("skips imageAssetsJson when quadLen === 0 and epoch === 0n", () => {
    const config: FakeCanvasConfig = {
      imageQuadCount: 0,
      assetsEpoch: 0n,
      assetsJson: "[]",
    };
    const { canvas, imageAssetsJsonCalls } = makeFakeWasmCanvas(config);
    const readFrameView = createFrameViewReader(canvas, new WebAssembly.Memory({ initial: 1 }));

    const view = readFrameView(DEFAULT_QUERY);
    assert.deepEqual(view.imageAssets, []);
    assert.equal(view.imageAssetsEpoch, 0n);
    assert.equal(imageAssetsJsonCalls(), 0);
  });

  void it("keeps all 7 FrameView linear-memory slices attached when prepareFrame and imageAssetsJson grow WASM memory", () => {
    const memory = new WebAssembly.Memory({ initial: 1, maximum: 4 });
    const config: FakeCanvasConfig = {
      imageQuadCount: 16,
      drawOpCount: 8,
      allBufferCount: 4,
      assetsEpoch: 1n,
      assetsJson: "[]",
      onPrepareFrame: () => {
        memory.grow(1);
      },
      onImageAssetsJson: () => {
        // Simulate a large snapshot JSON serialization growing WASM linear memory.
        memory.grow(1);
      },
    };
    const { canvas } = makeFakeWasmCanvas(config);
    const readFrameView = createFrameViewReader(canvas, memory);

    const view = readFrameView(DEFAULT_QUERY);
    for (const buf of [
      view.rects,
      view.inkSegments,
      view.drawOps,
      view.glyphs,
      view.slugCurves,
      view.slugBands,
      view.imageQuads,
    ]) {
      assert.equal(buf.buffer, memory.buffer);
      assert.ok(buf.subarray(0, 4).length === 4);
    }
  });

  void it("triggers lazy fallback font loading and onFontsUpdated when neededFallbackScripts is non-zero", async () => {
    const prevFetch = globalThis.fetch;
    const registered: string[] = [];
    let updated = 0;
    try {
      globalThis.fetch = () => Promise.resolve(new Response(new Uint8Array([9, 8, 7, 6]), { status: 200 }));

      const config: FakeCanvasConfig = {
        imageQuadCount: 0,
        assetsEpoch: 0n,
        assetsJson: "[]",
        neededFallbackScripts: 1 << 5, // FALLBACK_SCRIPT_THAI
        onRegisterFont: (key) => {
          registered.push(key);
          config.neededFallbackScripts = 0;
          return true;
        },
      };
      const { canvas } = makeFakeWasmCanvas(config);
      let resolveFontsUpdated!: () => void;
      const fontsUpdated = new Promise<void>((r) => {
        resolveFontsUpdated = r;
      });
      const readFrameView = createFrameViewReader(canvas, new WebAssembly.Memory({ initial: 1 }), 9n, {
        onFontsUpdated: () => {
          updated++;
          resolveFontsUpdated();
        },
      });

      readFrameView(DEFAULT_QUERY);
      await fontsUpdated;
      assert.deepEqual(registered, ["NotoSansThai-Regular"]);
      assert.equal(updated, 1);
      assert.equal(config.neededFallbackScripts, 0);
    } finally {
      globalThis.fetch = prevFetch;
    }
  });
});
