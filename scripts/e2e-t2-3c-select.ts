import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dispatchTouch, dragMouse, pressKey } from "./e2e-cdp-input.ts";
import { queryInspectCards } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";
import { assertModsContract, runWasmInChrome } from "./e2e-wasm-probe.ts";

export const TIER2_3C_SELECT: TestCase[] = [
  {
    id: "F7-T2-1",
    tier: 2,
    features: ["F7"],
    title: "Window blur mid-drag resets active pointer and modifiers cleanly",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-blur-${Date.now()}`);
      try {
        const card = await createCardViaToolbar(cdp, "BlurTest");
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: card.left + card.width * 0.5,
          y: card.top + card.height * 0.5,
          button: "left",
          clickCount: 1,
          modifiers: CDP_MOD.SHIFT,
        });
        await cdp.evalJson(`window.dispatchEvent(new Event("blur"))`);
        await delay(80);
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: card.left + card.width * 0.5,
          y: card.top + card.height * 0.5,
          button: "left",
          clickCount: 1,
        });
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T2-2",
    tier: 2,
    features: ["F7"],
    title: "Right mouse button does not trigger pointerDownUnified drag selection",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-rclick-${Date.now()}`);
      try {
        await createCardViaToolbar(cdp, "RightClick");
        await clickAt(cdp, 40, 140);
        assertEqual((await readSelectionInfo(cdp)).count, 0, "Pre-right-drag selection must be empty");
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 30,
          y: 30,
          button: "right",
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 500, y: 500, buttons: 2 });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 500,
          y: 500,
          button: "right",
          clickCount: 1,
        });
        assertEqual((await readSelectionInfo(cdp)).count, 0, "Right-drag must not select");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T2-3",
    tier: 2,
    features: ["F7"],
    title: "Middle-mouse drag pans camera regardless of modifier keys",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-midpan-${Date.now()}`);
      try {
        const before = await createCardViaToolbar(cdp, "MiddlePan");
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: 400,
          y: 300,
          button: "middle",
          clickCount: 1,
          modifiers: CDP_MOD.SHIFT,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: 520,
          y: 360,
          buttons: 4,
          modifiers: CDP_MOD.SHIFT,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: 520,
          y: 360,
          button: "middle",
          clickCount: 1,
        });
        await delay(100);
        const after = (await queryInspectCards(cdp))[0];
        assertOk(after !== undefined && after.left > before.left + 80, "Middle-mouse drag failed to pan");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F7-T2-4",
    tier: 2,
    features: ["F7"],
    title: "Out-of-range mods bits in WASM boundary do not panic",
    smoke: false,
    run: async (ctx) => {
      assertModsContract(ctx.repoRoot);
      const count = await runWasmInChrome<number>(
        ctx,
        `canvas.pointerDownUnified(100, 100, 1, 0.5, 255, false);
         canvas.pointerMoveUnifiedBatch(new Float64Array([120, 120, 2, 0.5]), 255);
         canvas.pointerUpUnified(120, 120, 3, 0.5);
         return canvas.nodeCount();`,
      );
      assertOk(count >= 0, "Expected valid nodeCount after out-of-range mods bits");
    },
  },
  {
    id: "F7-T2-5",
    tier: 2,
    features: ["F7"],
    title: "Touch pointer after Shift key never leaks sticky modifier into touch tap",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f7-touchmods-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        const cA = await createCardViaToolbar(cdp, "TouchA");
        await dragMouse(cdp, [
          { x: cA.left + cA.width * 0.5, y: cA.top + cA.height * 0.5 },
          { x: cA.left + cA.width * 0.5 - 160, y: cA.top + cA.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "TouchB");
        const boxes = (await queryInspectCards(cdp)).sort((a, b) => a.left - b.left);
        const b0 = boxes[0];
        const b1 = boxes[1];
        if (!b0 || !b1) throw new Error("Missing TouchA/TouchB");
        await selectBoxCenter(cdp, b0);
        assertEqual((await readSelectionInfo(cdp)).count, 1, "TouchA must be selected initially");
        await pressKey(cdp, "Shift", "ShiftLeft", CDP_MOD.SHIFT);
        await dispatchTouch(cdp, "touchStart", [{ id: 1, x: b1.left + b1.width * 0.5, y: b1.top + b1.height * 0.5 }]);
        await dispatchTouch(cdp, "touchEnd", []);
        await waitForCondition(async () => {
          const sel = await readSelectionInfo(cdp);
          return sel.count === 1 && sel.box !== null && Math.abs(sel.box.left - b1.left) < 25;
        }, "Touch tap after Shift selects only TouchB without sticky multi-select");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
