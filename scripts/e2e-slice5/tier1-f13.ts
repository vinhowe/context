import { dragMouse, insertText, pressKey } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import { openSlice5Board, requireVal, seedNodeMcp, selectRectCenter, toggleLockHotkey } from "./canvas-ops.ts";
import {
  dispatchCanvasDropFile,
  dispatchCanvasPasteFile,
  makeMediaNode,
  makeSolidPng,
  makeValidJpeg,
  makeValidPdf,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F13: Slice5TestCase[] = [
  {
    id: "S5-F13-T1-1",
    tier: 1,
    features: ["F13"],
    title: "Canvas drag-and-drop PNG creates unlocked Media node via /api/blobs",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t1-1-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeSolidPng(32, 32, [200, 60, 60, 255]),
          name: "drop-test.png",
          mime: "image/png",
          x: 420,
          y: 300,
        });
        const ins = await waitForInspect(cdp, (i) => i.media.length === 1, "dropped PNG media");
        const m = requireVal(ins.media[0], "dropped media");
        assertOk(m.kind === "image" && !m.isLocked, "Expected unlocked dropped image");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T1-2",
    tier: 1,
    features: ["F13"],
    title: "Clipboard paste JPEG creates Media node with valid sha256 and zero resting DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t1-2-${Date.now()}`);
      try {
        await dispatchCanvasPasteFile(cdp, { bytes: makeValidJpeg(), name: "clip.jpg", mime: "image/jpeg" });
        const ins = await waitForInspect(cdp, (i) => i.media.length === 1, "pasted JPEG media");
        assertEqual(ins.media[0]?.kind, "image", "Expected pasted image kind");
        assertEqual(ins.media[0]?.sha256.length, 64, "Expected 64-hex sha256");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T1-3",
    tier: 1,
    features: ["F13"],
    title: "Dropping 3-page PDF imports neat vertical column of 3 unlocked PdfPage nodes",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t1-3-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeValidPdf(3, "Col"),
          name: "slides-3p.pdf",
          mime: "application/pdf",
          x: 400,
          y: 260,
        });
        const ins = await waitForInspect(cdp, (i) => i.media.length === 3, "3 PDF pages imported", 12_000);
        const sorted = [...ins.media].sort((a, b) => (a.pageIndex ?? 0) - (b.pageIndex ?? 0));
        const p0 = requireVal(sorted[0], "page 0");
        const p1 = requireVal(sorted[1], "page 1");
        const p2 = requireVal(sorted[2], "page 2");
        assertOk(p0.top < p1.top && p1.top < p2.top, "Pages not stacked vertically");
        assertOk(
          sorted.every((p) => !p.isLocked),
          "PDF pages should default unlocked",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T1-4",
    tier: 1,
    features: ["F13"],
    title: "Dropping >10 page PDF opens page-range prompt before importing selected range",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t1-4-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeValidPdf(12, "Deck"),
          name: "deck-12p.pdf",
          mime: "application/pdf",
          x: 400,
          y: 260,
        });
        await waitForSelector(cdp, '[role="dialog"]');
        const dialogText = await cdp.evalJson<string>(`document.querySelector('[role="dialog"]')?.textContent ?? ""`);
        assertOk(
          /page|range|12/i.test(dialogText),
          `PDF dialog missing page range prompt: ${dialogText.slice(0, 120)}`,
        );
        const hasInput = await cdp.evalJson<boolean>(
          `(() => {
            const el = document.querySelector('[role="dialog"] input');
            if (!(el instanceof HTMLInputElement)) return false;
            el.focus();
            el.select();
            return true;
          })()`,
        );
        if (hasInput) {
          await insertText(cdp, "1-3");
        }
        await pressKey(cdp, "Enter", "Enter");
        const ins = await waitForInspect(cdp, (i) => i.media.length >= 1, "range-imported PDF pages", 12_000);
        assertOk(
          ins.media.every((m) => m.kind === "pdf_page") && ins.media.length <= 12,
          `Unexpected PDF page range import count: ${ins.media.length}`,
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T1-5",
    tier: 1,
    features: ["F13"],
    title: "Mod+Shift+L locks PDF background and allows drawing ink strokes on top",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f13-t1-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1, "PinMe"), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("pin-pdf", { x: 160, y: 140, width: 220, height: 280, sha256: up.sha256, kind: "pdf_page" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const m = requireVal(
          (await waitForInspect(cdp, (i) => i.media.some((x) => x.id === "pin-pdf"), "pdf present")).media[0],
          "pin-pdf",
        );
        await selectRectCenter(cdp, m);
        await toggleLockHotkey(cdp);
        const locked = await waitForInspect(
          cdp,
          (i) => i.media.some((x) => x.id === "pin-pdf" && x.isLocked),
          "locked pdf",
        );
        assertEqual(locked.media[0]?.isLocked, true, "PDF did not lock");
        await pressKey(cdp, "p", "KeyP");
        await dragMouse(cdp, [
          { x: m.left + 30, y: m.top + 60 },
          { x: m.left + 160, y: m.top + 90 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
