import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey, queryBoxes, RUST_MOD, rustModsToCdp } from "./e2e-cdp-input.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

async function createGroupedPair(ctx: Parameters<TestCase["run"]>[0], boardId: string) {
  const cdp = await openBoardPage(ctx, boardId);
  const c1 = await createCardViaToolbar(cdp, "Group Leaf One");
  await pressKey(cdp, "v", "KeyV");
  await dragMouse(cdp, [
    { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
    { x: c1.left + c1.width * 0.5 - 200, y: c1.top + c1.height * 0.5 },
  ]);
  const c2 = await createCardViaToolbar(cdp, "Group Leaf Two");
  await dragMouse(cdp, [
    { x: c2.left + c2.width * 0.5, y: c2.top + c2.height * 0.5 },
    { x: c2.left + c2.width * 0.5 + 180, y: c2.top + c2.height * 0.5 },
  ]);
  const boxes = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
  const b0 = boxes[0];
  const b1 = boxes[1];
  if (!b0 || !b1) throw new Error("Expected 2 cards to group");
  await selectBoxCenter(cdp, b0);
  await selectBoxCenter(cdp, b1, CDP_MOD.SHIFT);
  await waitForSelector(cdp, '[data-selection-action="group"]');
  await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
  await waitForSelector(cdp, '[data-selection-action="ungroup"]');
  await delay(100);
  return { cdp, b0, b1 };
}

export const TIER1_3C_SELECT: TestCase[] = [
  {
    id: "F7-T1-1",
    tier: 1,
    features: ["F7"],
    title: "Shift+Click (MOD_SHIFT=2) toggles additive multi-selection",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-shift-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Card A");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 200, y: c1.top + c1.height * 0.5 },
        ]);
        const c2 = await createCardViaToolbar(cdp, "Card B");
        await dragMouse(cdp, [
          { x: c2.left + c2.width * 0.5, y: c2.top + c2.height * 0.5 },
          { x: c2.left + c2.width * 0.5 + 180, y: c2.top + c2.height * 0.5 },
        ]);
        const boxes = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
        const b0 = boxes[0];
        const b1 = boxes[1];
        if (!b0 || !b1) throw new Error("Expected 2 cards");
        await selectBoxCenter(cdp, b0);
        await selectBoxCenter(cdp, b1, rustModsToCdp(RUST_MOD.SHIFT));
        const sel = await readSelectionInfo(cdp);
        assertEqual(sel.count, 2, "Shift+Click additive selection count");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T1-2",
    tier: 1,
    features: ["F7"],
    title: "Ctrl/Cmd+Click (MOD_PRIMARY=1) propagates through pointerDownUnified",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0 } = await createGroupedPair(ctx, `f7-primary-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0, rustModsToCdp(RUST_MOD.PRIMARY));
        const sel = await readSelectionInfo(cdp);
        assertOk(sel.box !== null && sel.box.width < b0.width + 20, "MOD_PRIMARY did not deep-select leaf card");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T1-3",
    tier: 1,
    features: ["F7"],
    title: "Alt+Drag (MOD_ALT=4) propagates through down and move to duplicate",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-alt-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Alt Clone");
        await selectBoxCenter(cdp, c1);
        await dragMouse(
          cdp,
          [
            { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
            { x: c1.left + c1.width * 0.5 + 180, y: c1.top + c1.height * 0.5 + 40 },
          ],
          rustModsToCdp(RUST_MOD.ALT),
        );
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 2, "Alt+Drag did not duplicate card");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T1-4",
    tier: 1,
    features: ["F7"],
    title: "Combined chord MOD_PRIMARY|MOD_SHIFT propagates accurately",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0, b1 } = await createGroupedPair(ctx, `f7-chord-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        const chord = rustModsToCdp(RUST_MOD.PRIMARY | RUST_MOD.SHIFT);
        await selectBoxCenter(cdp, b0, rustModsToCdp(RUST_MOD.PRIMARY));
        await selectBoxCenter(cdp, b1, chord);
        const sel = await readSelectionInfo(cdp);
        assertEqual(sel.count, 2, "Cmd+Shift+Click should select both grouped leaves");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T1-5",
    tier: 1,
    features: ["F7"],
    title: "Shift pressed mid-drag updates constraint dynamically without release",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-middrag-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "MidDrag");
        const sx = c1.left + c1.width * 0.5;
        const sy = c1.top + c1.height * 0.5;
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: sx,
          y: sy,
          button: "left",
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: sx + 100, y: sy + 30, buttons: 1 });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: sx + 140,
          y: sy + 35,
          buttons: 1,
          modifiers: CDP_MOD.SHIFT,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: sx + 140,
          y: sy + 35,
          button: "left",
          clickCount: 1,
          modifiers: CDP_MOD.SHIFT,
        });
        await delay(100);
        const moved = (await queryBoxes(cdp, "[data-card-id]"))[0];
        assertOk(moved !== undefined && Math.abs(moved.top - c1.top) < 3, "Mid-drag Shift should lock Y axis");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T1-1",
    tier: 1,
    features: ["F8"],
    title: "Normal click on grouped card selects outer Group",
    smoke: true,
    run: async (ctx) => {
      const { cdp, b0 } = await createGroupedPair(ctx, `f8-outer-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0);
        const sel = await readSelectionInfo(cdp);
        assertEqual(sel.count, 1, "Group selection count");
        assertOk(sel.box !== null && sel.box.width > b0.width + 40, "Outer group box should span both cards");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T1-2",
    tier: 1,
    features: ["F8"],
    title: "Cmd/Ctrl+Click deep-selects leaf inside Group directly",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0 } = await createGroupedPair(ctx, `f8-leaf-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        const sel = await readSelectionInfo(cdp);
        assertEqual(sel.count, 1, "Deep-select leaf count");
        assertOk(sel.box !== null && Math.abs(sel.box.width - b0.width) < 12, "Selection box should match leaf width");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T1-3",
    tier: 1,
    features: ["F8"],
    title: "Cmd/Ctrl+Click penetrates nested groups to innermost leaf",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0 } = await createGroupedPair(ctx, `f8-nested-${Date.now()}`);
      try {
        const outerCard = await createCardViaToolbar(cdp, "Outer");
        await selectBoxCenter(cdp, b0);
        await selectBoxCenter(cdp, outerCard, CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(100);
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        const sel = await readSelectionInfo(cdp);
        assertOk(sel.box !== null && Math.abs(sel.box.width - b0.width) < 12, "Nested deep-select did not hit leaf");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T1-4",
    tier: 1,
    features: ["F8"],
    title: "Cmd/Ctrl+Shift+Click toggles leaf inside group in selection",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0, b1 } = await createGroupedPair(ctx, `f8-toggle-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        await selectBoxCenter(cdp, b1, CDP_MOD.CTRL | CDP_MOD.SHIFT);
        assertEqual((await readSelectionInfo(cdp)).count, 2, "Should add second leaf");
        await selectBoxCenter(cdp, b1, CDP_MOD.CTRL | CDP_MOD.SHIFT);
        assertEqual((await readSelectionInfo(cdp)).count, 1, "Should remove second leaf");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F8-T1-5",
    tier: 1,
    features: ["F8"],
    title: "Deep-selected leaf font/move preserves Group membership",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b0 } = await createGroupedPair(ctx, `f8-keepgroup-${Date.now()}`);
      try {
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0, CDP_MOD.CTRL);
        await cdp.evalJson(`document.querySelector('[data-font-choice="mono"]')?.click()`);
        await delay(100);
        await clickAt(cdp, 40, 140);
        await selectBoxCenter(cdp, b0);
        const sel = await readSelectionInfo(cdp);
        assertOk(sel.box !== null && sel.box.width > b0.width + 40, "Group membership broken after deep-select edit");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
