import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  type BackdropLiveProbe,
  estimateBackdropLuminance,
  notifyBackdropSubscribers,
  observeElementBackdrop,
  resolveAdaptiveObsidian,
} from "./backdrop-luminance.ts";
import { IMAGE_FLOATS_PER_QUAD } from "./image-shader.ts";
import { LUMA_GRID_SIZE, sampleLumaGrid } from "./luma-grid.ts";
import { DRAW_OP_IMAGE, DRAW_OP_RECT, type FrameView } from "./types.ts";

function makeFrame(overrides: Partial<FrameView> = {}): FrameView {
  return {
    originX: 0,
    originY: 0,
    zoom: 1,
    viewportW: 1280,
    viewportH: 820,
    dpr: 2,
    isDark: true,
    rects: new Float32Array(0),
    inkSegments: new Float32Array(0),
    drawOps: new Float32Array(0),
    glyphs: new Float32Array(0),
    slugCurves: new Float32Array(0),
    slugBands: new Uint32Array(0),
    slugEpoch: 0n,
    imageQuads: new Float32Array(0),
    imageAssets: [],
    imageAssetsEpoch: 0n,
    reticle: null,
    ...overrides,
  };
}

void describe("backdrop-luminance", () => {
  void it("returns canvas background lightness when no content overlaps the probe", () => {
    const dark = estimateBackdropLuminance(makeFrame({ isDark: true }), { x: 16, y: 16, w: 42, h: 42 }, () => null);
    const light = estimateBackdropLuminance(makeFrame({ isDark: false }), { x: 16, y: 16, w: 42, h: 42 }, () => null);
    assert.ok(dark < 0.25, `expected dark canvas lightness, got ${dark}`);
    assert.ok(light > 0.9, `expected light canvas lightness, got ${light}`);
  });

  void it("detects bright cards over dark canvas and ignores hollow border-only rects", () => {
    // Filled white card covering [0..200, 0..200] + hollow black border rect on top
    const rects = new Float32Array([0, 0, 200, 200, 1, 1, 1, 1, 8, 0, 0, 0, 0, 0, 200, 200, 0, 0, 0, 1, 8, 0, 2, 1]);
    const drawOps = new Float32Array([DRAW_OP_RECT, 0, 2, 1, 0, 0, 200, 200]);
    const lum = estimateBackdropLuminance(
      makeFrame({ isDark: true, rects, drawOps }),
      { x: 16, y: 16, w: 42, h: 42 },
      () => null,
    );
    assert.ok(lum > 0.95, `expected white card lightness near 1.0, got ${lum}`);
  });

  void it("samples cached image luma grids at exact UV coordinates inside overlapping image quads", () => {
    const buf = new ArrayBuffer(IMAGE_FLOATS_PER_QUAD * 4);
    const f32 = new Float32Array(buf);
    const u32 = new Uint32Array(buf);
    f32.set([0, 0, 200, 200, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]);
    u32[11] = 42;
    const grid = new Uint8Array(LUMA_GRID_SIZE * LUMA_GRID_SIZE);
    // Left half bright white (245), right half near black (20)
    for (let y = 0; y < LUMA_GRID_SIZE; y++) {
      for (let x = 0; x < LUMA_GRID_SIZE; x++) {
        grid[y * LUMA_GRID_SIZE + x] = x < LUMA_GRID_SIZE / 2 ? 245 : 20;
      }
    }
    const drawOps = new Float32Array([DRAW_OP_IMAGE, 0, 1, 1, 0, 0, 200, 200]);
    const frame = makeFrame({ isDark: true, imageQuads: f32, drawOps });
    const sampler = (id: number, u: number, v: number) => (id === 42 ? sampleLumaGrid(grid, u, v) : null);

    const leftLum = estimateBackdropLuminance(frame, { x: 16, y: 16, w: 42, h: 42 }, sampler);
    const rightLum = estimateBackdropLuminance(frame, { x: 140, y: 16, w: 42, h: 42 }, sampler);
    assert.ok(leftLum > 0.9, `expected bright left region, got ${leftLum}`);
    assert.ok(rightLum < 0.15, `expected dark right region, got ${rightLum}`);
  });

  void it("applies hysteresis around mid-gray to prevent Porcelain/Obsidian chatter", () => {
    assert.equal(resolveAdaptiveObsidian(0.85, false, false), true);
    assert.equal(resolveAdaptiveObsidian(0.5, true, false), true);
    assert.equal(resolveAdaptiveObsidian(0.5, false, false), false);
    assert.equal(resolveAdaptiveObsidian(0.2, true, false), false);
    assert.equal(resolveAdaptiveObsidian(null, true, false), false);
    assert.equal(resolveAdaptiveObsidian(null, false, true), true);
  });

  void it("handles detached zero-length WASM ArrayBuffers without throwing", () => {
    const detachedBuf = new ArrayBuffer(16);
    const detachedView = new Float32Array(detachedBuf);
    structuredClone(detachedBuf, { transfer: [detachedBuf] });
    assert.equal(detachedBuf.byteLength, 0);
    const lum = estimateBackdropLuminance(
      makeFrame({ isDark: true, imageQuads: detachedView, rects: detachedView }),
      { x: 16, y: 16, w: 42, h: 42 },
      () => null,
    );
    assert.ok(lum < 0.25, `expected dark canvas fallback without throwing, got ${lum}`);
  });

  void it("handles rotated cards and coarse AABB culling of off-corner rects accurately", () => {
    // 100 off-corner white rects far away + 1 rotated white card centered directly over the probe
    const rects = new Float32Array(101 * 12);
    for (let i = 0; i < 100; i++) {
      rects.set([500 + i * 20, 500, 100, 100, 1, 1, 1, 1, 0, 0, 0, 0], i * 12);
    }
    rects.set([0, 0, 100, 100, 1, 1, 1, 1, 0, Math.PI / 4, 0, 0], 100 * 12);
    const drawOps = new Float32Array([DRAW_OP_RECT, 0, 101, 1, 0, 0, 0, 0]);
    const lum = estimateBackdropLuminance(
      makeFrame({ isDark: true, rects, drawOps }),
      { x: 28, y: 28, w: 42, h: 42 },
      () => null,
    );
    assert.ok(lum > 0.95, `expected rotated card over probe to read bright white, got ${lum}`);
  });

  void it("uses a 32x32 luma grid for crisp narrow bright features", () => {
    assert.equal(LUMA_GRID_SIZE, 32);
  });

  void it("flushes trailing frame after the 64ms throttle window settles", async () => {
    const prevRo = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    };
    try {
      const rootEl = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 820 }) } as HTMLElement;
      const logoEl = {
        closest: () => rootEl,
        getBoundingClientRect: () => ({ left: 16, top: 16, width: 42, height: 42 }),
      } as unknown as HTMLElement;
      const samples: number[] = [];
      let resolveTrailing: ((lum: number) => void) | null = null;
      const trailingSample = new Promise<number>((resolve) => {
        resolveTrailing = resolve;
      });
      const unsub = observeElementBackdrop(logoEl, (lum) => {
        samples.push(lum);
        if (samples.length === 2) resolveTrailing?.(lum);
      });
      const darkFrame = makeFrame({ isDark: true });
      const whiteRect = new Float32Array([0, 0, 200, 200, 1, 1, 1, 1, 0, 0, 0, 0]);
      const brightFrame = makeFrame({
        isDark: true,
        rects: whiteRect,
        drawOps: new Float32Array([DRAW_OP_RECT, 0, 1, 1, 0, 0, 200, 200]),
      });
      notifyBackdropSubscribers(rootEl, darkFrame, () => null);
      notifyBackdropSubscribers(rootEl, brightFrame, () => null);
      assert.equal(samples.length, 1);
      assert.ok((samples[0] ?? 1) < 0.25);
      const settled = await trailingSample;
      assert.equal(samples.length, 2);
      assert.ok(settled > 0.95, `expected trailing settle flush to deliver bright frame, got ${settled}`);
      unsub();
    } finally {
      globalThis.ResizeObserver = prevRo;
    }
  });

  void it("dispatches async live-texture probe for overlapping live widgets and respects opaque rects on top", () => {
    const prevRo = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe(): void {}
      disconnect(): void {}
      unobserve(): void {}
    };
    try {
      const rootEl = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 820 }) } as HTMLElement;
      const logoEl = {
        closest: () => rootEl,
        getBoundingClientRect: () => ({ left: 16, top: 16, width: 42, height: 42 }),
      } as unknown as HTMLElement;
      const samples: number[] = [];
      const unsub = observeElementBackdrop(logoEl, (lum) => samples.push(lum));

      const buf = new ArrayBuffer(IMAGE_FLOATS_PER_QUAD * 4);
      const f32 = new Float32Array(buf);
      const u32 = new Uint32Array(buf);
      f32.set([0, 0, 200, 200, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 1, 1]);
      u32[11] = 7;

      const fakeTex = { width: 64, height: 64, createView: () => ({}), destroy: () => undefined };
      const holder: { cb: ((luma: number) => void) | null } = { cb: null };
      let mode: "dispatched" | "busy" = "dispatched";
      const liveProbe: BackdropLiveProbe = {
        getSlot: (id) => (id === 7 ? { texture: fakeTex } : null),
        dispatch: (_slot, _pts, onResult) => {
          if (mode === "busy") return "busy";
          holder.cb = onResult;
          return "dispatched";
        },
      };

      const liveFrame = makeFrame({
        isDark: true,
        imageQuads: f32,
        drawOps: new Float32Array([DRAW_OP_IMAGE, 0, 1, 1, 0, 0, 200, 200]),
      });
      notifyBackdropSubscribers(rootEl, liveFrame, () => null, liveProbe);
      assert.equal(samples.length, 0);
      assert.ok(holder.cb !== null);
      holder.cb(0.92);
      assert.equal(samples.length, 1);
      assert.ok((samples[0] ?? 0) > 0.9);

      // When busy, do not clobber with empty dark canvas fallback
      mode = "busy";
      notifyBackdropSubscribers(rootEl, makeFrame({ ...liveFrame, isDark: false }), () => null, liveProbe);
      assert.equal(samples.length, 1);

      // Opaque dark card drawn ON TOP of the live widget suppresses the live probe beneath it
      const darkCard = new Float32Array([0, 0, 200, 200, 0, 0, 0, 1, 0, 0, 0, 0]);
      const coveredFrame = makeFrame({
        isDark: true,
        imageQuads: f32,
        rects: darkCard,
        drawOps: new Float32Array([DRAW_OP_IMAGE, 0, 1, 1, 0, 0, 200, 200, DRAW_OP_RECT, 0, 1, 1, 0, 0, 200, 200]),
      });
      mode = "dispatched";
      notifyBackdropSubscribers(rootEl, coveredFrame, () => null, liveProbe);
      assert.equal(samples.length, 2);
      assert.ok((samples[1] ?? 1) < 0.05, `expected covering dark card to override live widget, got ${samples[1]}`);
      unsub();
    } finally {
      globalThis.ResizeObserver = prevRo;
    }
  });
});
