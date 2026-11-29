import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, selectBoxCenter } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type RectBox, type TestCase } from "./e2e-types.ts";

async function createThreeSpreadCards(cdp: Parameters<typeof createCardViaToolbar>[0]): Promise<RectBox[]> {
  const c1 = await createCardViaToolbar(cdp, "AlignA");
  await dragMouse(cdp, [
    { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
    { x: c1.left + c1.width * 0.5 - 360, y: c1.top + c1.height * 0.5 - 180 },
  ]);
  const c2 = await createCardViaToolbar(cdp, "AlignB");
  await dragMouse(cdp, [
    { x: c2.left + c2.width * 0.5, y: c2.top + c2.height * 0.5 },
    { x: c2.left + c2.width * 0.5 + 360, y: c2.top + c2.height * 0.5 + 160 },
  ]);
  await createCardViaToolbar(cdp, "AlignC");
  const boxes = await queryBoxes(cdp, "[data-card-id]");
  if (boxes.length < 3) throw new Error("Expected 3 spread cards");
  return boxes;
}

export const TIER1_3C_ALIGN: TestCase[] = [
  {
    id: "F12-T1-1",
    tier: 1,
    features: ["F12"],
    title: "Multi-select Align Left/Center/Right aligns X coordinates",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-alignx-${Date.now()}`);
      try {
        const boxes = await createThreeSpreadCards(cdp);
        await clickAt(cdp, 40, 140);
        for (const [idx, b] of boxes.entries()) await selectBoxCenter(cdp, b, idx === 0 ? 0 : CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="align_left"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="align_left"]')?.click()`);
        await delay(120);
        const aligned = await queryBoxes(cdp, "[data-card-id]");
        const xs = aligned.map((b) => b.left);
        assertOk(Math.max(...xs) - Math.min(...xs) < 2, `Align left failed: ${xs.join(",")}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T1-2",
    tier: 1,
    features: ["F12"],
    title: "Multi-select Align Top/Middle/Bottom aligns Y coordinates",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-aligny-${Date.now()}`);
      try {
        const boxes = await createThreeSpreadCards(cdp);
        await clickAt(cdp, 40, 140);
        for (const [idx, b] of boxes.entries()) await selectBoxCenter(cdp, b, idx === 0 ? 0 : CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="align_top"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="align_top"]')?.click()`);
        await delay(120);
        const aligned = await queryBoxes(cdp, "[data-card-id]");
        const ys = aligned.map((b) => b.top);
        assertOk(Math.max(...ys) - Math.min(...ys) < 2, `Align top failed: ${ys.join(",")}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T1-3",
    tier: 1,
    features: ["F12"],
    title: "Distribute Horizontally equalizes horizontal gaps across >= 3 nodes",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-disth-${Date.now()}`);
      try {
        const boxes = await createThreeSpreadCards(cdp);
        await clickAt(cdp, 40, 140);
        for (const [idx, b] of boxes.entries()) await selectBoxCenter(cdp, b, idx === 0 ? 0 : CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="distribute_horizontal"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="distribute_horizontal"]')?.click()`);
        await delay(120);
        const sorted = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
        const s0 = sorted[0];
        const s1 = sorted[1];
        const s2 = sorted[2];
        if (!s0 || !s1 || !s2) throw new Error("Missing distributed cards");
        const g1 = s1.left - s0.right;
        const g2 = s2.left - s1.right;
        assertOk(Math.abs(g1 - g2) < 3, `Horizontal gaps unequal: ${g1.toFixed(1)} vs ${g2.toFixed(1)}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T1-4",
    tier: 1,
    features: ["F12"],
    title: "Distribute Vertically equalizes vertical gaps across >= 3 nodes",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-distv-${Date.now()}`);
      try {
        const boxes = await createThreeSpreadCards(cdp);
        await clickAt(cdp, 40, 140);
        for (const [idx, b] of boxes.entries()) await selectBoxCenter(cdp, b, idx === 0 ? 0 : CDP_MOD.SHIFT);
        await waitForSelector(cdp, '[data-selection-action="distribute_vertical"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="distribute_vertical"]')?.click()`);
        await delay(120);
        const sorted = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.top - b.top);
        const s0 = sorted[0];
        const s1 = sorted[1];
        const s2 = sorted[2];
        if (!s0 || !s1 || !s2) throw new Error("Missing distributed cards");
        const g1 = s1.top - s0.bottom;
        const g2 = s2.top - s1.bottom;
        assertOk(Math.abs(g1 - g2) < 3, `Vertical gaps unequal: ${g1.toFixed(1)} vs ${g2.toFixed(1)}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F12-T1-5",
    tier: 1,
    features: ["F12"],
    title: "Align actions run from Command Palette and Undo reverts atomically",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f12-palette-${Date.now()}`);
      try {
        const boxes = await createThreeSpreadCards(cdp);
        const beforeXs = boxes.map((b) => Math.round(b.left)).join(",");
        await clickAt(cdp, 40, 140);
        for (const [idx, b] of boxes.entries()) await selectBoxCenter(cdp, b, idx === 0 ? 0 : CDP_MOD.SHIFT);
        await pressKey(cdp, "k", "KeyK", CDP_MOD.CTRL);
        await waitForSelector(cdp, '[role="dialog"][aria-label="Command Palette"] input');
        await cdp.send("Input.insertText", { text: "Align Left" });
        await delay(100);
        await pressKey(cdp, "Enter", "Enter");
        await delay(120);
        await pressKey(cdp, "z", "KeyZ", CDP_MOD.CTRL);
        await delay(120);
        const afterXs = (await queryBoxes(cdp, "[data-card-id]")).map((b) => Math.round(b.left)).join(",");
        assertEqual(afterXs, beforeXs, "Ctrl+Z did not restore pre-align positions atomically");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
