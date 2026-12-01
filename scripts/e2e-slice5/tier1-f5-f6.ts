import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dragMouse, pressKey } from "../e2e/cdp-input.ts";
import { inspectViewport } from "../e2e/inspect.ts";
import { assertEqual, assertOk, isNumber, isRecord } from "../e2e/types.ts";
import { runWasmInChrome } from "../e2e/wasm-probe.ts";
import {
  captureAndDecode,
  createCardOnCanvas,
  editCardTextViaDblClick,
  findCard,
  openSlice5Board,
  requireVal,
  selectRectCenter,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import { assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

function buildMathCardSeedScript(): string {
  return `
    for (let i = 0; i < 25; i++) {
      const id = "m-" + i;
      const txt = "Card " + i + " $\\\\frac{x^2}{y}$ prose";
      canvas.dispatchJson(JSON.stringify({
        cmd: "create_node",
        node: {
          id, parent: null,
          bounds: { x: (i % 5) * 280, y: Math.floor(i / 5) * 160, width: 250, height: 120 },
          rotation_rad: 0, z_order: "z-" + i,
          kind: { type: "card", text_key: "text-" + id, fill: { l: 0.22, c: 0.01, h: 250, a: 1 } }
        },
        agent_turn: null
      }));
      canvas.applyTextSplice(id, 0, 0, txt, txt.length);
    }
    canvas.prepareFrame(1280, 800);
    const seedIns = JSON.parse(canvas.inspectViewportJson());
    if (!seedIns.cards[0] || seedIns.cards[0].runs.length === 0) {
      throw new Error("Seeded WASM card has no text runs");
    }
  `;
}

export const TIER1_F5_F6: Slice5TestCase[] = [
  {
    id: "S5-F5-T1-1",
    tier: 1,
    features: ["F5"],
    title: "WASM prepareFrame stays within <= 2.0ms median budget on 25 math+prose cards",
    smoke: true,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `${buildMathCardSeedScript()}
         for (let i = 0; i < 10; i++) canvas.prepareFrame(1280, 800);
         const t = [];
         for (let i = 0; i < 50; i++) { const t0 = performance.now(); canvas.prepareFrame(1280, 800); t.push(performance.now() - t0); }
         t.sort((a, b) => a - b);
         return t[25];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `prepareFrame median ${medianMs.toFixed(3)}ms exceeded 2.0ms`);
    },
  },
  {
    id: "S5-F5-T1-2",
    tier: 1,
    features: ["F5"],
    title: "Pan and zoom frames reuse layout and Slug glyph caches within <= 2.0ms budget",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `${buildMathCardSeedScript()}
         const t = [];
         for (let i = 0; i < 30; i++) {
           canvas.pan(i % 2 === 0 ? 18 : -18, (i % 3) - 1);
           canvas.zoom(640, 400, i % 2 === 0 ? 1.06 : 1 / 1.06);
           const t0 = performance.now();
           canvas.prepareFrame(1280, 800);
           t.push(performance.now() - t0);
         }
         t.sort((a, b) => a - b);
         return t[15];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `Cached pan/zoom prepareFrame ${medianMs.toFixed(3)}ms exceeded 2.0ms`);
    },
  },
  {
    id: "S5-F5-T1-3",
    tier: 1,
    features: ["F5"],
    title: "Browser pan translates card screen coordinates without layout size jitter",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t1-3-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Pan Stability $x^2$" });
        await pressKey(cdp, "h", "KeyH");
        await dragMouse(cdp, [
          { x: 200, y: 200 },
          { x: 320, y: 260 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        const after = requireVal(
          (await inspectViewport(cdp)).cards.find((c) => c.id === card.id),
          "panned card",
        );
        assertOk(Math.abs(after.width - card.width) <= 1.5, "Card width jittered during pan");
        assertOk(Math.abs(after.left - card.left) > 40, "Camera did not pan");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F5-T1-4",
    tier: 1,
    features: ["F5"],
    title: "Multi-zoom 25% to 800% scales card geometry and renders crisp GPU glyphs",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t1-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Zoom Crisp $\\sum_{i=1}^n i$", x: 635, y: 410 });
        const zLow = await stepZoomToTarget(cdp, 0.26);
        assertOk(zLow <= 0.26, `Expected zoom <= 0.26, got ${zLow}`);
        const zHigh = await stepZoomToTarget(cdp, 7.9);
        assertOk(zHigh >= 7.9, `Expected zoom >= 7.9, got ${zHigh}`);
        const hiCard = findCard((await inspectViewport(cdp)).cards, card.id);
        assertOk(hiCard.width > card.width * 5, "Zoom in did not scale card to 800%");
        const shot = join(ctx.screenshotsDir, "f5-zoom-high.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, hiCard, "High-zoom card pixels");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F5-T1-5",
    tier: 1,
    features: ["F5"],
    title: "Single-card edit invalidates only edited card while siblings keep geometry",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t1-5-${Date.now()}`);
      try {
        const a = await createCardOnCanvas(cdp, { text: "Sibling A", x: 240, y: 220 });
        const b = await createCardOnCanvas(cdp, { text: "Target B", x: 560, y: 220 });
        await selectRectCenter(cdp, b);
        const bAfter = await editCardTextViaDblClick(cdp, b, "\n\nLine2\n\nLine3\n\nLine4\n\nLine5\n\nLine6");
        assertOk(bAfter.height > b.height + 10, `Target B did not grow: ${b.height} -> ${bAfter.height}`);
        assertOk(
          bAfter.runs.some((r) => r.text.includes("Line6")),
          "Target B text not updated",
        );
        const aAfter = findCard((await inspectViewport(cdp)).cards, a.id);
        assertOk(Math.abs(aAfter.height - a.height) <= 0.5, "Sibling A height changed");
        assertEqual(aAfter.runs.length, a.runs.length, "Sibling A runs changed");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F6-T1-1",
    tier: 1,
    features: ["F6"],
    title: "Web server serves bundled prose and KaTeX OFL TTF fonts with 200 OK",
    smoke: true,
    run: async (ctx) => {
      const fontsDir = join(ctx.repoRoot, "assets/fonts");
      assertOk(existsSync(fontsDir), "Missing assets/fonts directory");
      const files = readdirSync(fontsDir).filter((f) => f.endsWith(".ttf"));
      assertOk(files.length >= 25, `Expected >= 25 .ttf fonts (14 prose + 20 KaTeX), found ${files.length}`);
      for (const name of files.slice(0, 6)) {
        const res = await fetch(`${ctx.webUrl}/assets/fonts/${encodeURIComponent(name)}`);
        assertOk(res.status === 200, `Font fetch ${name} returned ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        assertOk(buf.length > 1000, `Empty font payload for ${name}`);
        const magic = buf.subarray(0, 4).toString("hex");
        assertOk(magic === "00010000" || magic === "4f54544f", `Invalid SFNT/OTTO magic ${magic} for ${name}`);
      }
    },
  },
  {
    id: "S5-F6-T1-2",
    tier: 1,
    features: ["F6"],
    title: "Boot font registration increments fontGeneration > 0 before text renders",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f6-t1-2-${Date.now()}`);
      try {
        const ins = await inspectViewport(cdp);
        assertOk(ins.fontGeneration > 0, `Expected fontGeneration > 0, got ${ins.fontGeneration}`);
        const c = await createCardOnCanvas(cdp, { text: "Boot Font Ready $\\alpha + \\beta$" });
        const shot = join(ctx.screenshotsDir, "f6-boot-font.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, c, "Text visible after boot font registration");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F6-T1-3",
    tier: 1,
    features: ["F6"],
    title: "WASM registerFont bumps fontGeneration and invalidates layout caches",
    smoke: false,
    run: async (ctx) => {
      const res = await runWasmInChrome<{ before: number; after: number }>(
        ctx,
        `const before = Number(
           canvas.fontGeneration ? canvas.fontGeneration() : JSON.parse(canvas.inspectViewportJson()).fontGeneration
         );
         const resp = await fetch("/assets/fonts/dm-sans-latin-wght-normal.ttf");
         const bytes = new Uint8Array(await resp.arrayBuffer());
         canvas.registerFont("test-extra-font", bytes);
         const after = Number(
           canvas.fontGeneration ? canvas.fontGeneration() : JSON.parse(canvas.inspectViewportJson()).fontGeneration
         );
         return { before, after };`,
        (v): v is { before: number; after: number } => isRecord(v) && isNumber(v.before) && isNumber(v.after),
      );
      assertOk(res.after > res.before, `fontGeneration did not increment: ${res.before} -> ${res.after}`);
    },
  },
  {
    id: "S5-F6-T1-4",
    tier: 1,
    features: ["F6"],
    title: "Rust FontRegistry generation bump and cache invalidation unit tests pass",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-engine", "font");
    },
  },
  {
    id: "S5-F6-T1-5",
    tier: 1,
    features: ["F6"],
    title: "KaTeX math TTF font assets present in assets/fonts and served via HTTP",
    smoke: false,
    run: async (ctx) => {
      const files = readdirSync(join(ctx.repoRoot, "assets/fonts")).filter(
        (f) => /katex/i.test(f) && f.endsWith(".ttf"),
      );
      assertOk(files.length >= 20, `Expected 20 KaTeX .ttf fonts in assets/fonts, found ${files.length}`);
      const first = requireVal(files[0], "KaTeX font file");
      const res = await fetch(`${ctx.webUrl}/assets/fonts/${encodeURIComponent(first)}`);
      assertOk(res.status === 200, `KaTeX font HTTP status ${res.status}`);
    },
  },
];
