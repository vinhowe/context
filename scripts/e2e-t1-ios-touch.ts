import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { queryBoxes, rectsOverlap, twoFingerPan, twoFingerPinch } from "./e2e-cdp-input.ts";
import { queryInspectCards } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  readZoomPercent,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertOk, type TestCase } from "./e2e-types.ts";

export const TIER1_IOS_TOUCH: TestCase[] = [
  {
    id: "F14-T1-1",
    tier: 1,
    features: ["F14"],
    title: "Mobile 390x844 viewport fits compact toolbar and mobile dock without overflow",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-fit-${Date.now()}`, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        await waitForSelector(cdp, "[data-tool-dock]");
        const metrics = await cdp.evalJson<{ scrollW: number; innerW: number; scrollY: number }>(`({
          scrollW: document.documentElement.scrollWidth,
          innerW: window.innerWidth,
          scrollY: window.scrollY,
        })`);
        assertOk(metrics.scrollW <= metrics.innerW, `Horizontal overflow: ${metrics.scrollW} > ${metrics.innerW}`);
        const dock = (await queryBoxes(cdp, "[data-tool-dock]"))[0];
        assertOk(
          dock !== undefined && dock.left >= 0 && dock.right <= 390 && dock.bottom <= 844,
          "Mobile dock clipped",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T1-2",
    tier: 1,
    features: ["F14"],
    title: "Two-finger touch pan moves camera 1:1 with touch delta",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-pan-${Date.now()}`, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        const before = await createCardViaToolbar(cdp, "Touch Pan Card");
        await twoFingerPan(cdp, 80, 60);
        await delay(120);
        const after = (await queryInspectCards(cdp))[0];
        if (!after) throw new Error("Card missing after 2-finger pan");
        const dx = after.left - before.left;
        const dy = after.top - before.top;
        assertOk(Math.abs(dx - 80) < 18 && Math.abs(dy - 60) < 18, `Expected ~(80,60) pan delta, got (${dx},${dy})`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T1-3",
    tier: 1,
    features: ["F14"],
    title: "Two-finger pinch zooms camera proportionally",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-pinch-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        await createCardViaToolbar(cdp, "Pinch Card");
        const z0 = await readZoomPercent(cdp);
        await twoFingerPinch(cdp, 195, 420, { start: 50, end: 100 });
        await delay(120);
        const z1 = await readZoomPercent(cdp);
        assertOk(z1 > z0 * 1.4, `Expected pinch zoom increase from ${z0}%, got ${z1}%`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T1-4",
    tier: 1,
    features: ["F14"],
    title: "Simultaneous 2-finger pan and pinch updates zoom and card position smoothly",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-panpinch-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        const before = await createCardViaToolbar(cdp, "Anchor Card");
        const z0 = await readZoomPercent(cdp);
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [
            { id: 1, x: 145, y: 400, radiusX: 8, radiusY: 8, force: 1 },
            { id: 2, x: 245, y: 400, radiusX: 8, radiusY: 8, force: 1 },
          ],
        });
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [
            { id: 1, x: 145, y: 440, radiusX: 8, radiusY: 8, force: 1 },
            { id: 2, x: 295, y: 440, radiusX: 8, radiusY: 8, force: 1 },
          ],
        });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await delay(120);
        const z1 = await readZoomPercent(cdp);
        const after = (await queryInspectCards(cdp))[0];
        assertOk(z1 > z0, `Expected zoom increase during pan+pinch (${z0} -> ${z1})`);
        assertOk(after !== undefined && after.top !== before.top, "Expected card Y shift during pan+pinch");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T1-5",
    tier: 1,
    features: ["F14"],
    title: "Selecting a Card on 390x844 positions SelectionBar cleanly above mobile dock",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-selbar-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        const card = await createCardViaToolbar(cdp, "Mobile Selection");
        await selectBoxCenter(cdp, card);
        await waitForSelector(cdp, "[data-selection-bar]");
        const bar = (await queryBoxes(cdp, "[data-selection-bar]"))[0];
        const dock = (await queryBoxes(cdp, "[data-tool-dock]"))[0];
        if (!bar || !dock) throw new Error("Missing SelectionBar or mobile dock");
        assertOk(
          !rectsOverlap(bar, dock, 0),
          `SelectionBar overlaps mobile dock: bar.bottom=${bar.bottom}, dock.top=${dock.top}`,
        );
        assertOk(bar.left >= 0 && bar.right <= 390, "SelectionBar overflows 390px viewport");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
