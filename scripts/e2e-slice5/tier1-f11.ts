import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dblClickCanvas, dragMouse, pressKey } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual } from "../e2e/types.ts";
import { makeWidgetNode } from "../e2e-t1-widgets-core.ts";
import {
  captureAndDecode,
  clickSelectionAction,
  makeSectionNode,
  openSlice5Board,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
} from "./canvas-ops.ts";
import { makeMediaNode, makeSolidPng, makeValidPdf, uploadBlobOk } from "./media-fixtures.ts";
import { assertInkOverBackground, assertRegionHasInk, assertZOrderColorDominant } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F11: Slice5TestCase[] = [
  {
    id: "S5-F11-T1-1",
    tier: 1,
    features: ["F11"],
    title: "DRAW_OP_IMAGE renders uploaded PNG Media node with accurate textured pixels",
    smoke: true,
    run: async (ctx) => {
      const boardId = `s5-f11-t1-1-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(32, 32, [20, 210, 80, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("img-1", { x: 140, y: 140, sha256: up.sha256, kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "img-1" && m.status === "loaded"),
          "media loaded",
        );
        const m = requireVal(
          ins.media.find((item) => item.id === "img-1"),
          "media item",
        );
        const shot = join(ctx.screenshotsDir, "f11-image.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertZOrderColorDominant({ png, rect: m, targetRgb: [20, 210, 80], tolerance: 45, label: "F11 green PNG" });
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T1-2",
    tier: 1,
    features: ["F11"],
    title: "DRAW_OP_IMAGE renders PDF Page Media node cleanly in WebGPU",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t1-2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1, "F11"), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("pdf-1", {
          x: 140,
          y: 120,
          width: 220,
          height: 280,
          sha256: up.sha256,
          kind: "pdf_page",
          pageIndex: 0,
        }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "pdf-1" && m.status === "loaded"),
          "pdf loaded",
        );
        const m = requireVal(
          ins.media.find((item) => item.id === "pdf-1"),
          "pdf-1",
        );
        assertEqual(m.kind, "pdf_page", "Expected pdf_page media");
        const shot = join(ctx.screenshotsDir, "f11-pdf.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, m, "PDF page rendered pixels");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T1-3",
    tier: 1,
    features: ["F11"],
    title: "Unactivated Widget cached PNG snapshot renders via DRAW_OP_IMAGE with zero DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t1-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const snapB64 = makeSolidPng(24, 24, [230, 50, 190, 255]).toString("base64");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeWidgetNode("w-snap", 140, 140, { snapshot: `data:image/png;base64,${snapB64}` }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) => i.widgets.some((w) => w.id === "w-snap" && w.hasSnapshot),
          "widget snapshot",
        );
        const w = requireVal(
          ins.widgets.find((item) => item.id === "w-snap"),
          "w-snap",
        );
        assertEqual(w.active, false, "Widget should be at rest");
        await assertZeroRestingDom(cdp);
        const shot = join(ctx.screenshotsDir, "f11-widget-snap.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertZOrderColorDominant({
          png,
          rect: w,
          targetRgb: [230, 50, 190],
          tolerance: 50,
          label: "Widget GPU snapshot",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T1-4",
    tier: 1,
    features: ["F11"],
    title: "Widget activation mounts single iframe and deactivation returns to DRAW_OP_IMAGE",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t1-4-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedNodeMcp(ctx.ownerUrl, boardId, makeWidgetNode("w-act", 160, 140));
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const w = requireVal(
          (await waitForInspect(cdp, (i) => i.widgets.some((x) => x.id === "w-act"), "widget ready")).widgets[0],
          "w-act",
        );
        await dblClickCanvas(cdp, w.left + w.width * 0.5, w.top + w.height * 0.5);
        await waitForSelector(cdp, "iframe[data-widget-sandbox]");
        await assertZeroRestingDom(cdp, { allowActiveWidget: true });
        await cdp.evalJson(`document.querySelector("button[data-widget-done]")?.click()`);
        await waitForInspect(cdp, (i) => i.widgets.some((x) => x.id === "w-act" && !x.active), "widget deactivated");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T1-5",
    tier: 1,
    features: ["F11"],
    title: "Exact z_order interleaving places ink and reordered image over section",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t1-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [220, 160, 40, 255]), "image/png");
      await seedNodeMcp(ctx.ownerUrl, boardId, makeSectionNode("z-sec", 100, 100, "ZSection"));
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("z-img", { x: 140, y: 150, sha256: up.sha256, kind: "image", zOrder: "z1" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const m = requireVal(
          (await waitForInspect(cdp, (i) => i.media.some((x) => x.id === "z-img" && x.status === "loaded"), "z-img"))
            .media[0],
          "z-img",
        );
        await selectRectCenter(cdp, m);
        await clickSelectionAction(cdp, "bring_forward");
        await delay(120);
        const imgShot = await captureAndDecode(cdp, join(ctx.screenshotsDir, "f11-zorder-img.png"));
        ctx.savedScreenshots.push(imgShot.path);
        assertZOrderColorDominant({
          png: imgShot.png,
          rect: m,
          targetRgb: [220, 160, 40],
          tolerance: 55,
          label: "Image over section",
        });
        await pressKey(cdp, "p", "KeyP");
        await dragMouse(cdp, [
          { x: m.left + 20, y: m.top + 40 },
          { x: m.left + m.width - 20, y: m.top + 40 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        await delay(150);
        const shot = join(ctx.screenshotsDir, "f11-zorder.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertInkOverBackground({
          png,
          rect: { left: m.left + 30, top: m.top + 28, width: Math.max(20, m.width - 60), height: 24 },
          bgRgb: [220, 160, 40],
          tolerance: 55,
          label: "Ink stroke over image",
        });
      } finally {
        await cdp.close();
      }
    },
  },
];
