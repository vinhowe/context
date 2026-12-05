import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CanvasBridge } from "../wasm/bridge.ts";
import { BlobCache, computeSha256Hex, MAX_BLOB_BYTES } from "./blob-cache.ts";
import { importMediaFiles, type MediaImportContext } from "./media-import.ts";
import {
  clampMediaWorldSize,
  clampPdfPageSize,
  type MediaCreateItem,
  parsePdfPageRange,
} from "./media-import-helpers.ts";
import {
  cancelPdfRange,
  confirmPdfRange,
  dismissMediaNotice,
  type MediaImportUiState,
  type MediaNoticeId,
  promptPdfRange,
  resetMediaImportUi,
  showMediaNotice,
  subscribeMediaImportUi,
} from "./media-import-ui.ts";
import type { PdfInspectionResult, PdfRasterizer } from "./pdf-rasterizer.ts";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);

interface RecordedMediaSpec {
  items: MediaCreateItem[];
  screen_x?: number;
  screen_y?: number;
  gap: number;
  select_created: boolean;
}

function makeFakeBridge() {
  const created: RecordedMediaSpec[] = [];
  let seq = 0;
  const bridge = {
    canvas: {
      callJson: (raw: string) => {
        const req = JSON.parse(raw) as { op: string; spec_json?: string };
        if (req.op === "create_media" && req.spec_json) {
          const spec = JSON.parse(req.spec_json) as RecordedMediaSpec;
          created.push(spec);
          return JSON.stringify(spec.items.map(() => `media-${++seq}`));
        }
        return "null";
      },
    },
  } as unknown as CanvasBridge;
  return { bridge, created };
}

function makeFakeFile(bytes: Uint8Array, name: string, type: string, overrideSize?: number): File {
  const f = new File([new Uint8Array(bytes)], name, { type });
  if (overrideSize !== undefined) {
    Object.defineProperty(f, "size", { value: overrideSize });
  }
  return f;
}

function makeTestCtx(
  bridge: CanvasBridge,
  cache: BlobCache,
  overrides: Partial<MediaImportContext> = {},
): MediaImportContext {
  return {
    getBridge: () => bridge,
    getViewportSize: () => ({ width: 800, height: 600 }),
    isReadOnly: () => false,
    isGuest: () => false,
    blobCache: cache,
    pdfRasterizer: { inspectPdf: () => Promise.reject(new Error("unused")) } as unknown as PdfRasterizer,
    createImageBitmapImpl: () => Promise.resolve({ width: 32, height: 32, close: () => undefined } as ImageBitmap),
    showNotice: () => undefined,
    onCommitted: () => undefined,
    ...overrides,
  };
}

void describe("parsePdfPageRange & geometry helpers", () => {
  void it("parses all, single pages, ranges, and comma lists deduplicated and sorted", () => {
    assert.deepEqual(parsePdfPageRange("all", 4), [0, 1, 2, 3]);
    assert.deepEqual(parsePdfPageRange(" ALL ", 2), [0, 1]);
    assert.deepEqual(parsePdfPageRange("3", 5), [2]);
    assert.deepEqual(parsePdfPageRange("1-3", 5), [0, 1, 2]);
    assert.deepEqual(parsePdfPageRange(" 1 - 3 , 5 ", 10), [0, 1, 2, 4]);
    assert.deepEqual(parsePdfPageRange("4-6, 2, 3-4", 8), [1, 2, 3, 4, 5]);
  });

  void it("rejects empty, non-numeric, inverted, zero, and out-of-bounds ranges", () => {
    for (const bad of ["", "   ", "0", "0-2", "-1", "3-1", "5-2", "1-6", "2, ", "1, ,3", "1, a", "1--3"]) {
      assert.equal(parsePdfPageRange(bad, 5), null, `expected null for ${JSON.stringify(bad)}`);
    }
    assert.equal(parsePdfPageRange("1", 0), null);
  });

  void it("clamps image world dimensions to [24..640] preserving aspect ratio", () => {
    assert.deepEqual(clampMediaWorldSize(32, 32), { width: 32, height: 32 });
    assert.deepEqual(clampMediaWorldSize(1280, 720), { width: 640, height: 360 });
    assert.deepEqual(clampMediaWorldSize(12, 8), { width: 36, height: 24 });
  });

  void it("clamps PDF page world dimensions with valid fallback on non-positive inputs", () => {
    assert.deepEqual(clampPdfPageSize({ widthPt: 612, heightPt: 792 }), { width: 459, height: 594 });
    assert.deepEqual(clampPdfPageSize({ widthPt: 100, heightPt: 100 }), { width: 160, height: 160 });
    assert.deepEqual(clampPdfPageSize({ widthPt: 1000, heightPt: -50 }), { width: 459, height: 594 });
    assert.deepEqual(clampPdfPageSize(undefined), { width: 459, height: 594 });
  });
});

void describe("media-import-ui store", () => {
  void it("resolves prior prompt with null on replacement and resets timers/prompts cleanly", async () => {
    resetMediaImportUi();
    const states: MediaImportUiState[] = [];
    const unsub = subscribeMediaImportUi((s) => states.push(s));

    showMediaNotice("media.import_unsupported", 0);
    assert.equal(states.at(-1)?.noticeCopyId, "media.import_unsupported");
    dismissMediaNotice();
    assert.equal(states.at(-1)?.noticeCopyId, null);

    const p1 = promptPdfRange({ fileName: "a.pdf", pageCount: 12 });
    const p2 = promptPdfRange({ fileName: "b.pdf", pageCount: 20 });
    assert.equal(await p1, null);
    assert.equal(states.at(-1)?.pdfPrompt?.fileName, "b.pdf");
    confirmPdfRange([0, 2]);
    assert.deepEqual(await p2, [0, 2]);

    const p3 = promptPdfRange({ fileName: "c.pdf", pageCount: 15 });
    cancelPdfRange();
    assert.equal(await p3, null);

    const p4 = promptPdfRange({ fileName: "d.pdf", pageCount: 11 });
    showMediaNotice("media.import_failed", 10_000);
    resetMediaImportUi();
    assert.equal(await p4, null);
    assert.equal(states.at(-1)?.noticeCopyId, null);
    assert.equal(states.at(-1)?.pdfPrompt, null);
    unsub();
  });
});

void describe("importMediaFiles pipeline", () => {
  void it("uploads PNG, verifies sha256, seeds BlobCache, and invokes create_media with screen anchor", async () => {
    const sha = await computeSha256Hex(PNG_BYTES);
    const { bridge, created } = makeFakeBridge();
    const cache = new BlobCache({ indexedDBImpl: null });
    const notices: MediaNoticeId[] = [];
    let committed = 0;

    const ctx = makeTestCtx(bridge, cache, {
      createImageBitmapImpl: () => Promise.resolve({ width: 100, height: 80, close: () => undefined } as ImageBitmap),
      fetchImpl: () =>
        Promise.resolve(new Response(JSON.stringify({ sha256: sha, mime: "image/png" }), { status: 200 })),
      showNotice: (id) => notices.push(id),
      onCommitted: () => committed++,
    });
    await importMediaFiles([makeFakeFile(PNG_BYTES, "pic.png", "image/png")], { x: 200, y: 100 }, ctx);
    await importMediaFiles([makeFakeFile(PNG_BYTES, "pic2.png", "image/png")], { x: 200, y: 100 }, ctx);

    assert.deepEqual(notices, []);
    assert.equal(committed, 2);
    assert.equal(created.length, 2);
    assert.deepEqual(created[0], {
      items: [{ source: { kind: "image", blob: sha, mime: "image/png" }, width: 100, height: 80, is_locked: false }],
      screen_x: 200,
      screen_y: 100,
      gap: 24,
      select_created: true,
    });
    assert.equal((await cache.getBlobBytes(sha)).status, "loaded");
    cache.dispose();
  });

  void it("auto-imports <=10-page PDF via create_media column batch", async () => {
    const sha = await computeSha256Hex(PDF_BYTES);
    const { bridge, created } = makeFakeBridge();
    const cache = new BlobCache({ indexedDBImpl: null });
    let prompted = false;

    await importMediaFiles(
      [makeFakeFile(PDF_BYTES, "slides.pdf", "application/pdf")],
      null,
      makeTestCtx(bridge, cache, {
        getViewportSize: () => ({ width: 1000, height: 800 }),
        pdfRasterizer: {
          inspectPdf: (): Promise<PdfInspectionResult> =>
            Promise.resolve({
              pageCount: 3,
              pages: Array.from({ length: 3 }, () => ({ widthPt: 612, heightPt: 792 })),
            }),
        } as unknown as PdfRasterizer,
        promptRange: () => {
          prompted = true;
          return Promise.resolve([0]);
        },
        fetchImpl: () =>
          Promise.resolve(new Response(JSON.stringify({ sha256: sha, mime: "application/pdf" }), { status: 200 })),
      }),
    );

    assert.equal(prompted, false);
    assert.equal(created.length, 1);
    assert.equal(created[0]!.gap, 24);
    assert.equal(created[0]!.select_created, true);
    assert.equal(created[0]!.screen_x, undefined);
    assert.deepEqual(
      created[0]!.items.map((item) => item.source),
      [0, 1, 2].map((page_index) => ({ kind: "pdf_page", blob: sha, page_index })),
    );
    assert.ok(created[0]!.items.every((item) => item.width === 459 && item.height === 594 && !item.is_locked));
    cache.dispose();
  });

  void it("prompts on >10-page PDF, creates zero server blobs on cancel, and imports selected range on confirm", async () => {
    const sha = await computeSha256Hex(PDF_BYTES);
    const { bridge, created } = makeFakeBridge();
    const cache = new BlobCache({ indexedDBImpl: null });
    let fetchCalls = 0;

    const makeCtx = (promptRes: number[] | null) =>
      makeTestCtx(bridge, cache, {
        getViewportSize: () => ({ width: 1000, height: 800 }),
        pdfRasterizer: {
          inspectPdf: (): Promise<PdfInspectionResult> =>
            Promise.resolve({
              pageCount: 12,
              pages: Array.from({ length: 12 }, () => ({ widthPt: 612, heightPt: 792 })),
            }),
        } as unknown as PdfRasterizer,
        promptRange: () => Promise.resolve(promptRes),
        fetchImpl: () => {
          fetchCalls++;
          return Promise.resolve(
            new Response(JSON.stringify({ sha256: sha, mime: "application/pdf" }), { status: 200 }),
          );
        },
      });

    await importMediaFiles([makeFakeFile(PDF_BYTES, "deck.pdf", "application/pdf")], null, makeCtx(null));
    assert.equal(fetchCalls, 0);
    assert.equal(created.length, 0);

    await importMediaFiles([makeFakeFile(PDF_BYTES, "deck.pdf", "application/pdf")], null, makeCtx([2]));
    assert.equal(fetchCalls, 1);
    assert.equal(created.length, 1);
    assert.deepEqual(created[0]!.items[0]?.source, { kind: "pdf_page", blob: sha, page_index: 2 });
    cache.dispose();
  });

  void it("rejects 0B, >25 MiB, bad magic, guest, readOnly, and server 413/400/sha-mismatch without dispatching", async () => {
    const { bridge, created } = makeFakeBridge();
    const cache = new BlobCache({ indexedDBImpl: null });
    const notices: MediaNoticeId[] = [];
    let fetchCalls = 0;

    const baseCtx = makeTestCtx(bridge, cache, {
      fetchImpl: () => {
        fetchCalls++;
        return Promise.resolve(new Response("", { status: 413 }));
      },
      showNotice: (id: MediaNoticeId) => notices.push(id),
    });

    await importMediaFiles(
      [
        makeFakeFile(new Uint8Array(0), "empty.png", "image/png"),
        makeFakeFile(PNG_BYTES, "huge.png", "image/png", MAX_BLOB_BYTES + 1),
        makeFakeFile(new TextEncoder().encode("hello"), "bad.txt", "text/plain"),
      ],
      null,
      baseCtx,
    );
    assert.deepEqual(notices, ["media.import_unsupported", "media.import_too_large", "media.import_unsupported"]);
    assert.equal(fetchCalls, 0);

    notices.length = 0;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "a.png", "image/png")], null, { ...baseCtx, isGuest: () => true });
    assert.deepEqual(notices, ["media.import_failed"]);
    assert.equal(fetchCalls, 0);

    notices.length = 0;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "a.png", "image/png")], null, {
      ...baseCtx,
      isReadOnly: () => true,
    });
    assert.deepEqual(notices, []);

    notices.length = 0;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "a.png", "image/png")], null, baseCtx);
    assert.deepEqual(notices, ["media.import_too_large"]);

    notices.length = 0;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "a.png", "image/png")], null, {
      ...baseCtx,
      fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ sha256: "0".repeat(64) }), { status: 200 })),
    });
    assert.deepEqual(notices, ["media.import_failed"]);
    assert.equal(created.length, 0);
    cache.dispose();
  });

  void it("aborts dispatch and suppresses stale notices/cache writes on bridge swap or readOnly flip mid-upload", async () => {
    const sha = await computeSha256Hex(PNG_BYTES);
    const { bridge: bridgeA, created: createdA } = makeFakeBridge();
    const { bridge: bridgeB } = makeFakeBridge();
    const cache = new BlobCache({ indexedDBImpl: null });
    const notices: MediaNoticeId[] = [];
    let activeBridge = bridgeA;
    let readOnly = false;
    const ctxBase = makeTestCtx(bridgeA, cache, {
      getBridge: () => activeBridge,
      isReadOnly: () => readOnly,
      showNotice: (id: MediaNoticeId) => notices.push(id),
    });

    await importMediaFiles([makeFakeFile(PNG_BYTES, "swap.png", "image/png")], null, {
      ...ctxBase,
      fetchImpl: () => {
        activeBridge = bridgeB;
        return Promise.reject(new Error("aborted on board switch"));
      },
    });
    activeBridge = bridgeA;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "ro500.png", "image/png")], null, {
      ...ctxBase,
      fetchImpl: () => {
        readOnly = true;
        return Promise.resolve(new Response("", { status: 500 }));
      },
    });
    readOnly = false;
    await importMediaFiles([makeFakeFile(PNG_BYTES, "ro200.png", "image/png")], null, {
      ...ctxBase,
      fetchImpl: () => {
        readOnly = true;
        return Promise.resolve(new Response(JSON.stringify({ sha256: sha, mime: "image/png" }), { status: 200 }));
      },
    });
    assert.deepEqual(notices, []);
    assert.equal(createdA.length, 0);
    assert.equal((await cache.getBlobBytes(sha)).status, "missing");
    cache.dispose();
  });
});
