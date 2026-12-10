import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { buildRestingWidgetSrcdoc, sanitizeRestingWidgetHtml, WIDGET_RESTING_CSP } from "../widget-srcdoc.ts";
import { type DrawableCanvasLike, HtmlInCanvasPool, supportsHtmlInCanvas } from "./html-in-canvas.ts";
import { type LiveDrawableHost, syncLiveDrawableGeometry } from "./html-in-canvas-live.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
import { FULL_UV_RECT, type LiveDrawableSlice } from "./live-drawable-slice.ts";
import type { GpuDeviceLike, GpuPipelineLike, GpuTextureLike } from "./webgpu-types.ts";

interface FakeEl {
  tagName: string;
  attrs: Map<string, string>;
  listeners: Map<string, ((ev: Event) => void)[]>;
  style: { cssText: string; width: string; height: string };
  srcdoc: string;
  tabIndex: number;
  removed: boolean;
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | null;
  addEventListener(type: string, fn: (ev: Event) => void): void;
  removeEventListener(type: string, fn: (ev: Event) => void): void;
  dispatch(type: string, ev?: Partial<Event> & { changedElements?: Element[] }): void;
  remove(): void;
}

function makeFakeElement(tag: string): FakeEl {
  const attrs = new Map<string, string>();
  const listeners = new Map<string, ((ev: Event) => void)[]>();
  return {
    tagName: tag.toUpperCase(),
    attrs,
    listeners,
    style: { cssText: "", width: "", height: "" },
    srcdoc: "",
    tabIndex: 0,
    removed: false,
    setAttribute(name: string, val: string) {
      attrs.set(name, val);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
    addEventListener(type: string, fn: (ev: Event) => void) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      const list = listeners.get(type);
      if (!list) return;
      listeners.set(
        type,
        list.filter((f) => f !== fn),
      );
    },
    dispatch(type: string, ev?: Partial<Event> & { changedElements?: Element[] }) {
      for (const fn of listeners.get(type) ?? []) fn((ev ?? { type }) as Event);
    },
    remove() {
      this.removed = true;
    },
  };
}

function makeFakeGpu(withDrawElement: boolean) {
  const textures: (GpuTextureLike & { destroyed: boolean })[] = [];
  const drawCalls: { source: unknown; texture: GpuTextureLike }[] = [];
  const device: GpuDeviceLike = {
    limits: { maxTextureDimension2D: 4096 },
    queue: {
      writeBuffer: () => undefined,
      writeTexture: () => undefined,
      copyExternalImageToTexture: () => undefined,
      ...(withDrawElement
        ? {
            drawElementImageToTexture: (src, dst) => {
              drawCalls.push({ source: src.source, texture: dst.texture });
            },
          }
        : {}),
      submit: () => undefined,
    },
    createShaderModule: () => ({}),
    createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
    createBuffer: (d) => ({ size: d.size, destroy: () => undefined }),
    createTexture: (d) => {
      const tex = {
        width: d.size[0],
        height: d.size[1],
        destroyed: false,
        createView: () => ({ tex }),
        destroy() {
          this.destroyed = true;
        },
      };
      textures.push(tex);
      return tex;
    },
    createSampler: () => ({}),
    createBindGroup: (desc) => ({ bindGroup: desc }),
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
  const pipeline: GpuPipelineLike = { getBindGroupLayout: () => ({}) };
  return { device, pipeline, textures, drawCalls };
}

function makeWidgetHtmlDesc(nodeId: string, w = 280, h = 180): ImageAssetDescriptor {
  return {
    texture_id: 7,
    kind: "widget_html",
    node_id: nodeId,
    world_width: w,
    world_height: h,
    target_px_w: w * 2,
    target_px_h: h * 2,
  };
}

void describe("HTML-in-Canvas sanitization & resting srcdoc", () => {
  void it("strips scripts, frames, meta/base tags, inline handlers, and javascript URLs", () => {
    const dirty =
      '<meta http-equiv="refresh" content="0;url=https://evil.test"><script>alert(1)</script>' +
      '<div onclick="pwn()" onmouseover=pwn2()><a href="javascript:alert(2)">Link</a><iframe src="https://x"></iframe><b>Safe</b></div>';
    const clean = sanitizeRestingWidgetHtml(dirty);
    assert.ok(!clean.toLowerCase().includes("<script"));
    assert.ok(!clean.toLowerCase().includes("<meta"));
    assert.ok(!clean.toLowerCase().includes("<iframe"));
    assert.ok(!clean.toLowerCase().includes("onclick"));
    assert.ok(!clean.toLowerCase().includes("onmouseover"));
    assert.ok(!clean.toLowerCase().includes("javascript:"));
    assert.ok(clean.includes("<b>Safe</b>"));
  });

  void it("builds resting srcdoc with script-src none CSP and OKLCH light/dark tokens", () => {
    const darkDoc = buildRestingWidgetSrcdoc({ html: "<div>Card</div>", title: "Demo", isDark: true });
    assert.ok(darkDoc.includes(WIDGET_RESTING_CSP));
    assert.ok(darkDoc.includes("script-src 'none'"));
    assert.ok(darkDoc.includes('data-theme="dark"'));
    assert.ok(darkDoc.includes("--ctx-surface"));

    const lightDoc = buildRestingWidgetSrcdoc({ html: "<div>Card</div>", title: "Demo", isDark: false });
    assert.ok(lightDoc.includes('data-theme="light"'));
  });
});

void describe("HtmlInCanvasPool feature detection & WebGPU texture lifecycle", () => {
  void it("detects HTML-in-Canvas when canvas exposes getElementImageDefaultSize or Chrome 156 captureElementImage", () => {
    const gpuOn = makeFakeGpu(true);
    const gpuOff = makeFakeGpu(false);
    const defaultSizeCanvas = { content: "fallback", getElementImageDefaultSize: () => ({ width: 100, height: 100 }) };
    const captureCanvas = { content: "fallback", captureElementImage: () => ({ width: 200, height: 100 }) };
    const plainCanvas = {};

    assert.equal(supportsHtmlInCanvas(defaultSizeCanvas as unknown as HTMLCanvasElement, gpuOn.device), true);
    assert.equal(supportsHtmlInCanvas(captureCanvas as unknown as HTMLCanvasElement, gpuOn.device), true);
    assert.equal(supportsHtmlInCanvas(captureCanvas as unknown as HTMLCanvasElement, gpuOff.device), false);
    assert.equal(supportsHtmlInCanvas(plainCanvas as unknown as HTMLCanvasElement, gpuOn.device), false);
    assert.equal(supportsHtmlInCanvas(null, gpuOn.device), false);
  });

  void it("uploads live drawable iframes via Chrome 156 captureElementImage and closes handles", () => {
    let closedCount = 0;
    const canvasBase = makeFakeElement("canvas");
    const canvas = Object.assign(canvasBase, {
      content: "fallback",
      captureElementImage: () => ({
        width: 760,
        height: 620,
        close: () => {
          closedCount += 1;
        },
      }),
    }) as unknown as DrawableCanvasLike;

    const { device, pipeline, textures, drawCalls } = makeFakeGpu(true);
    const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
    const liveIframe = makeFakeElement("iframe") as unknown as HTMLIFrameElement;
    pool.registerLiveElement("w-c156", liveIframe);

    const slot = pool.resolve(makeWidgetHtmlDesc("w-c156"));
    assert.ok(slot);
    assert.equal(slot.state, IMAGE_STATE_TEXTURE);
    assert.equal(textures[0]!.width, 760);
    assert.equal(textures[0]!.height, 620);
    assert.equal(drawCalls.length, 1);
    assert.equal(closedCount, 1);

    // Cached steady-state frame does not re-capture or re-upload.
    assert.ok(pool.resolve(makeWidgetHtmlDesc("w-c156")));
    assert.equal(drawCalls.length, 1);
    assert.equal(closedCount, 1);
    assert.equal(pool.resolve(makeWidgetHtmlDesc("unregistered")), null);
    pool.dispose();
    assert.equal(textures[0]!.destroyed, true);
  });

  void it("uploads live drawable iframes via Chrome 158 getElementImageDefaultSize and snapshots live GPU textures", async () => {
    const origDoc = globalThis.document;
    const origImageData = globalThis.ImageData;
    globalThis.ImageData = class FakeImageData {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, w: number, h: number) {
        this.data = data;
        this.width = w;
        this.height = h;
      }
    } as unknown as typeof ImageData;
    globalThis.document = {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ putImageData: () => undefined, drawImage: () => undefined }),
        toDataURL: () => "data:image/png;base64,iVBORw0KGgo=",
      }),
    } as unknown as Document;

    try {
      const canvasBase = makeFakeElement("canvas");
      const canvas = Object.assign(canvasBase, {
        content: "fallback",
        getElementImageDefaultSize: () => ({ width: 560, height: 360 }),
      }) as unknown as DrawableCanvasLike;

      const { device, pipeline, textures, drawCalls } = makeFakeGpu(true);
      let copyCalls = 0;
      let submitted = 0;
      let bufferDestroyed = false;
      device.queue.submit = () => {
        submitted += 1;
      };
      device.createCommandEncoder = () => ({
        beginRenderPass: () => ({
          setPipeline: () => undefined,
          setBindGroup: () => undefined,
          draw: () => undefined,
          end: () => undefined,
        }),
        copyTextureToBuffer: () => {
          copyCalls += 1;
        },
        finish: () => ({}),
      });
      device.createBuffer = (d) => ({
        size: d.size,
        mapAsync: () => Promise.resolve(),
        getMappedRange: () => new ArrayBuffer(d.size),
        unmap: () => undefined,
        destroy: () => {
          bufferDestroyed = true;
        },
      });

      const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
      assert.equal(canvasBase.getAttribute("content"), "drawable");
      const liveIframe = makeFakeElement("iframe") as unknown as HTMLIFrameElement;
      pool.registerLiveElement("w-1", liveIframe);

      const slot1 = pool.resolve(makeWidgetHtmlDesc("w-1"));
      assert.ok(slot1);
      assert.equal(slot1.state, IMAGE_STATE_TEXTURE);
      assert.equal(drawCalls.length, 1);
      assert.equal(textures[0]!.width, 560);
      assert.equal(textures[0]!.height, 360);

      // captureLiveSnapshot submits GPU copy synchronously so immediate unregister still yields the frame.
      const pending = pool.captureLiveSnapshot("w-1");
      assert.ok(pending);
      assert.equal(copyCalls, 1);
      assert.equal(submitted, 1);
      pool.unregisterLiveElement("w-1", liveIframe);
      assert.equal(textures[0]!.destroyed, true);

      const url = await pending;
      assert.equal(url, "data:image/png;base64,iVBORw0KGgo=");
      assert.equal(bufferDestroyed, true);
      assert.equal(pool.captureLiveSnapshot("w-1"), null);
      pool.dispose();
    } finally {
      globalThis.document = origDoc;
      globalThis.ImageData = origImageData;
    }
  });

  void it("prefers registered live drawable iframes, repaints on notify/paint, and cleans up on unregister", () => {
    let clearedEl: Element | null = null;
    let paintRequests = 0;
    let failCapture = false;
    const canvasBase = makeFakeElement("canvas");
    const canvas = Object.assign(canvasBase, {
      content: "fallback",
      requestPaint: () => {
        paintRequests += 1;
      },
      clearElementGeometry: (el: Element) => {
        clearedEl = el;
      },
      captureElementImage: () => {
        if (failCapture) throw new Error("No cached paint record for element.");
        return { width: 400, height: 300, close: () => undefined };
      },
    }) as unknown as DrawableCanvasLike;

    const { device, pipeline, textures, drawCalls } = makeFakeGpu(true);
    const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
    let dirty = 0;
    pool.setOnDirty(() => {
      dirty += 1;
    });

    const liveIframe = makeFakeElement("iframe") as unknown as HTMLIFrameElement;
    pool.registerLiveElement("w-live", liveIframe);
    assert.equal(pool.liveCount, 1);
    assert.equal(paintRequests, 1);
    assert.equal(dirty, 1);

    const s1 = pool.resolve(makeWidgetHtmlDesc("w-live"));
    assert.ok(s1);
    assert.equal(s1.state, IMAGE_STATE_TEXTURE);
    assert.equal(drawCalls.length, 1);
    assert.equal(textures.length, 1);

    // Notify repaint coalesces into a single requestPaint and reuses existing texture until paint fires.
    pool.notifyLiveRepaint("w-live");
    pool.notifyLiveRepaint("w-live");
    assert.equal(paintRequests, 1);
    assert.ok(pool.resolve(makeWidgetHtmlDesc("w-live")));
    assert.equal(drawCalls.length, 1);

    // Transient missing paint record on paint preserves the last valid texture instead of flashing blank.
    failCapture = true;
    canvasBase.dispatch("paint", { changedElements: [liveIframe] });
    const preserved = pool.resolve(makeWidgetHtmlDesc("w-live"));
    assert.ok(preserved);
    assert.equal(preserved.state, IMAGE_STATE_TEXTURE);
    assert.equal(drawCalls.length, 1);

    // Paint event uploads synchronously when Blink has a fresh paint record.
    failCapture = false;
    canvasBase.dispatch("paint", { changedElements: [liveIframe] });
    assert.equal(drawCalls.length, 2);

    // Unregister destroys texture and clears canvas element geometry.
    pool.unregisterLiveElement("w-live", liveIframe);
    assert.equal(pool.liveCount, 0);
    assert.equal(textures[0]!.destroyed, true);
    assert.equal(clearedEl, liveIframe as unknown as Element);
    pool.dispose();
  });

  void it("omits CSS transform on Chrome 158+ where updateElementGeometry drives layout and uses CSS px", () => {
    class FakeMatrix {
      e = 0;
      f = 0;
      a = 1;
      d = 1;
      translate(x: number, y: number) {
        const m = new FakeMatrix();
        m.e = this.e + x;
        m.f = this.f + y;
        m.a = this.a;
        m.d = this.d;
        return m;
      }
      translateSelf(x: number, y: number) {
        this.e += x;
        this.f += y;
        return this;
      }
      rotateSelf() {
        return this;
      }
      scaleSelf(s: number) {
        this.a *= s;
        this.d *= s;
        return this;
      }
    }
    const origMatrix = globalThis.DOMMatrix;
    const origDpr = globalThis.devicePixelRatio;
    globalThis.DOMMatrix = FakeMatrix as unknown as typeof DOMMatrix;
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 2, configurable: true });
    try {
      const makeDoc = (geoMovesBox: boolean) => {
        const doc = {
          body: { appendChild: () => undefined },
          createElement(tag: string) {
            let left = 0;
            const el = {
              tagName: tag.toUpperCase(),
              style: { cssText: "", width: "", height: "", transform: "", pointerEvents: "" },
              setAttribute: () => undefined,
              appendChild: () => undefined,
              remove: () => undefined,
              getBoundingClientRect: () => ({ left }),
              updateElementGeometry: (
                child: { _setLeft?: (x: number) => void },
                opts: { canvasTransform: FakeMatrix },
              ) => {
                if (geoMovesBox) child._setLeft?.(opts.canvasTransform.e);
              },
              _setLeft: (x: number) => {
                left = x;
              },
            };
            return el;
          },
        };
        return doc as unknown as Document;
      };

      const widget = { screen_x: 35, screen_y: 540, screen_width: 765, screen_height: 432, zoom: 1.8, rotation_rad: 0 };
      const slice: LiveDrawableSlice = {
        worldW: 425,
        worldH: 240,
        cropX: 50,
        cropY: 20,
        hostCssW: 500,
        hostCssH: 300,
        rasterScale: 2,
        uvRect: { u0: 50 / 425, v0: 20 / 240, u1: 300 / 425, v1: 170 / 240 },
        isFull: false,
      };
      const makeHost = (initTransform: string): LiveDrawableHost =>
        ({
          hostEl: { style: { width: "", height: "", transform: initTransform, pointerEvents: "" } },
          iframe: { style: { width: "", height: "", zoom: "", left: "", top: "", pointerEvents: "" } },
        }) as unknown as LiveDrawableHost;

      // Chrome 158+ mode: updateElementGeometry shifts hostEl box -> style.transform stays empty; offset = crop * z.
      let last158: FakeMatrix | null = null;
      let calls158 = 0;
      const canvas158 = {
        ownerDocument: makeDoc(true),
        updateElementGeometry: (_el: Element, opts: { canvasTransform: FakeMatrix }) => {
          last158 = opts.canvasTransform;
          calls158 += 1;
        },
      } as unknown as HTMLCanvasElement;
      const host158 = makeHost("translate3d(1px, 2px, 0)");
      const changed158 = syncLiveDrawableGeometry(canvas158, host158, widget, { interactive: true, slice });
      assert.equal(calls158, 1);
      // Repeating sync with identical geometry must not re-call updateElementGeometry (prevents Blink paint ping-pong).
      assert.equal(syncLiveDrawableGeometry(canvas158, host158, widget, { interactive: true, slice }), false);
      assert.equal(calls158, 1);
      assert.equal(changed158, true);
      assert.equal(host158.iframe.style.width, "425px");
      assert.equal(host158.iframe.style.height, "240px");
      assert.equal(host158.iframe.style.zoom, "2");
      assert.equal(host158.iframe.style.left, "-50px");
      assert.equal(host158.iframe.style.top, "-20px");
      assert.equal(host158.hostEl.style.width, "500px");
      assert.equal(host158.hostEl.style.height, "300px");
      assert.equal(host158.hostEl.style.transform, "");
      assert.equal(host158.hostEl.style.pointerEvents, "auto");
      assert.equal(host158.iframe.style.pointerEvents, "auto");
      assert.equal(last158!.e, 35 + 50 * 1.8);
      assert.equal(last158!.f, 540 + 20 * 1.8);
      assert.equal(last158!.a, 0.9);
      // Repeating at the same slice reports no raster change.
      assert.equal(syncLiveDrawableGeometry(canvas158, host158, widget, { interactive: true, slice }), false);

      // Chrome 156 / Electron 45 fallback mode: updateElementGeometry does not shift box -> CSS transform is applied.
      let last156: FakeMatrix | null = null;
      const canvas156 = {
        ownerDocument: makeDoc(false),
        updateElementGeometry: (_el: Element, opts: { canvasTransform: FakeMatrix }) => {
          last156 = opts.canvasTransform;
        },
      } as unknown as HTMLCanvasElement;
      const host156 = makeHost("");
      const fullSlice: LiveDrawableSlice = {
        worldW: 425,
        worldH: 240,
        cropX: 0,
        cropY: 0,
        hostCssW: 850,
        hostCssH: 480,
        rasterScale: 2,
        uvRect: FULL_UV_RECT,
        isFull: true,
      };
      syncLiveDrawableGeometry(canvas156, host156, widget, { interactive: false, slice: fullSlice });
      assert.equal(host156.iframe.style.zoom, "2");
      assert.equal(host156.hostEl.style.transform, "translate3d(35px, 540px, 0) scale(0.9)");
      assert.equal(host156.hostEl.style.pointerEvents, "none");
      assert.equal(last156!.e, 35);
      assert.equal(last156!.a, 0.9);
    } finally {
      globalThis.DOMMatrix = origMatrix;
      Object.defineProperty(globalThis, "devicePixelRatio", { value: origDpr, configurable: true });
    }
  });
});
