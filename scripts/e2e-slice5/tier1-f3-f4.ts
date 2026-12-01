import { join } from "node:path";
import { CDP_MOD, dblClickCanvas, insertText, pressKey, queryBoxes } from "../e2e/cdp-input.ts";
import { reloadAndWaitCanvas, waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, checkCardRunsLayout, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertOk } from "../e2e/types.ts";
import {
  captureAndDecode,
  createCardOnCanvas,
  editCardTextViaDblClick,
  findCard,
  openSlice5Board,
  requireVal,
  seedStyledCardMcp,
  selectRectCenter,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import { assertGlyphHoleWinding, assertRegionHasInk, sampleRegionStats } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F3_F4: Slice5TestCase[] = [
  {
    id: "S5-F3-T1-1",
    tier: 1,
    features: ["F3"],
    title: "Double-click Focus-Swap mounts CardEditorOverlay aligned to resting GPU card bounds",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t1-1-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Focus Swap Bounds" });
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        const edBox = requireVal((await queryBoxes(cdp, "[data-card-editor]"))[0], "[data-card-editor]");
        assertOk(Math.abs(edBox.left - card.left) <= 3, `Left jump: ${edBox.left} vs ${card.left}`);
        assertOk(Math.abs(edBox.top - card.top) <= 3, `Top jump: ${edBox.top} vs ${card.top}`);
        await assertZeroRestingDom(cdp, { allowCardEditor: true });
        await pressKey(cdp, "Escape", "Escape");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T1-2",
    tier: 1,
    features: ["F3"],
    title: "First line baseline in CodeMirror editor matches resting GPU run top",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t1-2-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Baseline Alignment Check" });
        const run0 = requireVal(card.runs[0], "first run");
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-line");
        const lineBox = requireVal((await queryBoxes(cdp, "[data-card-editor] .cm-line"))[0], ".cm-line");
        assertOk(Math.abs(lineBox.top - run0.top) <= 6, `Baseline jump: ${lineBox.top} vs ${run0.top}`);
        await pressKey(cdp, "Escape", "Escape");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T1-3",
    tier: 1,
    features: ["F3"],
    title: "Focus-Swap edit commits via TextUpdate and persists across reload",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t1-3-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Initial" });
        await editCardTextViaDblClick(cdp, c, " Persisted");
        await reloadAndWaitCanvas(cdp);
        const ins = await waitForInspect(cdp, (i) => i.cards.some((k) => k.id === c.id), "reload card");
        const reloaded = findCard(ins.cards, c.id);
        assertOk(
          reloaded.runs.some((r) => r.text.includes("Persisted")),
          "Edited text lost on reload",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T1-4",
    tier: 1,
    features: ["F3"],
    title: "Enter on selected loose text opens loose Focus-Swap editor",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t1-4-${Date.now()}`);
      try {
        const loose = await createCardOnCanvas(cdp, { tool: "text", text: "LooseNote" });
        await selectRectCenter(cdp, loose);
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, '[data-card-editor][data-card-chrome="loose"]');
        await insertText(cdp, "!");
        await pressKey(cdp, "Enter", "Enter", CDP_MOD.CTRL);
        await waitForInspect(cdp, (i) => i.cards.some((c) => c.id === loose.id && !c.isEditing), "exit loose edit");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T1-5",
    tier: 1,
    features: ["F3"],
    title: "AutoHeight card grows cleanly on multi-line edit exit without clipping",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t1-5-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Line1" });
        const tall = await editCardTextViaDblClick(
          cdp,
          c,
          "\n\nLine2\n\nLine3\n\nLine4\n\nLine5\n\n$$x^2 + y^2 = z^2$$",
        );
        assertOk(tall.height > c.height + 20, `Expected height growth: ${c.height} -> ${tall.height}`);
        checkCardRunsLayout(tall);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T1-1",
    tier: 1,
    features: ["F4"],
    title: "Rust Slug extractor cubic-to-quadratic tolerance and band packing unit tests pass",
    smoke: true,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-engine", "slug");
    },
  },
  {
    id: "S5-F4-T1-2",
    tier: 1,
    features: ["F4"],
    title: "Slug winding-number shader renders O glyph ring without filling inner hole",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t1-2-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "O", x: 635, y: 410 });
        await stepZoomToTarget(cdp, 3.9);
        const r = requireVal((await inspectViewport(cdp)).cards.find((c) => c.id === card.id)?.runs[0], "zoomed O run");
        const shot = join(ctx.screenshotsDir, "f4-glyph-o.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        const w = Math.max(8, r.right - r.left);
        const h = Math.max(8, r.bottom - r.top);
        assertGlyphHoleWinding({
          png,
          ringRect: { left: r.left, top: r.top, width: w, height: h },
          holeRect: {
            left: r.left + w * 0.38,
            top: r.top + h * 0.35,
            width: Math.max(2, w * 0.24),
            height: Math.max(2, h * 0.3),
          },
          label: "Slug O winding",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T1-3",
    tier: 1,
    features: ["F4"],
    title: "Rotated card glyphs evaluate mat2x2 Slug transform accurately",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f4-t1-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "rot-c",
        x: 180,
        y: 160,
        text: "Rotated O S g",
        rotationRad: 0.35,
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const card = findCard((await inspectViewport(cdp)).cards, "rot-c");
        assertOk(card.runs.length > 0, "Seeded rotated card has no runs");
        assertOk(Math.abs(card.rotationRad - 0.35) < 0.05, "Rotation missing in __canvasInspect");
        const shot = join(ctx.screenshotsDir, "f4-rotated.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, card, "Rotated glyph pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T1-4",
    tier: 1,
    features: ["F4"],
    title: "Stretchy RaTeX delimiters and radicals render via Slug PathCommand outlines",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t1-4-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "$$\\left( \\frac{\\sqrt{x^2 + 1}}{y} \\right)$$" });
        const shot = join(ctx.screenshotsDir, "f4-stretchy.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, c, "Stretchy delimiter pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T1-5",
    tier: 1,
    features: ["F4"],
    title: "Rectilinear glyph stems produce zero horizontal ray-on-endpoint streak artifacts",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t1-5-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "H I T E L O\nH I T E L O" });
        const shot = join(ctx.screenshotsDir, "f4-stems.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, c, "Stem glyphs inside card");
        const outside = sampleRegionStats(png, { left: c.right + 16, top: c.top, width: 60, height: c.height });
        assertOk(outside.nonBgRatio < 0.05, `Horizontal streak artifact detected outside card: ${outside.nonBgRatio}`);
      } finally {
        await cdp.close();
      }
    },
  },
];
