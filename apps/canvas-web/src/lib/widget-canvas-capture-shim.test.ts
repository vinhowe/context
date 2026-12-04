import assert from "node:assert/strict";
import { describe, it } from "node:test";
import vm from "node:vm";
import { type DrawableCanvasLike, needsCaptureElementCanvasScaleShim } from "./gpu/html-in-canvas.ts";
import { buildCanvasCaptureScaleShimSnippet } from "./widget-canvas-capture-shim.ts";
import { buildWidgetSrcdoc } from "./widget-srcdoc.ts";

interface FakeStyle {
  [key: string]: string;
}

interface FakeCanvas {
  tagName: string;
  isConnected: boolean;
  style: FakeStyle;
  _w: number;
  _h: number;
  _natW: number;
  _natH: number;
  _pos: string;
  _customTransform: string;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  offsetWidth: number;
  offsetHeight: number;
  getBoundingClientRect(): { width: number; height: number };
}

function makeShimHarness(initialDpr: number) {
  const canvases: FakeCanvas[] = [];
  const listeners = new Map<string, Array<{ fn: () => void; capture: boolean }>>();
  const dprListeners: Array<() => void> = [];

  class FakeElement {
    get clientWidth(): number {
      const self = this as unknown as FakeCanvas;
      return self.style.width ? Number.parseFloat(self.style.width) : self._natW;
    }
    get clientHeight(): number {
      const self = this as unknown as FakeCanvas;
      return self.style.height ? Number.parseFloat(self.style.height) : self._natH;
    }
  }
  class FakeHTMLElement extends FakeElement {
    get offsetWidth(): number {
      return this.clientWidth;
    }
    get offsetHeight(): number {
      return this.clientHeight;
    }
  }
  class FakeHTMLCanvasElement extends FakeHTMLElement {
    tagName = "CANVAS";
    isConnected = true;
    style: FakeStyle = {
      width: "",
      height: "",
      minWidth: "",
      minHeight: "",
      maxWidth: "",
      maxHeight: "",
      transform: "",
      transformOrigin: "",
      marginRight: "",
      marginBottom: "",
      flexGrow: "",
      flexShrink: "",
    };
    _w = 300;
    _h = 150;
    _natW = 640;
    _natH = 480;
    _pos = "absolute";
    _customTransform = "none";

    get width(): number {
      return this._w;
    }
    set width(v: number) {
      this._w = v;
    }
    get height(): number {
      return this._h;
    }
    set height(v: number) {
      this._h = v;
    }
    getBoundingClientRect(): { width: number; height: number } {
      const w = this.style.width ? Number.parseFloat(this.style.width) : this._natW;
      const h = this.style.height ? Number.parseFloat(this.style.height) : this._natH;
      const m = /^scale\(([^,]+),\s*([^)]+)\)$/.exec(this.style.transform ?? "");
      const sx = m ? Number.parseFloat(m[1] ?? "1") : 1;
      const sy = m ? Number.parseFloat(m[2] ?? "1") : 1;
      return { width: w * sx, height: h * sy };
    }
  }

  const win: Record<string, unknown> = {
    devicePixelRatio: initialDpr,
    addEventListener(type: string, fn: () => void, capture = false) {
      const list = listeners.get(type) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      listeners.set(type, list);
    },
  };
  const doc = {
    readyState: "complete",
    documentElement: {},
    querySelectorAll(sel: string) {
      return sel === "canvas" ? canvases : [];
    },
  };
  const sandbox = {
    window: win,
    document: doc,
    Element: FakeElement,
    HTMLElement: FakeHTMLElement,
    HTMLCanvasElement: FakeHTMLCanvasElement,
    WeakMap,
    Set,
    Promise,
    Math,
    Object,
    parseFloat,
    getComputedStyle(c: FakeCanvas) {
      const mr = c.style.marginRight ?? "";
      const mb = c.style.marginBottom ?? "";
      const tf = c.style.transform ?? "";
      return {
        display: "block",
        visibility: "visible",
        position: c._pos,
        marginRight: mr.length > 0 ? mr : "0px",
        marginBottom: mb.length > 0 ? mb : "0px",
        transform: tf.length > 0 ? tf : c._customTransform,
      };
    },
    matchMedia() {
      return {
        addEventListener(_type: string, fn: () => void) {
          dprListeners.push(fn);
        },
      };
    },
  };

  vm.runInNewContext(buildCanvasCaptureScaleShimSnippet(), sandbox);

  return {
    addCanvas(opts: { w: number; h: number; natW: number; natH: number; pos?: string; customTransform?: string }) {
      const c = new FakeHTMLCanvasElement() as unknown as FakeCanvas;
      c._natW = opts.natW;
      c._natH = opts.natH;
      c._pos = opts.pos ?? "absolute";
      c._customTransform = opts.customTransform ?? "none";
      canvases.push(c);
      c.width = opts.w;
      c.height = opts.h;
      return c;
    },
    addWindowListener(type: string, fn: () => void) {
      (win.addEventListener as (t: string, f: () => void, cap?: boolean) => void)(type, fn, false);
    },
    dispatchResize() {
      const list = listeners.get("resize") ?? [];
      for (const entry of list.filter((e) => e.capture)) entry.fn();
      for (const entry of list.filter((e) => !e.capture)) entry.fn();
    },
    setDpr(dpr: number) {
      win.devicePixelRatio = dpr;
      const fn = dprListeners.shift();
      fn?.();
    },
    async flushMicrotasks() {
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

void describe("needsCaptureElementCanvasScaleShim", () => {
  void it("enables shim only on Chromium 156 captureElementImage without getElementImageDefaultSize", () => {
    const legacy = { captureElementImage: () => ({ width: 1, height: 1 }) } as unknown as DrawableCanvasLike;
    const modern = {
      captureElementImage: () => ({ width: 1, height: 1 }),
      getElementImageDefaultSize: () => ({ width: 1, height: 1 }),
    } as unknown as DrawableCanvasLike;
    const modernOnly = {
      getElementImageDefaultSize: () => ({ width: 1, height: 1 }),
    } as unknown as DrawableCanvasLike;
    const plain = {} as HTMLCanvasElement;

    assert.equal(needsCaptureElementCanvasScaleShim(legacy), true);
    assert.equal(needsCaptureElementCanvasScaleShim(modern), false);
    assert.equal(needsCaptureElementCanvasScaleShim(modernOnly), false);
    assert.equal(needsCaptureElementCanvasScaleShim(plain), false);
    assert.equal(needsCaptureElementCanvasScaleShim(null), false);
  });
});

void describe("buildWidgetSrcdoc canvas capture shim wiring", () => {
  void it("injects the shim only when shimCanvasCaptureScale is true", () => {
    const plain = buildWidgetSrcdoc({ html: "<canvas></canvas>", stateJson: "{}", widgetId: "w1" });
    const shimmed = buildWidgetSrcdoc({
      html: "<canvas></canvas>",
      stateJson: "{}",
      widgetId: "w1",
      shimCanvasCaptureScale: true,
    });
    assert.equal(plain.includes("transformOrigin='0px 0px'"), false);
    assert.equal(shimmed.includes("transformOrigin='0px 0px'"), true);
  });
});

void describe("buildCanvasCaptureScaleShimSnippet runtime behavior", () => {
  void it("scales sub-DPR canvases to exact 1:1 device pixels and preserves client/offset dimensions", async () => {
    const h = makeShimHarness(2);
    const c = h.addCanvas({ w: 640, h: 480, natW: 640, natH: 480 });
    await h.flushMicrotasks();

    assert.equal(c.style.width, "320px");
    assert.equal(c.style.height, "240px");
    assert.equal(c.style.transform, "scale(2, 2)");
    assert.equal(c.style.transformOrigin, "0px 0px");
    assert.equal(c.clientWidth, 640);
    assert.equal(c.clientHeight, 480);
    assert.equal(c.offsetWidth, 640);
    assert.equal(c.offsetHeight, 480);
    assert.deepEqual(c.getBoundingClientRect(), { width: 640, height: 480 });
  });

  void it("downscales super-sampled canvases when zoomed out (dpr=1) and leaves 1:1 canvases untouched", async () => {
    const h = makeShimHarness(2);
    const c = h.addCanvas({ w: 1280, h: 960, natW: 640, natH: 480 });
    await h.flushMicrotasks();
    assert.equal(c.style.transform, "");

    h.setDpr(1);
    await h.flushMicrotasks();
    assert.equal(c.style.width, "1280px");
    assert.equal(c.style.height, "960px");
    assert.equal(c.style.transform, "scale(0.5, 0.5)");
    assert.deepEqual(c.getBoundingClientRect(), { width: 640, height: 480 });
  });

  void it("restores natural layout before widget resize listeners run and preserves in-flow margins", async () => {
    const h = makeShimHarness(2);
    const c = h.addCanvas({ w: 640, h: 480, natW: 640, natH: 480, pos: "static" });
    await h.flushMicrotasks();
    assert.equal(c.style.marginRight, "320px");
    assert.equal(c.style.marginBottom, "240px");
    assert.equal(c.style.flexGrow, "0");

    let seenWidthInWidgetResize = 0;
    h.addWindowListener("resize", () => {
      seenWidthInWidgetResize = c.getBoundingClientRect().width;
      c.width = Math.round(seenWidthInWidgetResize);
      c.height = Math.round(c.getBoundingClientRect().height);
    });
    c._natW = 800;
    c._natH = 600;
    h.dispatchResize();
    assert.equal(seenWidthInWidgetResize, 800);

    await h.flushMicrotasks();
    assert.equal(c.style.width, "400px");
    assert.equal(c.style.height, "300px");
    assert.equal(c.style.transform, "scale(2, 2)");
  });

  void it("skips canvases that already have a custom CSS transform", async () => {
    const h = makeShimHarness(2);
    const c = h.addCanvas({ w: 640, h: 480, natW: 640, natH: 480, customTransform: "matrix(-1, 0, 0, 1, 0, 0)" });
    await h.flushMicrotasks();
    assert.equal(c.style.transform, "");
    assert.equal(c.style.width, "");
  });
});
