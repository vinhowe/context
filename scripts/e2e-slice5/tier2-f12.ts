import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pressKey } from "../e2e/cdp-input.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  captureAndDecode,
  createCardOnCanvas,
  openSlice5Board,
  reloadOfflineBlobCheck,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
  zoomByKey,
} from "./canvas-ops.ts";
import {
  makeCorruptPayload,
  makeMediaNode,
  makeSolidPng,
  makeValidJpeg,
  makeValidPdf,
  makeValidWebp,
  sha256Hex,
  uploadBlobApi,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { assertRegionHasInk, assertZOrderColorDominant } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F12: Slice5TestCase[] = [
  {
    id: "S5-F12-T2-1",
    tier: 2,
    features: ["F12"],
    title: "Corrupt PDF blob shows isolated fallback card without affecting valid PNG sibling",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t2-1-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const badPdf = makeCorruptPayload("pdf");
      const upBad = await uploadBlobApi(ctx.ownerUrl, badPdf, "application/pdf");
      const upGood = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [30, 180, 70, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("bad-pdf", { x: 100, y: 140, sha256: upBad.sha256 ?? sha256Hex(badPdf), kind: "pdf_page" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("good-img", { x: 400, y: 140, sha256: upGood.sha256, kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) =>
            i.media.some((m) => m.id === "good-img" && m.status === "loaded") &&
            i.media.some((m) => m.id === "bad-pdf" && m.status !== "loading"),
          "good sibling loaded and bad pdf settled",
        );
        const badM = requireVal(
          ins.media.find((m) => m.id === "bad-pdf"),
          "bad-pdf",
        );
        const goodM = requireVal(
          ins.media.find((m) => m.id === "good-img"),
          "good-img",
        );
        assertOk(badM.status !== "loaded", `Corrupt PDF unexpectedly loaded: ${badM.status}`);
        const shot = join(ctx.screenshotsDir, "f12-t2-corrupt-pdf.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, badM, "Corrupt PDF fallback card pixels");
        assertZOrderColorDominant({
          png,
          rect: goodM,
          targetRgb: [30, 180, 70],
          tolerance: 55,
          label: "Good PNG sibling",
        });
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T2-2",
    tier: 2,
    features: ["F12"],
    title: "Rapid zoom oscillation on PdfPage settles debounced rasterizer cleanly",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t2-2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1, "OscPdf"), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("pdf-osc", { x: 160, y: 140, sha256: up.sha256, kind: "pdf_page" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(cdp, (i) => i.media.some((m) => m.status === "loaded"), "pdf loaded");
        await zoomByKey(cdp, "in", 4);
        await zoomByKey(cdp, "out", 5);
        await zoomByKey(cdp, "in", 3);
        await delay(350);
        const ins = await inspectViewport(cdp);
        assertEqual(ins.media[0]?.status, "loaded", "PDF rasterizer stuck after zoom oscillation");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T2-3",
    tier: 2,
    features: ["F12"],
    title: "Deleting missing-blob fallback card leaves valid sibling card intact",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t2-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("miss-del", { x: 120, y: 140, sha256: "a".repeat(64), kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await createCardOnCanvas(cdp, { text: "KeepMe", x: 520, y: 140 });
        const miss = requireVal((await inspectViewport(cdp)).media[0], "fallback media");
        await selectRectCenter(cdp, miss);
        await pressKey(cdp, "Backspace", "Backspace");
        const ins = await waitForInspect(cdp, (i) => i.media.length === 0, "fallback deleted");
        assertEqual(ins.cards.length, 1, "Sibling card lost");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T2-4",
    tier: 2,
    features: ["F12"],
    title: "Rust canvas-schema Media geometry and BlobHash validation unit tests pass",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "media");
    },
  },
  {
    id: "S5-F12-T2-5",
    tier: 2,
    features: ["F12"],
    title: "Local cache persists PNG, JPEG, WebP, and PDF media across reload",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t2-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const uPng = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(16, 16, [10, 200, 10, 255]), "image/png");
      const uJpg = await uploadBlobOk(ctx.ownerUrl, makeValidJpeg(), "image/jpeg");
      const uWebp = await uploadBlobOk(ctx.ownerUrl, makeValidWebp(), "image/webp");
      const uPdf = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m1", { x: 80, y: 120, sha256: uPng.sha256, kind: "image" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m2", { x: 340, y: 120, sha256: uJpg.sha256, kind: "image", mime: "image/jpeg" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m3", { x: 600, y: 120, sha256: uWebp.sha256, kind: "image", mime: "image/webp" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m4", { x: 80, y: 340, sha256: uPdf.sha256, kind: "pdf_page" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(
          cdp,
          (i) => i.media.length === 4 && i.media.every((m) => m.status === "loaded"),
          "4 media loaded",
        );
        const net = await reloadOfflineBlobCheck(cdp);
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.length === 4 && i.media.every((m) => m.status === "loaded"),
          "4 media loaded after offline reload",
        );
        assertEqual(net.fetchHits, 0, "Expected 0 /api/blobs/ fetch calls after reload");
        assertEqual(net.resourceHits, 0, "Expected 0 /api/blobs/ network resources after reload");
        assertOk(
          ins.media.every((m) => m.status === "loaded"),
          "Not all cached media loaded after reload",
        );
      } finally {
        await cdp.close();
      }
    },
  },
];
