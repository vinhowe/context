import { setTimeout as delay } from "node:timers/promises";
import { CDP_MOD, dragMouse, queryBoxes } from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, selectBoxCenter } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER1_3C_TRANSFORM: TestCase[] = [
  {
    id: "F9-T1-1",
    tier: 1,
    features: ["F9"],
    title: "Alt+Drag duplicates selected node on drag start and translates copy",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-altdrag-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "DupSource");
        await selectBoxCenter(cdp, c1);
        await dragMouse(
          cdp,
          [
            { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
            { x: c1.left + c1.width * 0.5 + 160, y: c1.top + c1.height * 0.5 + 60 },
          ],
          CDP_MOD.ALT,
        );
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 2, "Expected 2 cards after Alt+Drag");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T1-2",
    tier: 1,
    features: ["F9"],
    title: "Alt+Resize resizes symmetrically around node center",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-altresize-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "CenterResize");
        await selectBoxCenter(cdp, c1);
        const se = (await queryBoxes(cdp, '[data-selection-handle="se"]'))[0];
        if (!se) throw new Error("Missing SE resize handle");
        const cx0 = c1.left + c1.width * 0.5;
        const cy0 = c1.top + c1.height * 0.5;
        await dragMouse(
          cdp,
          [
            { x: se.left + se.width * 0.5, y: se.top + se.height * 0.5 },
            { x: se.left + 40, y: se.top + 30 },
          ],
          CDP_MOD.ALT,
        );
        const after = (await queryBoxes(cdp, "[data-card-id]"))[0];
        if (!after) throw new Error("Card missing after resize");
        assertOk(Math.abs(after.left + after.width * 0.5 - cx0) < 3, "Center X shifted on Alt+Resize");
        assertOk(Math.abs(after.top + after.height * 0.5 - cy0) < 3, "Center Y shifted on Alt+Resize");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T1-3",
    tier: 1,
    features: ["F9"],
    title: "Cmd/Ctrl+Drag suppresses smart snap guides",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-nosnap-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Anchor");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        const c2 = await createCardViaToolbar(cdp, "FreeDrag");
        await selectBoxCenter(cdp, c2);
        const sx = c2.left + c2.width * 0.5;
        const sy = c2.top + c2.height * 0.5;
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: sx,
          y: sy,
          button: "left",
          clickCount: 1,
          modifiers: CDP_MOD.CTRL,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: sx - 157,
          y: sy + 120,
          buttons: 1,
          modifiers: CDP_MOD.CTRL,
        });
        await delay(60);
        const guides = (await queryBoxes(cdp, "[data-snap-guide]")).length;
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: sx - 157,
          y: sy + 120,
          button: "left",
          clickCount: 1,
          modifiers: CDP_MOD.CTRL,
        });
        assertEqual(guides, 0, "Expected 0 snap guides during Ctrl+Drag");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T1-4",
    tier: 1,
    features: ["F9"],
    title: "Shift+Drag locks motion to dominant 0/90 degree axis",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-axislock-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Axis");
        await selectBoxCenter(cdp, c1);
        await dragMouse(
          cdp,
          [
            { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
            { x: c1.left + c1.width * 0.5 + 140, y: c1.top + c1.height * 0.5 + 28 },
          ],
          CDP_MOD.SHIFT,
        );
        const after = (await queryBoxes(cdp, "[data-card-id]"))[0];
        if (!after) throw new Error("Card missing");
        assertOk(Math.abs(after.top - c1.top) < 2, "Shift+Drag failed to lock Y axis");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F9-T1-5",
    tier: 1,
    features: ["F9"],
    title: "Shift+Resize locks aspect ratio and Shift+Rotate snaps to 15deg",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f9-aspect-rot-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "AspectRotate");
        await selectBoxCenter(cdp, c1);
        const se = (await queryBoxes(cdp, '[data-selection-handle="se"]'))[0];
        if (!se) throw new Error("Missing SE handle");
        await dragMouse(
          cdp,
          [
            { x: se.left + se.width * 0.5, y: se.top + se.height * 0.5 },
            { x: se.left + 80, y: se.top + 10 },
          ],
          CDP_MOD.SHIFT,
        );
        const resized = (await queryBoxes(cdp, "[data-card-id]"))[0];
        if (!resized) throw new Error("Missing resized card");
        const r0 = c1.width / c1.height;
        const r1 = resized.width / resized.height;
        assertOk(Math.abs(r1 - r0) < 0.08, `Aspect ratio drifted: ${r0.toFixed(2)} -> ${r1.toFixed(2)}`);

        const se2 = (await queryBoxes(cdp, '[data-selection-handle="se"]'))[0];
        if (!se2) throw new Error("Missing SE handle for corner rotation");
        const rotStartX = se2.left + se2.width * 0.5 + 12;
        const rotStartY = se2.top + se2.height * 0.5 + 12;
        await dragMouse(
          cdp,
          [
            { x: rotStartX, y: rotStartY },
            { x: rotStartX + 45, y: rotStartY - 85 },
          ],
          CDP_MOD.SHIFT,
        );
        const tfm = await cdp.evalJson<string>(`document.querySelector("[data-selection-box]")?.style.transform ?? ""`);
        const m = /rotate\(([-\d.]+)rad\)/.exec(tfm);
        const deg = m?.[1] ? (Number(m[1]) * 180) / Math.PI : 0;
        const mod15 = Math.abs(deg % 15);
        assertOk(Math.abs(deg) >= 14, `Expected non-zero corner rotation, got ${deg.toFixed(2)}deg`);
        assertOk(mod15 < 0.5 || Math.abs(mod15 - 15) < 0.5, `Expected 15deg snap, got ${deg.toFixed(2)}deg`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
