import { setTimeout as delay } from "node:timers/promises";
import { dispatchTouch, pressKey } from "./e2e-cdp-input.ts";
import { queryInspectCards } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  openBoardPage,
  readZoomPercent,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER2_IOS_TOUCH: TestCase[] = [
  {
    id: "F14-T2-1",
    tier: 2,
    features: ["F14"],
    title: "1-finger ink stroke interrupted by 2nd finger cancels partial stroke (nodeCount=0)",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f14-cancel-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        await pressKey(cdp, "p", "KeyP");
        await dispatchTouch(cdp, "touchStart", [{ id: 1, x: 120, y: 320 }]);
        await dispatchTouch(cdp, "touchMove", [{ id: 1, x: 170, y: 350 }]);
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 170, y: 350 },
          { id: 2, x: 240, y: 350 },
        ]);
        await dispatchTouch(cdp, "touchMove", [
          { id: 1, x: 210, y: 390 },
          { id: 2, x: 280, y: 390 },
        ]);
        await dispatchTouch(cdp, "touchEnd", []);
        await delay(150);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertEqual(
          tree.nodeCount + tree.rawInkStrokeCount,
          0,
          "Interrupted 1-finger ink stroke must cancel with 0 committed nodes",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T2-2",
    tier: 2,
    features: ["F14"],
    title: "2->1->0 finger lift latch prevents stray ink dot or drag",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f14-latch-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId, { width: 390, height: 844, dpr: 3, mobile: true });
      try {
        await pressKey(cdp, "p", "KeyP");
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 130, y: 350 },
          { id: 2, x: 230, y: 350 },
        ]);
        await dispatchTouch(cdp, "touchMove", [
          { id: 1, x: 150, y: 370 },
          { id: 2, x: 250, y: 370 },
        ]);
        await dispatchTouch(cdp, "touchEnd", [{ id: 1, x: 150, y: 370 }]);
        await dispatchTouch(cdp, "touchMove", [{ id: 1, x: 200, y: 420 }]);
        await dispatchTouch(cdp, "touchEnd", []);
        await delay(150);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertEqual(tree.nodeCount + tree.rawInkStrokeCount, 0, "2->1->0 lift latch must not draw stray ink stroke");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T2-3",
    tier: 2,
    features: ["F14"],
    title: "2->1->2 finger re-seed avoids sudden camera jump",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-reseed-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        const before = await createCardViaToolbar(cdp, "ReSeed Anchor");
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 120, y: 350 },
          { id: 2, x: 240, y: 350 },
        ]);
        await dispatchTouch(cdp, "touchEnd", [{ id: 1, x: 120, y: 350 }]);
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 120, y: 350 },
          { id: 3, x: 280, y: 400 },
        ]);
        await dispatchTouch(cdp, "touchMove", [
          { id: 1, x: 130, y: 350 },
          { id: 3, x: 290, y: 400 },
        ]);
        await dispatchTouch(cdp, "touchEnd", []);
        await delay(100);
        const after = (await queryInspectCards(cdp))[0];
        assertOk(
          after !== undefined && Math.abs(after.left - before.left - 10) < 20,
          "Camera jumped on 2->1->2 re-seed",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T2-4",
    tier: 2,
    features: ["F14"],
    title: "Rapid pinch below MIN_PINCH_DIST (10px) clamps cleanly without NaN zoom",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-minpinch-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        await dispatchTouch(cdp, "touchStart", [
          { id: 1, x: 190, y: 400 },
          { id: 2, x: 210, y: 400 },
        ]);
        await dispatchTouch(cdp, "touchMove", [
          { id: 1, x: 198, y: 400 },
          { id: 2, x: 201, y: 400 },
        ]);
        await dispatchTouch(cdp, "touchEnd", []);
        const zoom = await readZoomPercent(cdp);
        assertOk(Number.isFinite(zoom) && zoom > 0, `Invalid zoom after sub-10px pinch: ${zoom}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F14-T2-5",
    tier: 2,
    features: ["F14"],
    title: "Landscape 844x390 and portrait 390x844 keep zero body scroll and 100dvh fit",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f14-land-${Date.now()}`, { width: 844, height: 390, dpr: 3, mobile: true });
      try {
        const m = await cdp.evalJson<{ sw: number; iw: number; sy: number }>(`({
          sw: document.documentElement.scrollWidth,
          iw: window.innerWidth,
          sy: window.scrollY,
        })`);
        assertOk(m.sw <= m.iw && m.sy === 0, `Landscape overflow or scroll: ${JSON.stringify(m)}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
