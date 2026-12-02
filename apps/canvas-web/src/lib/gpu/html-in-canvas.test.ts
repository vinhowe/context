import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ImageAssetDescriptor } from "../wasm/types.ts";
import { buildRestingWidgetSrcdoc, sanitizeRestingWidgetHtml, WIDGET_RESTING_CSP } from "../widget-srcdoc.ts";
import { type DrawableCanvasLike, HtmlInCanvasPool, supportsHtmlInCanvas } from "./html-in-canvas.ts";
import { syncLiveDrawableGeometry } from "./html-in-canvas-live.ts";
import { IMAGE_STATE_TEXTURE } from "./image-shader.ts";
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

  void it("uploads via Chrome 156 captureElementImage and closes ElementImage handles", () => {
    const origDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => makeFakeElement(tag) as unknown as HTMLElement,
    } as unknown as Document;

    try {
      const children: FakeEl[] = [];
      let closedCount = 0;
      const canvasBase = makeFakeElement("canvas");
      const canvas = Object.assign(canvasBase, {
        content: "fallback",
        appendChild: (el: FakeEl) => {
          children.push(el);
          return el;
        },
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
      pool.syncSources(new Map([["w-c156", { html: "<div>Retina</div>", title: "R", revisionKey: "r1" }]]));
      assert.equal(pool.resolve(makeWidgetHtmlDesc("w-c156"), true), null);

      const iframe = children[0];
      assert.ok(iframe);
      iframe.dispatch("load");

      const slot = pool.resolve(makeWidgetHtmlDesc("w-c156"), true);
      assert.ok(slot);
      assert.equal(slot.state, IMAGE_STATE_TEXTURE);
      assert.equal(textures[0]!.width, 760);
      assert.equal(textures[0]!.height, 620);
      assert.equal(drawCalls.length, 1);
      assert.equal(closedCount, 1);

      // Cached steady-state frame does not re-capture or re-upload.
      assert.ok(pool.resolve(makeWidgetHtmlDesc("w-c156"), true));
      assert.equal(drawCalls.length, 1);
      assert.equal(closedCount, 1);
      pool.dispose();
    } finally {
      globalThis.document = origDoc;
    }
  });

  void it("mounts scriptless drawable iframes, uploads on load & paint, and cleans up on dispose", () => {
    const created: FakeEl[] = [];
    const origDoc = globalThis.document;
    globalThis.document = {
      createElement: (tag: string) => {
        const el = makeFakeElement(tag);
        created.push(el);
        return el as unknown as HTMLElement;
      },
    } as unknown as Document;

    try {
      const children: FakeEl[] = [];
      let paintRequests = 0;
      const canvasBase = makeFakeElement("canvas");
      const canvas = Object.assign(canvasBase, {
        content: "fallback",
        appendChild: (el: FakeEl) => {
          children.push(el);
          return el;
        },
        requestPaint: () => {
          paintRequests += 1;
        },
        getElementImageDefaultSize: () => ({ width: 560, height: 360 }),
      }) as unknown as DrawableCanvasLike;

      const { device, pipeline, textures, drawCalls } = makeFakeGpu(true);
      const pool = new HtmlInCanvasPool({ canvas, device, pipeline, sampler: {}, maxDim: 4096 });
      let dirtyCount = 0;
      pool.setOnDirty(() => {
        dirtyCount += 1;
      });
      assert.equal(canvasBase.getAttribute("content"), "drawable");

      pool.syncSources(new Map([["w-1", { html: "<div>Hello</div>", title: "T", revisionKey: "r1" }]]));
      // Before iframe load completes, returns null so fallback snapshot or loading state renders cleanly.
      assert.equal(pool.resolve(makeWidgetHtmlDesc("w-1"), false), null);
      assert.equal(children.length, 1);
      const iframe = children[0];
      assert.ok(iframe);
      assert.equal(iframe.getAttribute("drawable"), "");
      assert.equal(iframe.getAttribute("sandbox"), "allow-same-origin");
      assert.equal(iframe.getAttribute("inert"), "");

      // Simulate iframe load -> triggers dirty & uploads via drawElementImageToTexture.
      iframe.dispatch("load");
      assert.equal(paintRequests, 1);
      assert.equal(dirtyCount, 1);

      const slot1 = pool.resolve(makeWidgetHtmlDesc("w-1"), false);
      assert.ok(slot1);
      assert.equal(slot1.state, IMAGE_STATE_TEXTURE);
      assert.equal(drawCalls.length, 1);
      assert.equal(textures.length, 1);
      assert.equal(textures[0]!.width, 560);
      assert.equal(textures[0]!.height, 360);

      // Second frame with no changes reuses cached texture (zero extra GPU uploads).
      const slot2 = pool.resolve(makeWidgetHtmlDesc("w-1"), false);
      assert.ok(slot2);
      assert.equal(drawCalls.length, 1);

      // Paint event on canvas marks iframe dirty and re-uploads into the existing texture.
      canvasBase.dispatch("paint", { changedElements: [iframe as unknown as Element] });
      assert.equal(dirtyCount, 2);
      assert.ok(pool.resolve(makeWidgetHtmlDesc("w-1"), false));
      assert.equal(drawCalls.length, 2);
      assert.equal(textures.length, 1);

      // Dispose destroys textures and detaches iframe.
      pool.dispose();
      assert.equal(textures[0]!.destroyed, true);
      assert.equal(iframe.removed, true);
    } finally {
      globalThis.document = origDoc;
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

    const s1 = pool.resolve(makeWidgetHtmlDesc("w-live"), false);
    assert.ok(s1);
    assert.equal(s1.state, IMAGE_STATE_TEXTURE);
    assert.equal(drawCalls.length, 1);
    assert.equal(textures.length, 1);

    // Notify repaint triggers another GPU upload on next resolve.
    pool.notifyLiveRepaint("w-live");
    assert.equal(paintRequests, 2);
    assert.ok(pool.resolve(makeWidgetHtmlDesc("w-live"), false));
    assert.equal(drawCalls.length, 2);

    // Transient missing paint record preserves the last valid texture instead of flashing blank.
    failCapture = true;
    pool.notifyLiveRepaint("w-live");
    const preserved = pool.resolve(makeWidgetHtmlDesc("w-live"), false);
    assert.ok(preserved);
    assert.equal(preserved.state, IMAGE_STATE_TEXTURE);
    assert.equal(drawCalls.length, 2);

    // Paint event uploads synchronously when Blink has a fresh paint record.
    failCapture = false;
    canvasBase.dispatch("paint", { changedElements: [liveIframe] });
    assert.equal(drawCalls.length, 3);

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

      // Chrome 158+ mode: updateElementGeometry shifts box -> style.transform must stay empty, canvasTransform in CSS px.
      let last158: FakeMatrix | null = null;
      const canvas158 = {
        ownerDocument: makeDoc(true),
        updateElementGeometry: (_el: Element, opts: { canvasTransform: FakeMatrix }) => {
          last158 = opts.canvasTransform;
        },
      } as unknown as HTMLCanvasElement;
      const iframe158 = {
        style: { width: "", height: "", transform: "translate3d(1px, 2px, 0)", pointerEvents: "" },
      } as unknown as HTMLIFrameElement;
      syncLiveDrawableGeometry(canvas158, iframe158, widget, true);
      assert.equal(iframe158.style.width, "425px");
      assert.equal(iframe158.style.height, "240px");
      assert.equal(iframe158.style.transform, "");
      assert.equal(iframe158.style.pointerEvents, "auto");
      assert.equal(last158!.e, 35);
      assert.equal(last158!.f, 540);
      assert.equal(last158!.a, 1.8);

      // Chrome 156 / Electron 45 fallback mode: updateElementGeometry does not shift box -> CSS transform is applied.
      let last156: FakeMatrix | null = null;
      const canvas156 = {
        ownerDocument: makeDoc(false),
        updateElementGeometry: (_el: Element, opts: { canvasTransform: FakeMatrix }) => {
          last156 = opts.canvasTransform;
        },
      } as unknown as HTMLCanvasElement;
      const iframe156 = {
        style: { width: "", height: "", transform: "", pointerEvents: "" },
      } as unknown as HTMLIFrameElement;
      syncLiveDrawableGeometry(canvas156, iframe156, widget, false);
      assert.equal(iframe156.style.transform, "translate3d(35px, 540px, 0) scale(1.8)");
      assert.equal(iframe156.style.pointerEvents, "none");
      assert.equal(last156!.e, 35);
      assert.equal(last156!.a, 1.8);
    } finally {
      globalThis.DOMMatrix = origMatrix;
      Object.defineProperty(globalThis, "devicePixelRatio", { value: origDpr, configurable: true });
    }
  });
});
