import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER1_3C_HIERARCHY: TestCase[] = [
  {
    id: "F10-T1-1",
    tier: 1,
    features: ["F10"],
    title: "Enter on selected Group drills into Group and selects first child",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-enter-grp-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Child1");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 150, y: c1.top + c1.height * 0.5 },
        ]);
        const c2 = await createCardViaToolbar(cdp, "Child2");
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        if (!boxes[0] || !boxes[1]) throw new Error("Expected 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await pressKey(cdp, "Enter", "Enter");
        const sel = await readSelectionInfo(cdp);
        assertOk(sel.box !== null && sel.box.width < c2.width + 20, "Enter should select child inside group");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T1-2",
    tier: 1,
    features: ["F10"],
    title: "Enter on selected Card opens Focus-Swap CardEditorOverlay",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-enter-card-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "EnterEdit");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, "[data-card-editor]");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T1-3",
    tier: 1,
    features: ["F10"],
    title: "Esc unwinds editor -> entered Group -> clears selection",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-esc-unwind-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "UnwindA");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 150, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "UnwindB");
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        if (!boxes[0] || !boxes[1]) throw new Error("Expected 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await pressKey(cdp, "Enter", "Enter");
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, "[data-card-editor]");
        await pressKey(cdp, "Escape", "Escape");
        assertEqual(
          await cdp.evalJson<boolean>(`!document.querySelector("[data-card-editor]")`),
          true,
          "1st Esc closes editor",
        );
        await pressKey(cdp, "Escape", "Escape");
        const selGrp = await readSelectionInfo(cdp);
        assertOk(selGrp.box !== null && selGrp.box.width > boxes[0].width + 40, "2nd Esc exits to Group");
        await pressKey(cdp, "Escape", "Escape");
        assertEqual((await readSelectionInfo(cdp)).count, 0, "3rd Esc clears selection");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T1-4",
    tier: 1,
    features: ["F10"],
    title: "Tab and Shift+Tab cycle siblings in order",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-tab-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Sib1");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "Sib2");
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        if (!boxes[0]) throw new Error("Missing Sib1");
        await selectBoxCenter(cdp, boxes[0]);
        const s0 = await readSelectionInfo(cdp);
        if (!s0.box) throw new Error("Missing initial selection box");
        await pressKey(cdp, "Tab", "Tab");
        const s1 = await readSelectionInfo(cdp);
        assertOk(s1.box !== null && Math.abs(s0.box.left - s1.box.left) > 30, "Tab did not advance sibling");
        await pressKey(cdp, "Tab", "Tab", CDP_MOD.SHIFT);
        const s2 = await readSelectionInfo(cdp);
        assertOk(s2.box !== null && Math.abs(s2.box.left - s0.box.left) < 5, "Shift+Tab did not return to Sib1");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T1-5",
    tier: 1,
    features: ["F10"],
    title: "Repeated Enter drills nested groups and Esc unwinds level by level",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-nested-${Date.now()}`, { width: 1024, height: 720 });
      try {
        const c1 = await createCardViaToolbar(cdp, "N1");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 200, y: c1.top + c1.height * 0.5 },
        ]);
        const c2 = await createCardViaToolbar(cdp, "N2");
        await dragMouse(cdp, [
          { x: c2.left + c2.width * 0.5, y: c2.top + c2.height * 0.5 },
          { x: c2.left + c2.width * 0.5 + 180, y: c2.top + c2.height * 0.5 },
        ]);
        const boxes = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
        if (!boxes[0] || !boxes[1]) throw new Error("Expected 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await clickAt(cdp, 40, 140);
        const c3Raw = await createCardViaToolbar(cdp, "N3");
        await dragMouse(cdp, [
          { x: c3Raw.left + c3Raw.width * 0.5, y: c3Raw.top + 30 },
          { x: c3Raw.left + c3Raw.width * 0.5, y: c3Raw.top + 170 },
        ]);
        const c3 = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => b.top - a.top)[0];
        if (!c3) throw new Error("Missing moved N3");
        await selectBoxCenter(cdp, boxes[0]);
        await clickAt(cdp, c3.left + c3.width * 0.5, c3.top + 20, CDP_MOD.SHIFT);
        await delay(80);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await pressKey(cdp, "Enter", "Enter");
        await pressKey(cdp, "Enter", "Enter");
        const leaf = await readSelectionInfo(cdp);
        assertOk(leaf.box !== null && leaf.box.width < c3.width + 20, "Two Enters did not reach leaf");
        await pressKey(cdp, "Escape", "Escape");
        const innerSel = await readSelectionInfo(cdp);
        assertOk(
          innerSel.count === 1 &&
            innerSel.box !== null &&
            innerSel.box.width > c3.width + 40 &&
            innerSel.box.height < c3.height + 60,
          "1st Esc did not exit to inner group",
        );
        await pressKey(cdp, "Escape", "Escape");
        const outerSel = await readSelectionInfo(cdp);
        assertOk(
          outerSel.count === 1 && outerSel.box !== null && outerSel.box.height > c3.height + 120,
          `2nd Esc did not exit to outer group: outerSel=${JSON.stringify(outerSel)} innerSel=${JSON.stringify(innerSel)} c3=${JSON.stringify(c3)}`,
        );
        await pressKey(cdp, "Escape", "Escape");
        assertEqual((await readSelectionInfo(cdp)).count, 0, "3rd Esc did not clear selection");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
