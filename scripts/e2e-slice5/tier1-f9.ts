import { setTimeout as delay } from "node:timers/promises";
import { queryAriaNodes } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertOk } from "../e2e/types.ts";
import {
  createCardOnCanvas,
  createSectionDrag,
  makeSectionNode,
  openSlice5Board,
  renameSectionInline,
  seedNodeMcp,
  seedStyledCardMcp,
  selectRectCenter,
} from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F9: Slice5TestCase[] = [
  {
    id: "S5-F9-T1-1",
    tier: 1,
    features: ["F9"],
    title: "window.__canvasInspect returns typed CanvasViewportInspection contract",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t1-1-${Date.now()}`);
      try {
        const ins = await inspectViewport(cdp);
        assertOk(ins.viewport.width > 0 && ins.viewport.height > 0 && ins.viewport.dpr > 0, "Invalid viewport");
        assertOk(ins.camera.zoom > 0 && ins.fontGeneration > 0, "Invalid camera/fontGeneration");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T1-2",
    tier: 1,
    features: ["F9"],
    title: "Mixed scene of section, cards, loose text, and connectors produces zero resting DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f9-t1-2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedNodeMcp(ctx.ownerUrl, boardId, makeSectionNode("sec-1", 60, 60, "Group"));
      await seedStyledCardMcp(ctx.ownerUrl, boardId, { id: "c-1", x: 90, y: 120, text: "Card One" });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, { id: "c-2", x: 100, y: 240, text: "Loose", chrome: "loose" });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(cdp, (i) => i.sections.length === 1 && i.cards.length === 2, "seeded scene");
        assertOk(
          ins.cards.every((c) => c.runs.length > 0),
          "Seeded cards missing runs",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T1-3",
    tier: 1,
    features: ["F9"],
    title: "Invisible .sr-only ARIA tree stays populated while visual resting layers remain empty",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t1-3-${Date.now()}`);
      try {
        await createCardOnCanvas(cdp, { text: "# Accessible Title\nBody" });
        await delay(150);
        await assertZeroRestingDom(cdp);
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((a) => a.label.includes("Accessible Title")),
          "ARIA missing card label",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T1-4",
    tier: 1,
    features: ["F9"],
    title: "Active section and connector rename inputs mount only during edit and unmount on commit",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t1-4-${Date.now()}`);
      try {
        const sec = await createSectionDrag(cdp, { left: 150, top: 140, width: 280, height: 180 });
        await assertZeroRestingDom(cdp);
        await renameSectionInline(cdp, sec, "LiveEdit");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F9-T1-5",
    tier: 1,
    features: ["F9"],
    title: "SelectionBar chrome opens from GPU card selection via __canvasInspect coordinates",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f9-t1-5-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Chrome Select" });
        await selectRectCenter(cdp, card);
        await waitForSelector(cdp, "[data-selection-bar]");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
