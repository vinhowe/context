import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type CdpSession, type RectBox, type TestCase } from "./e2e-types.ts";

async function createGroupedPair(cdp: CdpSession, labelA: string, labelB: string): Promise<RectBox[]> {
  const c1 = await createCardViaToolbar(cdp, labelA);
  await dragMouse(cdp, [
    { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
    { x: c1.left + c1.width * 0.5 - 200, y: c1.top + c1.height * 0.5 },
  ]);
  const c2 = await createCardViaToolbar(cdp, labelB);
  await dragMouse(cdp, [
    { x: c2.left + c2.width * 0.5, y: c2.top + c2.height * 0.5 },
    { x: c2.left + c2.width * 0.5 + 180, y: c2.top + c2.height * 0.5 },
  ]);
  const boxes = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
  if (!boxes[0] || !boxes[1]) throw new Error("Missing 2 cards");
  await selectBoxCenter(cdp, boxes[0]);
  await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
  await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await delay(80);
  await clickAt(cdp, 40, 140);
  return boxes;
}

export const TIER2_3C_DEEP_SELECT: TestCase[] = [
  {
    id: "F8-T2-1",
    tier: 2,
    features: ["F8"],
    title: "Ctrl+Click on empty canvas exits entered group and clears selection cleanly",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f8-empty-${Date.now()}`);
      try {
        const boxes = await createGroupedPair(cdp, "EmptyA", "EmptyB");
        const b0 = boxes[0];
        if (!b0) throw new Error("Missing grouped card");
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        const deep = await readSelectionInfo(cdp);
        assertOk(
          deep.count === 1 && deep.box !== null && Math.abs(deep.box.width - b0.width) < 15,
          "Ctrl+Click must deep-select leaf before empty canvas clear",
        );
        await clickAt(cdp, 40, 140, CDP_MOD.CTRL);
        assertEqual((await readSelectionInfo(cdp)).count, 0, "Ctrl+Click empty should clear selection");
        await selectBoxCenter(cdp, b0);
        const outer = await readSelectionInfo(cdp);
        assertOk(
          outer.box !== null && outer.box.width > b0.width + 40,
          "Normal click after Ctrl+Click empty should select outer group",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T2-2",
    tier: 2,
    features: ["F8"],
    title: "Ctrl+Click on leaf inside Section without Group selects leaf cleanly",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f8-section-${Date.now()}`);
      try {
        await pressKey(cdp, "S", "KeyS", CDP_MOD.SHIFT);
        await dragMouse(cdp, [
          { x: 200, y: 120 },
          { x: 700, y: 480 },
        ]);
        await waitForSelector(cdp, "[data-section-id]");
        const card = await createCardViaToolbar(cdp, "InSection");
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, card, CDP_MOD.CTRL);
        const sel = await readSelectionInfo(cdp);
        assertOk(
          sel.box !== null && Math.abs(sel.box.width - card.width) < 15,
          "Ctrl+Click inside section did not pick card",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T2-3",
    tier: 2,
    features: ["F8"],
    title: "Deep-select inside group then empty canvas click resets entered_group",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f8-exit-${Date.now()}`);
      try {
        const boxes = await createGroupedPair(cdp, "G1", "G2");
        const b0 = boxes[0];
        if (!b0) throw new Error("Missing grouped card");
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        const deep = await readSelectionInfo(cdp);
        assertOk(
          deep.count === 1 && deep.box !== null && Math.abs(deep.box.width - b0.width) < 15,
          "Ctrl+Click inside group did not deep-select leaf",
        );
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0);
        const outer = await readSelectionInfo(cdp);
        assertOk(
          outer.box !== null && outer.box.width > b0.width + 40,
          "Should re-select outer group after empty click",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T2-4",
    tier: 2,
    features: ["F8"],
    title: "Ctrl+Click on overlapping card vs connector picks top-most z-order leaf",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f8-zorder-${Date.now()}`);
      try {
        const cA = await createCardViaToolbar(cdp, "ConnA");
        await dragMouse(cdp, [
          { x: cA.left + cA.width * 0.5, y: cA.top + cA.height * 0.5 },
          { x: cA.left + cA.width * 0.5 - 260, y: cA.top + cA.height * 0.5 },
        ]);
        const cB = await createCardViaToolbar(cdp, "ConnB");
        await dragMouse(cdp, [
          { x: cB.left + cB.width * 0.5, y: cB.top + cB.height * 0.5 },
          { x: cB.left + cB.width * 0.5 + 220, y: cB.top + cB.height * 0.5 },
        ]);
        const cards = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
        const left = cards[0];
        const right = cards[1];
        if (!left || !right) throw new Error("Missing connector anchor cards");
        const midX = (left.right + right.left) * 0.5;
        const midY = left.top + left.height * 0.5;
        await pressKey(cdp, "a", "KeyA");
        await dragMouse(cdp, [
          { x: left.right, y: midY },
          { x: midX, y: midY },
          { x: right.left, y: midY },
        ]);
        await pressKey(cdp, "v", "KeyV");
        const cTop = await createCardViaToolbar(cdp, "TopLeaf");
        await dragMouse(cdp, [
          { x: cTop.left + cTop.width * 0.5, y: cTop.top + cTop.height * 0.5 },
          { x: midX, y: midY },
        ]);
        const updated = (await queryBoxes(cdp, "[data-card-id]")).find(
          (b) => Math.abs(b.left + b.width * 0.5 - midX) < 30,
        );
        if (!updated) throw new Error("Missing TopLeaf positioned over connector midpoint");
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, updated, CDP_MOD.CTRL);
        const sel = await readSelectionInfo(cdp);
        assertOk(
          sel.count === 1 && sel.box !== null && Math.abs(sel.box.width - updated.width) < 15,
          "Ctrl+Click over connector midpoint must pick top-most TopLeaf card",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T2-5",
    tier: 2,
    features: ["F8"],
    title: "Deleting deep-selected leaf updates Group cleanly and Undo restores both",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f8-del-undo-${Date.now()}`);
      try {
        const boxes = await createGroupedPair(cdp, "Del1", "Del2");
        const b0 = boxes[0];
        if (!b0) throw new Error("Missing grouped card");
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        await pressKey(cdp, "Delete", "Delete");
        await waitForCondition(async () => (await queryBoxes(cdp, "[data-card-id]")).length === 1, "Leaf deleted");
        await pressKey(cdp, "z", "KeyZ", CDP_MOD.CTRL);
        await waitForCondition(
          async () => (await queryBoxes(cdp, "[data-card-id]")).length === 2,
          "Undo restored leaf",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
