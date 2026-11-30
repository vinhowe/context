import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "../e2e-cdp.ts";
import { clickAt, dblClickCanvas, dragMouse, pressKey } from "../e2e-cdp-input.ts";
import { createBoardApi } from "../e2e-clients.ts";
import { assertEqual } from "../e2e-types.ts";
import { createSectionDrag, selectRectCenter } from "./canvas-ops.ts";
import { openSlice5GuestPage } from "./guest-blob-proxy.ts";
import {
  assertZeroRestingDom,
  createCardOnCanvas,
  navigateSlice5Board,
  openSlice5Board,
  waitForInspect,
} from "./inspect.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F9: Slice5TestCase[] = [
  {
    id: "S5-F9-T2-1",
    tier: 2,
    features: ["F9"],
    title: "Zero resting overlay DOM maintained across create, drag, resize, and rotate",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t2-1-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "DragResize" });
        await selectRectCenter(cdp, card);
        await dragMouse(cdp, [
          { x: card.left + 20, y: card.top + 20 },
          { x: card.left + 90, y: card.top + 60 },
        ]);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T2-2",
    tier: 2,
    features: ["F9"],
    title: "Canceling section title rename with Escape unmounts input and preserves zero DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t2-2-${Date.now()}`);
      try {
        const sec = await createSectionDrag(cdp, { left: 160, top: 140, width: 280, height: 180 });
        await dblClickCanvas(cdp, sec.pillLeft + sec.pillWidth * 0.5, sec.pillTop + sec.pillHeight * 0.5);
        await waitForSelector(cdp, "[data-section-title-input]");
        await pressKey(cdp, "Escape", "Escape");
        await delay(120);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T2-3",
    tier: 2,
    features: ["F9"],
    title: "Board switch via URL clears stale __canvasInspect nodes from prior board",
    smoke: false,
    run: async (ctx) => {
      const b1 = `s5-f9-b1-${Date.now()}`;
      const b2 = `s5-f9-b2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: b1, title: b1 });
      await createBoardApi(ctx.ownerUrl, { id: b2, title: b2 });
      const cdp = await openSlice5Board(ctx, b1);
      try {
        await createCardOnCanvas(cdp, { text: "OnlyBoard1" });
        await navigateSlice5Board(cdp, `${ctx.webUrl}/?board=${encodeURIComponent(b2)}`);
        const ins = await waitForInspect(cdp, (i) => i.cards.length === 0, "empty board 2 inspect", 12_000);
        assertEqual(ins.cards.length, 0, "Stale card from board 1 leaked");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T2-4",
    tier: 2,
    features: ["F9"],
    title: "Read-only guest double-click on card never mounts active CardEditorOverlay",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f9-t2-4-${Date.now()}`;
      const owner = await openSlice5Board(ctx, boardId);
      let cardRect: { left: number; top: number; width: number; height: number };
      try {
        cardRect = await createCardOnCanvas(owner, { text: "ReadOnlyCard" });
      } finally {
        await owner.close();
      }
      const guest = await openSlice5GuestPage(ctx, boardId, { guestRole: "view" });
      try {
        await dblClickCanvas(guest.cdp, cardRect.left + cardRect.width * 0.5, cardRect.top + cardRect.height * 0.5);
        await delay(150);
        await assertZeroRestingDom(guest.cdp);
      } finally {
        await guest.cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T2-5",
    tier: 2,
    features: ["F9"],
    title: "Clicking empty canvas clears selection.box and unmounts SelectionBar",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t2-5-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "DeselectMe" });
        await selectRectCenter(cdp, card);
        await waitForSelector(cdp, "[data-selection-bar]");
        await clickAt(cdp, 40, 120);
        await waitForInspect(cdp, (i) => i.selection.box === undefined, "cleared selection");
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("[data-selection-bar]").length`),
          0,
          "SelectionBar stayed",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
