import { join } from "node:path";
import { assertZeroRestingDom, inspectViewport } from "../e2e/inspect.ts";
import { setEmulatedTheme } from "../e2e/page-ops.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import { captureAndDecode, createCardOnCanvas, findCard, openSlice5Board, stepZoomToTarget } from "./canvas-ops.ts";
import { assertRegionHasInk, assertThemeContrastShift } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F8: Slice5TestCase[] = [
  {
    id: "S5-F8-T1-1",
    tier: 1,
    features: ["F8"],
    title: "SwiftShader WebGPU boots with zero fallback dialog and draws Slug glyphs",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t1-1-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "WebGPU Slug Active" });
        const shot = join(ctx.screenshotsDir, "f8-webgpu-slug.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, card, "WebGPU Slug card pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T1-2",
    tier: 1,
    features: ["F8"],
    title: "Light and Dark emulated media switch updates GPU canvas and glyph contrast",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t1-2-${Date.now()}`, { dark: false });
      try {
        const card = await createCardOnCanvas(cdp, { text: "Theme Contrast $E=mc^2$" });
        await setEmulatedTheme(cdp, "light");
        const lightShot = await captureAndDecode(cdp, join(ctx.screenshotsDir, "f8-light.png"));
        await setEmulatedTheme(cdp, "dark");
        const darkShot = await captureAndDecode(cdp, join(ctx.screenshotsDir, "f8-dark.png"));
        ctx.savedScreenshots.push(lightShot.path, darkShot.path);
        assertThemeContrastShift({
          lightPng: lightShot.png,
          darkPng: darkShot.png,
          rect: card,
          label: "F8 light/dark",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T1-3",
    tier: 1,
    features: ["F8"],
    title: "Bold, italic, inline code, and math runs render via unified WGSL Slug shader",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t1-3-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "**Bold** *Italic* `code` $\\sum x_i$" });
        const shot = join(ctx.screenshotsDir, "f8-rich-runs.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        for (const run of card.runs) {
          if (run.right - run.left >= 6 && run.bottom - run.top >= 6) {
            assertRegionHasInk(
              png,
              { left: run.left, top: run.top, width: run.right - run.left, height: run.bottom - run.top },
              `Run ${run.kind}`,
            );
          }
        }
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T1-4",
    tier: 1,
    features: ["F8"],
    title: "Slug WGSL shader renders crisp non-blank glyphs across 25%, 100%, 400%, and 800% zoom",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f8-t1-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "ZoomQ $\\sqrt{2}$", x: 635, y: 410 });
        for (const target of [0.26, 1.0, 3.9, 7.9]) {
          await stepZoomToTarget(cdp, target);
          const cur = findCard((await inspectViewport(cdp)).cards, card.id);
          const shot = join(ctx.screenshotsDir, `f8-zoom-${Math.round(target * 100)}.png`);
          const { png } = await captureAndDecode(cdp, shot);
          ctx.savedScreenshots.push(shot);
          assertRegionHasInk(png, cur, `Zoom stop target=${target}`);
        }
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F8-T1-5",
    tier: 1,
    features: ["F8"],
    title: "All 5 font family TTF assets load cleanly over HTTP during Vite dev session",
    smoke: false,
    run: async (ctx) => {
      const samples = [
        "dm-sans-latin-wght-normal.ttf",
        "source-serif-pro-latin-400-normal.ttf",
        "ibm-plex-mono-latin-400-normal.ttf",
        "comic-relief-latin-400-normal.ttf",
        "AlloVariableFriendly.ttf",
      ];
      for (const f of samples) {
        const res = await fetch(`${ctx.webUrl}/assets/fonts/${encodeURIComponent(f)}`);
        assertEqual(res.status, 200, `Font ${f} status`);
        const buf = Buffer.from(await res.arrayBuffer());
        assertOk(buf.length > 5000, `Font ${f} truncated`);
        const magic = buf.subarray(0, 4).toString("hex");
        assertOk(magic === "00010000" || magic === "4f54544f", `Font ${f} invalid magic ${magic}`);
      }
    },
  },
];
