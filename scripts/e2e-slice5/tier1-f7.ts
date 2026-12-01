import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { clickAt, pressKey } from "../e2e/cdp-input.ts";
import { assertZeroRestingDom, waitForInspect } from "../e2e/inspect.ts";
import { connectAndHello } from "../e2e/sync-client.ts";
import { assertEqual, assertOk, type CdpSession } from "../e2e/types.ts";
import {
  captureAndDecode,
  createCardOnCanvas,
  createConnectorDrag,
  createSectionDrag,
  openSlice5Board,
  renameConnectorInline,
  renameSectionInline,
  selectRectCenter,
} from "./canvas-ops.ts";
import { assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

async function dragPreviewAndRelease(
  cdp: CdpSession,
  pts: readonly { x: number; y: number }[],
  checkPreview: () => Promise<void>,
): Promise<void> {
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (!first || !last) return;
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: first.x,
    y: first.y,
    button: "left",
    clickCount: 1,
  });
  for (let i = 1; i < pts.length; i++) {
    const pt = pts[i];
    if (!pt) continue;
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: pt.x, y: pt.y, buttons: 1 });
    await delay(25);
  }
  await checkPreview();
  await assertZeroRestingDom(cdp);
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: last.x,
    y: last.y,
    button: "left",
    clickCount: 1,
  });
  await delay(80);
}

export const TIER1_F7: Slice5TestCase[] = [
  {
    id: "S5-F7-T1-1",
    tier: 1,
    features: ["F7"],
    title: "Section surface and header pill pack into GPU frame with zero resting DOM",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t1-1-${Date.now()}`);
      try {
        const sec = await createSectionDrag(cdp, { left: 160, top: 140, width: 320, height: 220 });
        const renamed = await renameSectionInline(cdp, sec, "Architecture");
        assertEqual(renamed.title, "Architecture", "Section title mismatch");
        assertOk(renamed.pillWidth > 20 && renamed.pillHeight > 10, "Section pill dimensions missing");
        const shot = join(ctx.screenshotsDir, "f7-section.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(
          png,
          { left: renamed.pillLeft, top: renamed.pillTop, width: renamed.pillWidth, height: renamed.pillHeight },
          "Section pill pixels",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T1-2",
    tier: 1,
    features: ["F7"],
    title: "Connector stroke and label pill project in __canvasInspect with zero resting DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t1-2-${Date.now()}`);
      try {
        const a = await createCardOnCanvas(cdp, { text: "NodeA", x: 220, y: 260 });
        const b = await createCardOnCanvas(cdp, { text: "NodeB", x: 640, y: 260 });
        const conn = await createConnectorDrag(cdp, { x: a.right, y: a.top + 30 }, { x: b.left, y: b.top + 30 });
        const labeled = await renameConnectorInline(cdp, conn, "SyncFlow");
        assertEqual(labeled.label, "SyncFlow", "Connector label mismatch");
        assertOk((labeled.labelWidth ?? 0) > 15, "Connector label box missing");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T1-3",
    tier: 1,
    features: ["F7"],
    title: "Selection box, resize handles, and rotate knob project in __canvasInspect",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t1-3-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Selectable Card" });
        await selectRectCenter(cdp, card);
        const ins = await waitForInspect(cdp, (i) => i.selection.box !== undefined, "selection.box");
        assertOk(
          ins.selection.handles.length >= 4,
          `Expected >= 4 resize handles, got ${ins.selection.handles.length}`,
        );
        assertEqual(ins.selection.rotateHandle, undefined, "Desktop Fine pointer should omit floating rotateHandle");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
      const mobileCdp = await openSlice5Board(ctx, `s5-f7-t1-3-coarse-${Date.now()}`, { mobile: true });
      try {
        const card = await createCardOnCanvas(mobileCdp, { text: "Touch Rotate Card" });
        await selectRectCenter(mobileCdp, card);
        const ins = await waitForInspect(
          mobileCdp,
          (i) => i.selection.box !== undefined && i.selection.rotateHandle !== undefined,
          "coarse rotateHandle",
        );
        assertOk(ins.selection.handles.length >= 4, "Missing resize handles on coarse pointer");
        assertOk(ins.selection.rotateHandle !== undefined, "Missing rotateHandle on coarse pointer");
        await assertZeroRestingDom(mobileCdp);
      } finally {
        await mobileCdp.close();
      }
    },
  },
  {
    id: "S5-F7-T1-4",
    tier: 1,
    features: ["F7"],
    title: "Marquee drag and Lasso tool render GPU selection previews without DOM overlays",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t1-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Lasso Target", x: 420, y: 300 });
        await pressKey(cdp, "v", "KeyV");
        await dragPreviewAndRelease(
          cdp,
          [
            { x: card.left - 35, y: card.top - 35 },
            { x: card.right + 35, y: card.bottom + 35 },
          ],
          async () => {
            await waitForInspect(cdp, (i) => i.selection.marquee !== undefined, "selection.marquee");
          },
        );
        await waitForInspect(cdp, (i) => i.selection.box !== undefined, "marquee selected card");
        await clickAt(cdp, 30, 120);
        await waitForInspect(cdp, (i) => i.selection.box === undefined, "cleared selection");
        await pressKey(cdp, "l", "KeyL");
        await dragPreviewAndRelease(
          cdp,
          [
            { x: card.left - 30, y: card.top - 30 },
            { x: card.right + 30, y: card.top - 30 },
            { x: card.right + 30, y: card.bottom + 30 },
            { x: card.left - 30, y: card.bottom + 30 },
          ],
          async () => {
            await waitForInspect(cdp, (i) => i.selection.lassoPoints.length > 0, "selection.lassoPoints");
          },
        );
        const ins = await waitForInspect(cdp, (i) => i.selection.box !== undefined, "lasso selected card");
        assertOk(ins.selection.box !== undefined, "Lasso failed to select card");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T1-5",
    tier: 1,
    features: ["F7"],
    title: "Remote peer cursor and nameplate render in GPU viewport with zero PeerCursors DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f7-t1-5-${Date.now()}`;
      const cdp = await openSlice5Board(ctx, boardId);
      const ws = await connectAndHello({
        baseUrl: ctx.ownerUrl,
        boardId,
        clientId: "peer-gpu",
        displayName: "Ada",
        isAgent: true,
      });
      try {
        ws.client.sendJson({
          type: "presence",
          cursor: { x: 180, y: 160 },
          tool: "select",
        });
        const ins = await waitForInspect(cdp, (i) => i.peers.length >= 1, "peer cursor in __canvasInspect");
        assertOk(
          ins.peers.some((p) => p.name.includes("Ada")),
          "Peer nameplate missing",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        ws.client.close();
        await cdp.close();
      }
    },
  },
];
