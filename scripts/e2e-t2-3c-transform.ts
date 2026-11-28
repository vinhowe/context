import { setTimeout as delay } from "node:timers/promises";
import { CDP_MOD, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, selectBoxCenter } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER2_3C_TRANSFORM: TestCase[] = [
  {
    id: "F9-T2-1",
    tier: 2,
    features: ["F9"],
    title: "Alt+Drag canceled with Escape leaves original intact with zero stray duplicate",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-altcancel-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "CancelSource");
        await selectBoxCenter(cdp, c1);
        const sx = c1.left + c1.width * 0.5;
        const sy = c1.top + c1.height * 0.5;
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: sx,
          y: sy,
          button: "left",
          clickCount: 1,
          modifiers: CDP_MOD.ALT,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: sx + 80,
          y: sy + 20,
          buttons: 1,
          modifiers: CDP_MOD.ALT,
        });
        await pressKey(cdp, "Escape", "Escape");
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: sx + 80,
          y: sy + 20,
          button: "left",
          clickCount: 1,
        });
        await delay(80);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "Canceled Alt+Drag must not leave duplicate");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T2-2",
    tier: 2,
    features: ["F9"],
    title: "Alt+Resize hitting minimum card size clamps cleanly around center without inversion",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-minclamp-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "MinClamp");
        await selectBoxCenter(cdp, c1);
        const se = (await queryBoxes(cdp, '[data-selection-handle="se"]'))[0];
        if (!se) throw new Error("Missing SE handle");
        await dragMouse(
          cdp,
          [
            { x: se.left, y: se.top },
            { x: c1.left - 200, y: c1.top - 200 },
          ],
          CDP_MOD.ALT,
        );
        const after = (await queryBoxes(cdp, "[data-card-id]"))[0];
        assertOk(after !== undefined && after.width > 20 && after.height > 20, "Inverted or collapsed card bounds");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T2-3",
    tier: 2,
    features: ["F9"],
    title: "Shift+Drag at exact 45-degree diagonal chooses deterministic axis without NaN",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-45deg-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Diag45");
        await selectBoxCenter(cdp, c1);
        const sx = c1.left + c1.width * 0.5;
        const sy = c1.top + c1.height * 0.5;
        await dragMouse(
          cdp,
          [
            { x: sx, y: sy },
            { x: sx + 100, y: sy + 100 },
          ],
          CDP_MOD.SHIFT,
        );
        const after = (await queryBoxes(cdp, "[data-card-id]"))[0];
        assertOk(
          after !== undefined &&
            Number.isFinite(after.left) &&
            (Math.abs(after.left - c1.left) < 2 || Math.abs(after.top - c1.top) < 2),
          "45deg Shift+Drag failed axis lock",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T2-4",
    tier: 2,
    features: ["F9"],
    title: "Shift+Resize on card preserves positive readable text dimensions",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-textmin-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "AutoHeight Layout Guard");
        await selectBoxCenter(cdp, c1);
        const se = (await queryBoxes(cdp, '[data-selection-handle="se"]'))[0];
        if (!se) throw new Error("Missing SE handle");
        await dragMouse(
          cdp,
          [
            { x: se.left, y: se.top },
            { x: se.left - 80, y: se.top - 40 },
          ],
          CDP_MOD.SHIFT,
        );
        const after = (await queryBoxes(cdp, "[data-card-id]"))[0];
        assertOk(after !== undefined && after.width >= 60 && after.height >= 30, "Card shrank below readable bounds");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T2-5",
    tier: 2,
    features: ["F9"],
    title: "Alt+Drag on a Group duplicates entire Group + children and Undo reverts atomically",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-grpdup-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Grp1");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "Grp2");
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        if (!boxes[0] || !boxes[1]) throw new Error("Missing 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(80);
        await dragMouse(
          cdp,
          [
            { x: boxes[0].left + 20, y: boxes[0].top + 20 },
            { x: boxes[0].left + 20, y: boxes[0].top + 220 },
          ],
          CDP_MOD.ALT,
        );
        assertEqual(
          (await queryBoxes(cdp, "[data-card-id]")).length,
          4,
          "Alt+Drag group should duplicate both children",
        );
        await pressKey(cdp, "z", "KeyZ", CDP_MOD.CTRL);
        await delay(100);
        assertEqual(
          (await queryBoxes(cdp, "[data-card-id]")).length,
          2,
          "Undo should remove duplicated group atomically",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
