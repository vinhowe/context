import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { PdfDocumentLike, PdfJsModuleLike, PdfRenderTaskLike } from "./pdf-helpers.ts";
import { computeBucketTargetSize, PdfRasterizer } from "./pdf-rasterizer.ts";

interface MockPdfHarness {
  loadPdfJs: () => Promise<PdfJsModuleLike>;
  requestedPages: number[];
  renderedScales: number[];
  cancelCalls: number;
  destroyCalls: number;
  canvasSizes: { w: number; h: number }[];
  createCanvas: (
    w: number,
    h: number,
  ) => {
    canvas: null;
    toImageBitmap: () => Promise<ImageBitmap>;
  };
  closedBitmaps: number;
}

function makeDeferred<T>() {
  let resolve!: (val: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeMockPdfHarness(opts?: {
  pageSizes?: { w: number; h: number }[];
  detachPassedBuffer?: boolean;
  onRenderStart?: (taskIndex: number, controls: { resolve: () => void; reject: (e: unknown) => void }) => void;
  onDestroy?: () => void;
}): MockPdfHarness {
  const pageSizes = opts?.pageSizes ?? [
    { w: 612, h: 792 },
    { w: 800, h: 600 },
  ];
  const requestedPages: number[] = [];
  const renderedScales: number[] = [];
  const canvasSizes: { w: number; h: number }[] = [];
  let cancelCalls = 0;
  let destroyCalls = 0;
  let renderCount = 0;
  let closedBitmaps = 0;

  const doc: PdfDocumentLike = {
    numPages: pageSizes.length,
    getPage: (pageNumber) => {
      requestedPages.push(pageNumber);
      const sz = pageSizes[pageNumber - 1] ?? { w: 100, h: 100 };
      return Promise.resolve({
        getViewport: ({ scale }) => ({ width: sz.w * scale, height: sz.h * scale }),
        renderAtScale: ({ scale }) => {
          renderedScales.push(scale);
          const idx = renderCount++;
          const d = makeDeferred<undefined>();
          if (opts?.onRenderStart) {
            opts.onRenderStart(idx, { resolve: () => d.resolve(undefined), reject: (e) => d.reject(e) });
          } else {
            d.resolve(undefined);
          }
          const task: PdfRenderTaskLike = {
            promise: d.promise,
            cancel: () => {
              cancelCalls++;
              const err = new Error("Cancelled");
              err.name = "RenderingCancelledException";
              d.reject(err);
            },
          };
          return task;
        },
        cleanup: () => undefined,
      });
    },
    destroy: () => {
      destroyCalls++;
      opts?.onDestroy?.();
    },
  };

  const harness: MockPdfHarness = {
    loadPdfJs: () =>
      Promise.resolve({
        getDocument: ({ data }) => {
          if (opts?.detachPassedBuffer) structuredClone(data, { transfer: [data.buffer] });
          return { promise: Promise.resolve(doc) };
        },
      }),
    createCanvas: (w, h) => {
      canvasSizes.push({ w, h });
      return {
        canvas: null,
        toImageBitmap: () =>
          Promise.resolve({
            width: w,
            height: h,
            close: () => {
              closedBitmaps++;
            },
          } as unknown as ImageBitmap),
      };
    },
    requestedPages,
    renderedScales,
    canvasSizes,
    get cancelCalls() {
      return cancelCalls;
    },
    get destroyCalls() {
      return destroyCalls;
    },
    get closedBitmaps() {
      return closedBitmaps;
    },
  };
  return harness;
}

void describe("computeBucketTargetSize", () => {
  void it("buckets dimensions cleanly while preserving aspect ratio and clamping to maxDim", () => {
    assert.deepEqual(computeBucketTargetSize(300, 400, 4096), { width: 384, height: 512 });
    assert.deepEqual(computeBucketTargetSize(5000, 2500, 4096), { width: 4096, height: 2048 });
    assert.deepEqual(computeBucketTargetSize(3000, 2000, 2048), { width: 2048, height: 1365 });
  });
});

void describe("PdfRasterizer", () => {
  void it("inspects page dimensions without detaching the caller buffer", async () => {
    const harness = makeMockPdfHarness({ detachPassedBuffer: true });
    const rasterizer = new PdfRasterizer({
      loadPdfJs: harness.loadPdfJs,
      createCanvas: harness.createCanvas,
    });
    const callerBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);
    const info = await rasterizer.inspectPdf(callerBytes);

    assert.equal(info.pageCount, 2);
    assert.deepEqual(info.pages, [
      { widthPt: 612, heightPt: 792 },
      { widthPt: 800, heightPt: 600 },
    ]);
    assert.equal(callerBytes.byteLength, 8);
    assert.equal(callerBytes.buffer.byteLength, 8);
    assert.deepEqual(Array.from(callerBytes), [0x25, 0x50, 0x44, 0x46, 0x2d, 1, 2, 3]);
    rasterizer.dispose();
  });

  void it("debounces burst requests, converts 0-based pageIndex to 1-based, and clamps to maxTextureDimension2D", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const harness = makeMockPdfHarness();
    const rasterizer = new PdfRasterizer({
      debounceMs: 25,
      maxTextureDimension2D: 1024,
      loadPdfJs: harness.loadPdfJs,
      createCanvas: harness.createCanvas,
    });
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 9]);
    const ready: ImageBitmap[] = [];
    const done = makeDeferred<undefined>();
    let errors = 0;

    rasterizer.requestPageBitmap({
      key: "doc:1",
      bytes,
      pageIndex: 1,
      targetPxW: 300,
      targetPxH: 225,
      onReady: (b) => {
        ready.push(b);
        done.resolve(undefined);
      },
      onError: () => errors++,
    });
    rasterizer.requestPageBitmap({
      key: "doc:1",
      bytes,
      pageIndex: 1,
      targetPxW: 2400,
      targetPxH: 1800,
      onReady: (b) => {
        ready.push(b);
        done.resolve(undefined);
      },
      onError: () => errors++,
    });

    t.mock.timers.tick(25);
    await done.promise;
    assert.equal(errors, 0);
    assert.equal(ready.length, 1);
    assert.deepEqual(harness.requestedPages, [2]);
    assert.deepEqual(harness.canvasSizes, [{ w: 1024, h: 768 }]);
    rasterizer.dispose();
  });

  void it("cancels superseded in-flight renders without firing onError and reports out-of-range errors", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const controlsList: { resolve: () => void; reject: (e: unknown) => void }[] = [];
    const firstStarted = makeDeferred<undefined>();
    const secondStarted = makeDeferred<undefined>();
    const secondReady = makeDeferred<undefined>();
    const oobErrored = makeDeferred<undefined>();
    const harness = makeMockPdfHarness({
      onRenderStart: (idx, controls) => {
        controlsList.push(controls);
        if (idx === 0) firstStarted.resolve(undefined);
        if (idx === 1) secondStarted.resolve(undefined);
      },
    });
    const rasterizer = new PdfRasterizer({
      debounceMs: 5,
      loadPdfJs: harness.loadPdfJs,
      createCanvas: harness.createCanvas,
    });
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 4]);
    const readyWidths: number[] = [];
    let errors = 0;

    rasterizer.requestPageBitmap({
      key: "doc:0",
      bytes,
      pageIndex: 0,
      targetPxW: 200,
      targetPxH: 260,
      onReady: (b) => readyWidths.push(b.width),
      onError: () => errors++,
    });
    t.mock.timers.tick(5);
    await firstStarted.promise;
    assert.equal(controlsList.length, 1);

    rasterizer.requestPageBitmap({
      key: "doc:0",
      bytes,
      pageIndex: 0,
      targetPxW: 800,
      targetPxH: 1035,
      onReady: (b) => {
        readyWidths.push(b.width);
        secondReady.resolve(undefined);
      },
      onError: () => errors++,
    });
    t.mock.timers.tick(5);
    await secondStarted.promise;
    controlsList[1]!.resolve();
    await secondReady.promise;

    assert.equal(harness.cancelCalls, 1);
    assert.equal(errors, 0);
    assert.equal(readyWidths.length, 1);

    rasterizer.requestPageBitmap({
      key: "doc:oob",
      bytes,
      pageIndex: 99,
      targetPxW: 200,
      targetPxH: 200,
      onReady: () => readyWidths.push(-1),
      onError: () => {
        errors++;
        oobErrored.resolve(undefined);
      },
    });
    t.mock.timers.tick(5);
    await oobErrored.promise;
    assert.equal(errors, 1);
    rasterizer.dispose();
  });

  void it("cancels timers/tasks and destroys cached documents on dispose()", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = makeDeferred<undefined>();
    const destroyed = makeDeferred<undefined>();
    const harness = makeMockPdfHarness({
      onRenderStart: () => started.resolve(undefined),
      onDestroy: () => destroyed.resolve(undefined),
    });
    const rasterizer = new PdfRasterizer({
      debounceMs: 5,
      loadPdfJs: harness.loadPdfJs,
      createCanvas: harness.createCanvas,
    });
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 7]);
    await rasterizer.inspectPdf(bytes);
    rasterizer.requestPageBitmap({
      key: "doc:active",
      bytes,
      pageIndex: 0,
      targetPxW: 200,
      targetPxH: 260,
      onReady: () => undefined,
      onError: () => undefined,
    });
    t.mock.timers.tick(5);
    await started.promise;
    rasterizer.dispose();
    await destroyed.promise;
    assert.equal(harness.cancelCalls, 1);
    assert.equal(harness.destroyCalls, 1);
  });

  void it("bounds concurrent page rasterizations to maxConcurrentRenders", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    interface RenderControl {
      resolve: () => void;
      reject: (e: unknown) => void;
    }
    const controlsList: RenderControl[] = [];
    const controlWaiters: ((ctrl: RenderControl) => void)[] = [];
    const readyWaiters: (() => void)[] = [];
    const twoStarted = makeDeferred<undefined>();
    let inFlight = 0;
    let maxInFlight = 0;
    const harness = makeMockPdfHarness({
      pageSizes: Array.from({ length: 6 }, () => ({ w: 612, h: 792 })),
      onRenderStart: (_idx, controls) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const wrapped: RenderControl = {
          resolve: () => {
            inFlight -= 1;
            controls.resolve();
          },
          reject: (e) => {
            inFlight -= 1;
            controls.reject(e);
          },
        };
        const waiter = controlWaiters.shift();
        if (waiter) waiter(wrapped);
        else controlsList.push(wrapped);
        if (controlsList.length === 2) twoStarted.resolve(undefined);
      },
    });
    const nextControl = (): Promise<RenderControl> => {
      const existing = controlsList.shift();
      return existing ? Promise.resolve(existing) : new Promise((r) => controlWaiters.push(r));
    };
    const rasterizer = new PdfRasterizer({
      debounceMs: 5,
      maxConcurrentRenders: 2,
      loadPdfJs: harness.loadPdfJs,
      createCanvas: harness.createCanvas,
    });
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 11]);
    let readyCount = 0;

    for (let p = 0; p < 6; p++) {
      rasterizer.requestPageBitmap({
        key: `doc:${p}`,
        bytes,
        pageIndex: p,
        targetPxW: 800,
        targetPxH: 1035,
        onReady: () => {
          readyCount++;
          readyWaiters.shift()?.();
        },
        onError: () => assert.fail("unexpected error"),
      });
    }

    t.mock.timers.tick(5);
    await twoStarted.promise;
    assert.equal(controlsList.length, 2);
    assert.equal(maxInFlight, 2);

    for (let completed = 0; completed < 6; completed++) {
      const next = await nextControl();
      const settled = new Promise<void>((r) => readyWaiters.push(r));
      next.resolve();
      await settled;
    }

    assert.equal(readyCount, 6);
    assert.equal(maxInFlight, 2);
    rasterizer.dispose();
  });
});
