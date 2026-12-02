import { CDP_MOD, clickAt, dragMouse } from "../e2e/cdp-input.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { connectAndHello } from "../e2e/sync-client.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  clickSelectionAction,
  createCardOnCanvas,
  createConnectorDrag,
  createSectionDrag,
  findCard,
  openSlice5Board,
  renameSectionInline,
  selectRectCenter,
} from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F7: Slice5TestCase[] = [
  {
    id: "S5-F7-T2-1",
    tier: 2,
    features: ["F7"],
    title: "Long section title renders cleanly in GPU header pill without DOM fallback",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t2-1-${Date.now()}`);
      try {
        const sec = await createSectionDrag(cdp, { left: 160, top: 140, width: 260, height: 180 });
        const longTitle = "Long Section Header Title Verification";
        const renamed = await renameSectionInline(cdp, sec, longTitle);
        assertEqual(renamed.title, longTitle, "Section long title mismatch");
        assertOk(
          renamed.pillWidth > sec.pillWidth && renamed.pillHeight > 10,
          `Section pill did not grow: ${sec.pillWidth} -> ${renamed.pillWidth}`,
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T2-2",
    tier: 2,
    features: ["F7"],
    title: "Bound connector endpoint tracks dragged card position in __canvasInspect",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t2-2-${Date.now()}`);
      try {
        const a = await createCardOnCanvas(cdp, { text: "Src", x: 200, y: 240 });
        const b = await createCardOnCanvas(cdp, { text: "Dst", x: 560, y: 240 });
        const conn = await createConnectorDrag(cdp, { x: a.right, y: a.top + 30 }, { x: b.left, y: b.top + 30 });
        await dragMouse(cdp, [
          { x: b.left + 40, y: b.top + 30 },
          { x: b.left + 120, y: b.top + 110 },
        ]);
        const updated = (await inspectViewport(cdp)).connectors.find((c) => c.id === conn.id);
        assertOk(updated !== undefined && Math.abs(updated.endY - conn.endY) > 20, "Connector did not follow card");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T2-3",
    tier: 2,
    features: ["F7"],
    title: "Multi-select align_top updates GPU selection box and node positions with zero DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t2-3-${Date.now()}`);
      try {
        const a = await createCardOnCanvas(cdp, { text: "A1", x: 220, y: 200 });
        const b = await createCardOnCanvas(cdp, { text: "B2", x: 520, y: 320 });
        await selectRectCenter(cdp, a);
        await selectRectCenter(cdp, b, CDP_MOD.SHIFT);
        await clickSelectionAction(cdp, "align_top");
        const ins = await waitForInspect(
          cdp,
          (i) => {
            const ca = i.cards.find((c) => c.id === a.id);
            const cb = i.cards.find((c) => c.id === b.id);
            return Boolean(ca && cb && Math.abs(ca.top - cb.top) <= 2);
          },
          "align_top card alignment",
        );
        const aAfter = findCard(ins.cards, a.id);
        const bAfter = findCard(ins.cards, b.id);
        assertOk(Math.abs(aAfter.top - bAfter.top) <= 2, `align_top failed: ${aAfter.top} vs ${bAfter.top}`);
        assertOk(ins.selection.box !== undefined && ins.cards.length === 2, "Missing multi-select box");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T2-4",
    tier: 2,
    features: ["F7"],
    title: "Hovering unselected card triggers GPU hover highlight with zero hover DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f7-t2-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "HoverTarget", x: 320, y: 240 });
        await clickAt(cdp, 60, 120);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: card.left + 20, y: card.top + 20 });
        const ins = await waitForInspect(cdp, (i) => i.selection.hoverBox !== undefined, "selection.hoverBox");
        assertOk(ins.selection.hoverBox !== undefined, "Missing GPU hoverBox on mouseMoved");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F7-T2-5",
    tier: 2,
    features: ["F7"],
    title: "Simultaneous multi-peer cursor presence burst renders in GPU with zero DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f7-t2-5-${Date.now()}`;
      const cdp = await openSlice5Board(ctx, boardId);
      const p1 = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "p1", displayName: "P1" });
      const p2 = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "p2", displayName: "P2" });
      try {
        p1.client.sendJson({ type: "presence", cursor: { x: 120, y: 120 }, tool: "select" });
        p2.client.sendJson({ type: "presence", cursor: { x: 260, y: 180 }, tool: "ink" });
        const ins = await waitForInspect(cdp, (i) => i.peers.length >= 2, "2 peers visible");
        assertOk(ins.peers.length >= 2, "Expected 2 peers");
        await assertZeroRestingDom(cdp);
      } finally {
        p1.client.close();
        p2.client.close();
        await cdp.close();
      }
    },
  },
];
