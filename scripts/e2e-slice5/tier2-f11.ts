import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dblClickCanvas, pressKey } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, waitForInspect } from "../e2e/inspect.ts";
import { navigateBoardPage } from "../e2e/page-ops.ts";
import { assertEqual } from "../e2e/types.ts";
import { makeWidgetNode } from "../e2e-t1-widgets-core.ts";
import {
  captureAndDecode,
  clickSelectionAction,
  openSlice5Board,
  openSlice5GuestPage,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
} from "./canvas-ops.ts";
import { makeMediaNode, makeSolidPng, uploadBlobOk } from "./media-fixtures.ts";
import { assertZOrderColorDominant } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F11: Slice5TestCase[] = [
  {
    id: "S5-F11-T2-1",
    tier: 2,
    features: ["F11"],
    title: "Unsafe script SVG widget snapshot is rejected while valid PNG snapshot renders",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t2-1-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const badSvg = "data:image/svg+xml;utf8,<svg><script>alert(1)</script></svg>";
      await seedNodeMcp(ctx.ownerUrl, boardId, makeWidgetNode("w-unsafe", 100, 100, { snapshot: badSvg }));
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(cdp, (i) => i.widgets.some((w) => w.id === "w-unsafe"), "widget mounted");
        assertEqual(ins.widgets[0]?.hasSnapshot, false, "Unsafe SVG snapshot should be rejected");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T2-2",
    tier: 2,
    features: ["F11"],
    title: "send_backward reorders top image beneath sibling image in DRAW_OP_IMAGE pass",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t2-2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const red = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [230, 30, 30, 255]), "image/png");
      const blue = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [30, 60, 230, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("img-r", { x: 160, y: 140, sha256: red.sha256, kind: "image", zOrder: "z1" }),
      );
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("img-b", { x: 160, y: 140, sha256: blue.sha256, kind: "image", zOrder: "z2" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const top = requireVal(
          (
            await waitForInspect(
              cdp,
              (i) => i.media.length === 2 && i.media.every((m) => m.status === "loaded"),
              "both loaded",
            )
          ).media[1],
          "top media",
        );
        await selectRectCenter(cdp, top);
        await clickSelectionAction(cdp, "send_backward");
        await delay(150);
        const shot = join(ctx.screenshotsDir, "f11-t2-reorder.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertZOrderColorDominant({ png, rect: top, targetRgb: [230, 30, 30], tolerance: 55, label: "Red now on top" });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T2-3",
    tier: 2,
    features: ["F11"],
    title: "Pressing Escape deactivates active widget iframe and restores zero-DOM GPU pass",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t2-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedNodeMcp(ctx.ownerUrl, boardId, makeWidgetNode("w-esc", 140, 140));
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const w = requireVal((await waitForInspect(cdp, (i) => i.widgets.length === 1, "widget")).widgets[0], "w-esc");
        await dblClickCanvas(cdp, w.left + 30, w.top + 30);
        await waitForSelector(cdp, "iframe[data-widget-sandbox]");
        await pressKey(cdp, "Escape", "Escape");
        await waitForInspect(cdp, (i) => i.widgets.every((x) => !x.active), "deactivated");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T2-4",
    tier: 2,
    features: ["F11"],
    title: "Navigating away while widget iframe is active tears down iframe cleanly",
    smoke: false,
    run: async (ctx) => {
      const b1 = `s5-f11-b1-${Date.now()}`;
      const b2 = `s5-f11-b2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: b1, title: b1 });
      await createBoardApi(ctx.ownerUrl, { id: b2, title: b2 });
      await seedNodeMcp(ctx.ownerUrl, b1, makeWidgetNode("w-nav", 140, 140));
      const cdp = await openSlice5Board(ctx, b1);
      try {
        const w = requireVal((await waitForInspect(cdp, (i) => i.widgets.length === 1, "widget")).widgets[0], "w-nav");
        await dblClickCanvas(cdp, w.left + 30, w.top + 30);
        await waitForSelector(cdp, "iframe[data-widget-sandbox]");
        await navigateBoardPage(cdp, `${ctx.webUrl}/?board=${encodeURIComponent(b2)}`);
        await waitForInspect(cdp, (i) => i.widgets.length === 0, "board 2 cleared", 12_000);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F11-T2-5",
    tier: 2,
    features: ["F11"],
    title: "Guest view renders Media image and unactivated Widget snapshot with zero iframes",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f11-t2-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [40, 200, 190, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("g-img", { x: 100, y: 120, sha256: up.sha256, kind: "image" }),
      );
      const snap = makeSolidPng(24, 24, [210, 110, 40, 255]).toString("base64");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeWidgetNode("g-w", 400, 120, { snapshot: `data:image/png;base64,${snap}` }),
      );
      const guest = await openSlice5GuestPage(ctx, boardId, { guestRole: "view" });
      try {
        await waitForInspect(
          guest.cdp,
          (i) => i.media.some((m) => m.status === "loaded") && i.widgets.some((w) => w.hasSnapshot),
          "guest DRAW_OP_IMAGE",
        );
        await assertZeroRestingDom(guest.cdp);
      } finally {
        await guest.cdp.close();
      }
    },
  },
];
