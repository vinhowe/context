import { join } from "node:path";
import { createBoardApi } from "../e2e/clients.ts";
import { inspectViewport } from "../e2e/inspect.ts";
import { assertOk } from "../e2e/types.ts";
import {
  captureAndDecode,
  createCardOnCanvas,
  findCard,
  openSlice5Board,
  requireVal,
  seedStyledCardMcp,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import { assertGlyphHoleWinding, assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F4: Slice5TestCase[] = [
  {
    id: "S5-F4-T2-1",
    tier: 2,
    features: ["F4"],
    title: "Multi-hole glyph B preserves inner counter holes in Slug winding shader",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t2-1-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "B", x: 635, y: 410 });
        await stepZoomToTarget(cdp, 3.9);
        const r = requireVal((await inspectViewport(cdp)).cards.find((c) => c.id === card.id)?.runs[0], "B run");
        const shot = join(ctx.screenshotsDir, "f4-t2-glyph-b.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        const w = Math.max(8, r.right - r.left);
        const h = Math.max(8, r.bottom - r.top);
        assertGlyphHoleWinding({
          png,
          ringRect: { left: r.left, top: r.top, width: w, height: h },
          holeRect: {
            left: r.left + w * 0.4,
            top: r.top + h * 0.25,
            width: Math.max(2, w * 0.2),
            height: Math.max(2, h * 0.15),
          },
          label: "Slug B upper hole winding",
        });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T2-2",
    tier: 2,
    features: ["F4"],
    title: "Complex cubic-to-quadratic glyphs (@ & %) render cleanly in Slug shader",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t2-2-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "@ & % § ¶" });
        const shot = join(ctx.screenshotsDir, "f4-t2-complex.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, card, "Complex curve glyphs");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T2-3",
    tier: 2,
    features: ["F4"],
    title: "180-degree rotated card evaluates upside-down Slug glyphs without artifact",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f4-t2-3-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "rot-pi",
        x: 200,
        y: 180,
        text: "Inverted O",
        rotationRad: 3.14159,
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const card = findCard((await inspectViewport(cdp)).cards, "rot-pi");
        assertOk(card.runs.length > 0, "Upside-down card missing runs");
        const shot = join(ctx.screenshotsDir, "f4-t2-upside-down.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, card, "Upside-down Slug glyphs");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T2-4",
    tier: 2,
    features: ["F4"],
    title: "25% min zoom and 800% max zoom both render without Slug band overflow",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t2-4-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "BandScale", x: 635, y: 410 });
        const zLow = await stepZoomToTarget(cdp, 0.26);
        assertOk(zLow <= 0.26, `Expected <= 25% zoom, got ${zLow}`);
        const zHigh = await stepZoomToTarget(cdp, 7.9);
        assertOk(zHigh >= 7.9, `Expected >= 800% zoom, got ${zHigh}`);
        const hi = findCard((await inspectViewport(cdp)).cards, c.id);
        const shot = join(ctx.screenshotsDir, "f4-t2-bandscale.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, hi, "800% BandScale glyphs");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F4-T2-5",
    tier: 2,
    features: ["F4"],
    title: "Incremental append-only Slug cache handles 40+ distinct glyphs cleanly",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f4-t2-5-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, {
          text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 $\\alpha\\beta\\gamma\\delta$",
        });
        const shot = join(ctx.screenshotsDir, "f4-t2-40glyphs.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, c, "40+ glyph cache pixels");
      } finally {
        await cdp.close();
      }
    },
  },
];
