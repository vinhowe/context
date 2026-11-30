import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BlobCache } from "./blob-cache.ts";
import { attachMediaDropPaste } from "./media-import.ts";
import type { PdfRasterizer } from "./pdf-rasterizer.ts";

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

class FakeEl extends EventTarget {
  tagName = "DIV";
  isContentEditable = false;
  closest(_sel: string): FakeEl | null {
    return null;
  }
}

function makeFakeFile(bytes: Uint8Array, name: string, type: string): File {
  return new File([new Uint8Array(bytes)], name, { type });
}

function makePasteEv(files: File[]) {
  let prevented = false;
  return {
    ev: Object.assign(new Event("paste"), {
      clipboardData: { files, items: [] },
      preventDefault: () => {
        prevented = true;
      },
    }),
    wasPrevented: () => prevented,
  };
}

function setupFakeDom() {
  const winTarget = new EventTarget();
  const canvasTarget = new EventTarget();
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevHtmlEl = globalThis.HTMLElement;
  let activeEl: FakeEl | null = null;
  Object.assign(globalThis, {
    window: winTarget,
    document: {
      get activeElement() {
        return activeEl;
      },
    },
    HTMLElement: FakeEl,
  });
  return {
    winTarget,
    canvasTarget,
    setActiveEl: (el: FakeEl | null) => {
      activeEl = el;
    },
    restore: () => {
      Object.assign(globalThis, { window: prevWin, document: prevDoc, HTMLElement: prevHtmlEl });
    },
  };
}

void describe("attachMediaDropPaste DOM guards", () => {
  void it("respects readOnly, editable paste targets, and text-only paste without calling preventDefault", () => {
    const dom = setupFakeDom();
    const inputEl = new FakeEl();
    inputEl.tagName = "INPUT";
    const editorEl = new FakeEl();
    editorEl.closest = () => editorEl;

    try {
      let readOnly = false;
      const cache = new BlobCache({ indexedDBImpl: null });
      const canvas = Object.assign(dom.canvasTarget, {
        clientWidth: 800,
        clientHeight: 600,
        getBoundingClientRect: () => ({ left: 10, top: 20 }),
      }) as unknown as HTMLCanvasElement;

      const detach = attachMediaDropPaste(canvas, {
        getBridge: () => null,
        isReadOnly: () => readOnly,
        isGuest: () => false,
        blobCache: cache,
        pdfRasterizer: { inspectPdf: () => Promise.reject(new Error("unused")) } as unknown as PdfRasterizer,
        onCommitted: () => undefined,
      });

      const textOnly = makePasteEv([]);
      dom.winTarget.dispatchEvent(textOnly.ev);
      assert.equal(textOnly.wasPrevented(), false);

      const file = makeFakeFile(PNG_BYTES, "clip.png", "image/png");
      dom.setActiveEl(inputEl);
      const inInput = makePasteEv([file]);
      dom.winTarget.dispatchEvent(inInput.ev);
      assert.equal(inInput.wasPrevented(), false);

      dom.setActiveEl(editorEl);
      const inEditor = makePasteEv([file]);
      dom.winTarget.dispatchEvent(inEditor.ev);
      assert.equal(inEditor.wasPrevented(), false);

      dom.setActiveEl(null);
      readOnly = true;
      const roFilePaste = makePasteEv([file]);
      dom.winTarget.dispatchEvent(roFilePaste.ev);
      assert.equal(roFilePaste.wasPrevented(), false);

      readOnly = false;
      const okFilePaste = makePasteEv([file]);
      dom.winTarget.dispatchEvent(okFilePaste.ev);
      assert.equal(okFilePaste.wasPrevented(), true);

      let dragPrevented = false;
      dom.canvasTarget.dispatchEvent(
        Object.assign(new Event("dragover"), {
          dataTransfer: { types: ["Files"], files: [], dropEffect: "none" },
          preventDefault: () => {
            dragPrevented = true;
          },
        }),
      );
      assert.equal(dragPrevented, true);

      detach();
      cache.dispose();
    } finally {
      dom.restore();
    }
  });
});
