import { join } from "node:path";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { setEmulatedTheme } from "../e2e/page-ops.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import { captureAndDecode, createCardOnCanvas, openSlice5Board, openSlice5GuestPage } from "./canvas-ops.ts";
import { assertRegionHasInk, assertThemeContrastShift } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F8: Slice5TestCase[] = [
  {
    id: "S5-F8-T2-1",
    tier: 2,
    features: ["F8"],
    title: "Rapid light-dark-light theme oscillation settles with valid high-contrast pixels",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t2-1-${Date.now()}`, { dark: false });
      try {
        const card = await createCardOnCanvas(cdp, { text: "Oscillate" });
        await setEmulatedTheme(cdp, "dark");
        await setEmulatedTheme(cdp, "light");
        await setEmulatedTheme(cdp, "dark");
        const darkPng = (await captureAndDecode(cdp, join(ctx.screenshotsDir, "f8-t2-dark.png"))).png;
        await setEmulatedTheme(cdp, "light");
        const lightPng = (await captureAndDecode(cdp, join(ctx.screenshotsDir, "f8-t2-light.png"))).png;
        assertThemeContrastShift({ lightPng, darkPng, rect: card, label: "Theme oscillation" });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T2-2",
    tier: 2,
    features: ["F8"],
    title: "Mobile 390x844 DPR 3 viewport boots WebGPU Slug rendering without overflow",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t2-2-${Date.now()}`, {
        width: 390,
        height: 844,
        dpr: 3,
        mobile: true,
      });
      try {
        const card = await createCardOnCanvas(cdp, { text: "Mobile GPU", x: 180, y: 260 });
        assertEqual((await inspectViewport(cdp)).viewport.width, 390, "Mobile width mismatch");
        assertOk(card.width > 20, "Mobile card missing");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T2-3",
    tier: 2,
    features: ["F8"],
    title: "Guest read-only session renders Slug WebGPU canvas with zero error dialogs",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f8-t2-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const guest = await openSlice5GuestPage(ctx, boardId, { guestRole: "view" });
      try {
        await assertZeroRestingDom(guest.cdp);
        assertOk((await inspectViewport(guest.cdp)).fontGeneration > 0, "Guest fontGeneration did not settle");
      } finally {
        await guest.cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T2-4",
    tier: 2,
    features: ["F8"],
    title: "Math operator Unicode symbols render non-blank pixels via KaTeX TTFs",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t2-4-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "$$\\forall x \\in \\mathbb{R},\\; x^2 \\ge 0 \\neq -1$$" });
        const shot = join(ctx.screenshotsDir, "f8-t2-math-syms.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, c, "Math symbols pixels");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T2-5",
    tier: 2,
    features: ["F8"],
    title: "Viewport resize from 800x600 to 1440x900 updates __canvasInspect viewport cleanly",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t2-5-${Date.now()}`, { width: 800, height: 600 });
      try {
        await cdp.send("Emulation.setDeviceMetricsOverride", {
          width: 1440,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const ins = await waitForInspect(cdp, (i) => i.viewport.width >= 1400, "resized viewport");
        assertEqual(ins.viewport.width, 1440, "Resized width");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
