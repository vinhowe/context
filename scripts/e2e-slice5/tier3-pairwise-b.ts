import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { reloadAndWaitCanvas } from "../e2e-cdp.ts";
import { dragMouse, pressKey } from "../e2e-cdp-input.ts";
import { createBoardApi, createShareLinkApi } from "../e2e-clients.ts";
import { makeGuestHeaders } from "../e2e-sync-client.ts";
import { makeWidgetNode } from "../e2e-t1-widgets-core.ts";
import { assertEqual, assertOk } from "../e2e-types.ts";
import {
  captureAndDecode,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
  stepZoomToTarget,
  toggleLockHotkey,
} from "./canvas-ops.ts";
import { openSlice5GuestPage } from "./guest-blob-proxy.ts";
import { assertZeroRestingDom, openSlice5Board, readInspect, waitForInspect } from "./inspect.ts";
import {
  dispatchCanvasDropFile,
  fetchBlobApi,
  makeMediaNode,
  makeSolidPng,
  makeValidPdf,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { assertInkOverBackground, assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER3_PAIRWISE_B: Slice5TestCase[] = [
  {
    id: "S5-P08",
    tier: 3,
    features: ["F10", "F11", "F13"],
    title: "Drag-drop PNG upload sha256 dedup x DRAW_OP_IMAGE x Mod+Shift+L lock",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p08-${Date.now()}`);
      try {
        const pngBytes = makeSolidPng(28, 28, [60, 210, 150, 255]);
        await dispatchCanvasDropFile(cdp, { bytes: pngBytes, name: "a.png", mime: "image/png", x: 300, y: 240 });
        await dispatchCanvasDropFile(cdp, { bytes: pngBytes, name: "b.png", mime: "image/png", x: 560, y: 240 });
        const ins = await waitForInspect(cdp, (i) => i.media.length === 2, "2 dropped images");
        assertEqual(ins.media[0]?.sha256, ins.media[1]?.sha256, "Identical dropped images did not dedup sha256");
        const first = requireVal(ins.media[0], "first media");
        await selectRectCenter(cdp, first);
        await toggleLockHotkey(cdp);
        await waitForInspect(cdp, (i) => i.media.some((m) => m.id === first.id && m.isLocked), "locked dropped image");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P09",
    tier: 3,
    features: ["F11", "F12", "F13"],
    title: "3-page PDF drop x zoom-sharp 400% rasterization x locked ink-over-PDF",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p09-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeValidPdf(3, "P09"),
          name: "p09.pdf",
          mime: "application/pdf",
          x: 485,
          y: 320,
        });
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.length === 3 && i.media.every((m) => m.status === "loaded"),
          "3 PDF pages loaded",
          12_000,
        );
        const page0 = requireVal(ins.media[0], "page 0");
        await selectRectCenter(cdp, page0);
        await toggleLockHotkey(cdp);
        const inkY = Math.max(page0.top + 25, Math.min(page0.top + page0.height - 25, 360));
        const inkX0 = Math.max(page0.left + 20, 440);
        const inkX1 = Math.min(page0.left + page0.width - 20, 580);
        await pressKey(cdp, "p", "KeyP");
        await dragMouse(cdp, [
          { x: inkX0, y: inkY },
          { x: inkX1, y: inkY },
        ]);
        await pressKey(cdp, "v", "KeyV");
        await stepZoomToTarget(cdp, 3.9);
        await delay(350);
        const zPage0 = requireVal(
          (await readInspect(cdp)).media.find((m) => m.id === page0.id),
          "zoomed page 0",
        );
        assertOk(zPage0.isLocked, "Locked PDF lost lock state");
        const shot = join(ctx.screenshotsDir, "p09-pdf-ink.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, zPage0, "P09 zoomed PDF + ink pixels");
        assertInkOverBackground({
          png,
          rect: {
            left: zPage0.left + zPage0.width * ((inkX0 - page0.left) / page0.width),
            top: zPage0.top + zPage0.height * ((inkY - 15 - page0.top) / page0.height),
            width: zPage0.width * ((inkX1 - inkX0) / page0.width),
            height: zPage0.height * (30 / page0.height),
          },
          bgRgb: [255, 255, 255],
          tolerance: 45,
          label: "P09 ink rendered over 400% PDF",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P10",
    tier: 3,
    features: ["F10", "F11", "F12"],
    title: "Client sha256 blob cache x unactivated Widget snapshot x reload persistence",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-p10-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [15, 190, 210, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("p10-m", { x: 100, y: 120, sha256: up.sha256, kind: "image" }),
      );
      const snap = makeSolidPng(24, 24, [240, 90, 90, 255]).toString("base64");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeWidgetNode("p10-w", 380, 120, { snapshot: `data:image/png;base64,${snap}` }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(cdp, (i) => i.media.length === 1 && i.widgets.length === 1, "initial load");
        await reloadAndWaitCanvas(cdp);
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.status === "loaded") && i.widgets.some((w) => w.hasSnapshot),
          "post-reload",
        );
        assertEqual(ins.widgets[0]?.active, false, "Widget active at rest");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P11",
    tier: 3,
    features: ["F10", "F8", "F11"],
    title: "Guest board share x Board A media+Slug render x Board B blob 403/404 isolation",
    smoke: false,
    run: async (ctx) => {
      const bA = `s5-p11-a-${Date.now()}`;
      const bB = `s5-p11-b-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: bA, title: bA });
      await createBoardApi(ctx.ownerUrl, { id: bB, title: bB });
      const upA = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [40, 220, 40, 255]), "image/png");
      const upB = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [220, 40, 40, 255]), "image/png");
      await seedNodeMcp(ctx.ownerUrl, bA, makeMediaNode("m-a", { x: 120, y: 120, sha256: upA.sha256, kind: "image" }));
      await seedNodeMcp(ctx.ownerUrl, bB, makeMediaNode("m-b", { x: 120, y: 120, sha256: upB.sha256, kind: "image" }));
      const shareA = await createShareLinkApi(ctx.ownerUrl, { board_id: bA, role: "view" });
      const cross = await fetchBlobApi(ctx.guestUrl, upB.sha256, {
        boardId: bA,
        headers: makeGuestHeaders({
          originSecret: ctx.originSecret,
          boardId: bA,
          role: "view",
          jti: shareA.jti,
          exp: shareA.exp,
        }),
      });
      assertOk(cross.status === 403 || cross.status === 404, "Cross-board blob leaked");
      const guest = await openSlice5GuestPage(ctx, bA, { guestRole: "view" });
      try {
        await waitForInspect(
          guest.cdp,
          (i) => i.media.some((m) => m.id === "m-a" && m.status === "loaded"),
          "guest Board A media",
        );
        await assertZeroRestingDom(guest.cdp);
      } finally {
        await guest.cdp.close();
      }
    },
  },
];
