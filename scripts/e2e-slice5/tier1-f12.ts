import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pressKey } from "../e2e/cdp-input.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  captureAndDecode,
  openSlice5Board,
  reloadOfflineBlobCheck,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import {
  makeCorruptPayload,
  makeMediaNode,
  makeSolidPng,
  makeValidPdf,
  sha256Hex,
  uploadBlobApi,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { assertRegionHasInk, assertZOrderColorDominant, computeRegionSharpness } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F12: Slice5TestCase[] = [
  {
    id: "S5-F12-T1-1",
    tier: 1,
    features: ["F12"],
    title: "Client sha256 blob cache serves image across reload without re-downloading",
    smoke: true,
    run: async (ctx) => {
      const boardId = `s5-f12-t1-1-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [120, 90, 230, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("cache-m", { x: 140, y: 140, sha256: up.sha256, kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "cache-m" && m.status === "loaded"),
          "initial blob load",
        );
        const net = await reloadOfflineBlobCheck(cdp);
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "cache-m" && m.status === "loaded"),
          "cached reload",
        );
        assertEqual(net.fetchHits, 0, "Expected 0 /api/blobs/ fetch calls on cached reload");
        assertEqual(net.resourceHits, 0, "Expected 0 /api/blobs/ network resources on cached reload");
        const m = requireVal(ins.media[0], "cached media");
        const shot = join(ctx.screenshotsDir, "f12-cached-reload.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertZOrderColorDominant({ png, rect: m, targetRgb: [120, 90, 230], tolerance: 55, label: "Cached PNG" });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T1-2",
    tier: 1,
    features: ["F12"],
    title: "PdfPage debounced zoom re-rasterization stays crisp from 50% to 400%",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t1-2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1, "ZoomSharp"), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("pdf-z", { x: 402, y: 220, width: 220, height: 280, sha256: up.sha256, kind: "pdf_page" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(cdp, (i) => i.media.some((m) => m.id === "pdf-z" && m.status === "loaded"), "pdf ready");
        await stepZoomToTarget(cdp, 3.9);
        await delay(450);
        const zoomed = requireVal(
          (await inspectViewport(cdp)).media.find((m) => m.id === "pdf-z"),
          "zoomed PDF",
        );
        const shot = join(ctx.screenshotsDir, "f12-pdf-400.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, zoomed, "400% PDF pixels");
        assertOk(computeRegionSharpness(png, zoomed) > 0.2, "PDF sharpness too low at 400%");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T1-3",
    tier: 1,
    features: ["F12"],
    title: "Missing blob hash renders selectable and deletable GPU fallback card",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t1-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m-miss", { x: 140, y: 140, sha256: "0".repeat(64), kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(cdp, (i) => i.media.some((m) => m.id === "m-miss"), "missing media present");
        const m = requireVal(ins.media[0], "missing media");
        assertOk(m.status !== "loaded", `Expected non-loaded fallback status, got ${m.status}`);
        await selectRectCenter(cdp, m);
        await pressKey(cdp, "Backspace", "Backspace");
        await waitForInspect(cdp, (i) => i.media.length === 0, "deleted fallback card");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T1-4",
    tier: 1,
    features: ["F12"],
    title: "Corrupt blob bytes render isolated fallback card without crashing valid siblings",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f12-t1-4-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const corrupt = makeCorruptPayload("png");
      const up = await uploadBlobApi(ctx.ownerUrl, corrupt, "image/png");
      const good = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [30, 190, 90, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m-corrupt", { x: 140, y: 140, sha256: up.sha256 ?? sha256Hex(corrupt), kind: "image" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("m-good", { x: 440, y: 140, sha256: good.sha256, kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) =>
            i.media.some((m) => m.id === "m-good" && m.status === "loaded") &&
            i.media.some((m) => m.id === "m-corrupt" && m.status !== "loading"),
          "corrupt + valid sibling settled",
        );
        const badM = requireVal(
          ins.media.find((m) => m.id === "m-corrupt"),
          "m-corrupt",
        );
        const goodM = requireVal(
          ins.media.find((m) => m.id === "m-good"),
          "m-good",
        );
        assertOk(badM.status !== "loaded", `Corrupt media unexpectedly loaded: ${badM.status}`);
        const shot = join(ctx.screenshotsDir, "f12-corrupt-isolated.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, badM, "Corrupt fallback card pixels");
        assertZOrderColorDominant({
          png,
          rect: goodM,
          targetRgb: [30, 190, 90],
          tolerance: 55,
          label: "Valid sibling",
        });
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F12-T1-5",
    tier: 1,
    features: ["F12"],
    title: "Rust Media invariants and DST chaos fuzzer tests pass",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-sync", "media");
    },
  },
];
