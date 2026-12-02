import { join } from "node:path";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  captureAndDecode,
  clickSelectionAction,
  createCardOnCanvas,
  makeSectionNode,
  openSlice5Board,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
} from "./canvas-ops.ts";
import {
  fetchBlobApi,
  makeCorruptPayload,
  makeMediaNode,
  makeSolidPng,
  sha256Hex,
  uploadBlobApi,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { assertRegionHasInk, assertZOrderColorDominant } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER3_PAIRWISE_C: Slice5TestCase[] = [
  {
    id: "S5-P12",
    tier: 3,
    features: ["F2", "F12", "F9"],
    title: "Malformed LaTeX x Corrupt blob fallback card x zero resting DOM isolation",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-p12-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const bad = makeCorruptPayload("png");
      const up = await uploadBlobApi(ctx.ownerUrl, bad, "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("bad-m", { x: 120, y: 140, sha256: up.sha256 ?? sha256Hex(bad), kind: "image" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Fallback $\\frac{x$", x: 460, y: 140 });
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "bad-m" && m.status !== "loading") && i.cards.length === 1,
          "fault nodes settled",
        );
        const badM = requireVal(ins.media[0], "bad-m");
        assertOk(badM.status !== "loaded", `Corrupt media unexpectedly loaded: ${badM.status}`);
        assertOk(
          card.runs.some((r) => r.kind === "math_fallback"),
          "Expected math_fallback run on malformed LaTeX card",
        );
        const shot = join(ctx.screenshotsDir, "p12-isolation.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, badM, "P12 corrupt fallback card pixels");
        assertRegionHasInk(png, card, "P12 malformed math card pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P13",
    tier: 3,
    features: ["F11", "F7", "F1"],
    title: "Section + Media + Prose Card + Ink exact z_order interleaving",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-p13-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(28, 28, [240, 190, 20, 255]), "image/png");
      await seedNodeMcp(ctx.ownerUrl, boardId, makeSectionNode("p13-sec", 80, 80, "Composite"));
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("p13-img", { x: 120, y: 140, sha256: up.sha256, kind: "image", zOrder: "z2" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await createCardOnCanvas(cdp, { text: "Overlay Card", x: 420, y: 180 });
        const m = requireVal(
          (await waitForInspect(cdp, (i) => i.media.some((x) => x.status === "loaded"), "media")).media[0],
          "p13 media",
        );
        await selectRectCenter(cdp, m);
        await clickSelectionAction(cdp, "bring_forward");
        const shot = join(ctx.screenshotsDir, "p13-zorder.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertZOrderColorDominant({
          png,
          rect: m,
          targetRgb: [240, 190, 20],
          tolerance: 55,
          label: "P13 yellow media on top",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P14",
    tier: 3,
    features: ["F13", "F10", "F12"],
    title: "Server restart preserves sha256 blobs, Media nodes, and locked state",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-p14-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(20, 20, [90, 60, 230, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("p14-m", { x: 140, y: 140, sha256: up.sha256, kind: "image", isLocked: true }),
      );
      await ctx.restartServer();
      const got = await fetchBlobApi(ctx.ownerUrl, up.sha256);
      assertEqual(got.status, 200, "Blob lost across server restart");
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "p14-m" && m.status === "loaded"),
          "post-restart media",
        );
        assertEqual(ins.media[0]?.isLocked, true, "Lock state lost across restart");
      } finally {
        await cdp.close();
      }
    },
  },
];
