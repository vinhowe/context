import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { GRID_WGSL, INK_WGSL, RECT_WGSL } from "./generated-core-shaders.ts";
import { INK_ATLAS_WGSL, RETICLE_WGSL } from "./generated-overlay-shaders.ts";
import { IMAGE_WGSL } from "./image-shader.ts";
import { createUploadPacer } from "./mipmap.ts";
import { SLUG_WGSL } from "./slug-shader.ts";
import { isLinearSurfaceFormat, writeFrameUniforms } from "./webgpu-helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

void describe("HDR Slice 1: unified extended linear sRGB (scRGB) color pipeline (ctx-dbb370)", () => {
  void it("classifies floating-point swapchain formats as linear targets and writes uniform slot 7", () => {
    assert.equal(isLinearSurfaceFormat("rgba16float"), true);
    assert.equal(isLinearSurfaceFormat("rgba32float"), true);
    assert.equal(isLinearSurfaceFormat("bgra8unorm"), false);
    assert.equal(isLinearSurfaceFormat("rgba8unorm"), false);

    const written: number[][] = [];
    const mockDevice = {
      queue: {
        writeBuffer(_buf: unknown, _off: number, data: Float32Array) {
          written.push([...data]);
        },
      },
    } as never;
    const bufs = {
      uniformBuf: {} as never,
      reticleBuf: {} as never,
      uniformScratch: new Float32Array(8),
      reticleScratch: new Float32Array(8),
    };
    const frame = {
      originX: 10,
      originY: 20,
      viewportW: 800,
      viewportH: 600,
      zoom: 1,
      dpr: 2,
      isDark: true,
      rects: new Float32Array(0),
      inkSegments: new Float32Array(0),
      drawOps: new Float32Array(0),
      reticle: null,
    } as never;

    writeFrameUniforms(mockDevice, bufs, frame, false);
    assert.equal(written.at(-1)?.[7], 0);
    writeFrameUniforms(mockDevice, bufs, frame, true);
    assert.equal(written.at(-1)?.[7], 1);
    writeFrameUniforms(mockDevice, bufs, frame, 2);
    assert.equal(written.at(-1)?.[7], 2);
  });

  void it("threads cam.is_linear across all WGSL and Metal shaders with 1:1 parity", () => {
    for (const [name, wgsl] of [
      ["GRID_WGSL", GRID_WGSL],
      ["RECT_WGSL", RECT_WGSL],
      ["INK_WGSL", INK_WGSL],
      ["INK_ATLAS_WGSL", INK_ATLAS_WGSL],
      ["IMAGE_WGSL", IMAGE_WGSL],
      ["RETICLE_WGSL", RETICLE_WGSL],
      ["SLUG_WGSL", SLUG_WGSL],
    ] as const) {
      assert.match(wgsl, /is_linear:\s*f32/, `${name} must declare is_linear in CameraUniforms`);
      assert.match(wgsl, /encode_surface_rgb/, `${name} must route RGB through encode_surface_rgb`);
    }
    assert.match(GRID_WGSL, /fn linear_to_extended_srgb\(/);
    assert.match(GRID_WGSL, /return linear_to_extended_srgb\(lin\)/);
    assert.match(GRID_WGSL, /fn linear_srgb_to_linear_p3\(/);
    const gridFs = GRID_WGSL.slice(GRID_WGSL.indexOf("@fragment"));
    assert.doesNotMatch(gridFs, /\blog2\b|\bexp2\b|oklch_to_surface/);
    for (const [name, wgsl] of [
      ["RECT_WGSL", RECT_WGSL],
      ["INK_WGSL", INK_WGSL],
      ["INK_ATLAS_WGSL", INK_ATLAS_WGSL],
      ["RETICLE_WGSL", RETICLE_WGSL],
      ["SLUG_WGSL", SLUG_WGSL],
    ] as const) {
      const fs = wgsl.slice(wgsl.indexOf("@fragment"));
      assert.doesNotMatch(
        fs,
        /encode_surface_rgb|linear_to_srgb/,
        `${name} fs_main must not run per-pixel gamma pow() on flat colors`,
      );
    }
    assert.doesNotMatch(SLUG_WGSL, /pow\(raw_cov,\s*mix\(0\.72,\s*1\.28,\s*lum\)\)/);

    for (const metalFile of [
      "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedGridShader.metal",
      "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedRectShader.metal",
      "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedInkShader.metal",
      "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedImageShader.metal",
      "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedSlugShader.metal",
    ]) {
      const src = readFileSync(resolve(REPO_ROOT, metalFile), "utf8");
      assert.match(src, /float is_linear;/, `${metalFile} must declare float is_linear`);
    }
    const inkMetal = readFileSync(
      resolve(REPO_ROOT, "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedInkShader.metal"),
      "utf8",
    );
    assert.match(inkMetal, /sd_quad_bezier\(/);
    assert.match(inkMetal, /ink_join_clipped\(/);
    assert.match(INK_WGSL, /sd_quad_bezier\(/);
    assert.match(INK_WGSL, /ink_join_clipped\(/);
    assert.match(INK_ATLAS_WGSL, /sd_quad_bezier\(/);
    assert.match(INK_ATLAS_WGSL, /ink_join_clipped\(/);
    const slugMetal = readFileSync(
      resolve(REPO_ROOT, "apps/canvas-ipad/Sources/GeneratedShaders/GeneratedSlugShader.metal"),
      "utf8",
    );
    assert.match(SLUG_WGSL, /max\(xh\.y \+ yv\.y,/);
    assert.match(slugMetal, /mix\(cov_dark,\s*cov_light,\s*percep_l\)/);
  });

  void it("upload pacer yields a frame even after a slow >12ms upload completes", async () => {
    let now = 100;
    let rafCount = 0;
    const origRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafCount++;
      queueMicrotask(() => cb(now));
      return rafCount;
    };
    try {
      const pace = createUploadPacer(() => now);
      await Promise.all([
        pace(() => {
          now += 25;
          return Promise.resolve();
        }),
        pace(() => {
          now += 5;
          return Promise.resolve();
        }),
      ]);
      assert.equal(rafCount, 1);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
    }
  });
});
