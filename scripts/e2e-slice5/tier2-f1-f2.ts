import { setTimeout as delay } from "node:timers/promises";
import { pressKey } from "../e2e/cdp-input.ts";
import { assertZeroRestingDom, checkCardRunsLayout, inspectViewport } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  createCardOnCanvas,
  findCard,
  openSlice5Board,
  selectRectCenter,
  tryCreateLooseTextAndExit,
} from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F1_F2: Slice5TestCase[] = [
  {
    id: "S5-F1-T2-1",
    tier: 2,
    features: ["F1"],
    title: "Whitespace-only loose text node auto-deletes on Focus-Swap exit",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t2-1-${Date.now()}`);
      try {
        await pressKey(cdp, "t", "KeyT");
        await pressKey(cdp, "v", "KeyV");
        await delay(80);
        const before = (await inspectViewport(cdp)).cards.length;
        await tryCreateLooseTextAndExit(cdp, { text: "   " });
        await delay(150);
        assertEqual((await inspectViewport(cdp)).cards.length, before, "Empty loose text must auto-delete");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T2-2",
    tier: 2,
    features: ["F1"],
    title: "Long unbroken 80-char token wraps safely in AutoHeight card without NaN bounds",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t2-2-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "W".repeat(80) });
        checkCardRunsLayout(card);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T2-3",
    tier: 2,
    features: ["F1"],
    title: "Special HTML/script characters render literally with zero DOM injection",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t2-3-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: `<img src=x onerror=alert(1)> & "ok"` });
        checkCardRunsLayout(card);
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("img[src='x']").length`),
          0,
          "XSS img injected",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T2-4",
    tier: 2,
    features: ["F1"],
    title: "Serif card heading normalizes cleanly alongside serif body runs",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t2-4-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "# Serif Heading\n\nSerif body text" });
        checkCardRunsLayout(card);
        assertOk(card.runs.length >= 2, "Expected heading + body runs");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F1-T2-5",
    tier: 2,
    features: ["F1"],
    title: "Font size step down to minimum and up keeps valid non-overlapping runs",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f1-t2-5-${Date.now()}`);
      try {
        const card = await createCardOnCanvas(cdp, { text: "Size Bounds\nSecond Line" });
        await selectRectCenter(cdp, card);
        for (let i = 0; i < 4; i++) await cdp.evalJson(`document.querySelector('[title="Smaller text"]')?.click()`);
        await delay(120);
        checkCardRunsLayout(findCard((await inspectViewport(cdp)).cards, card.id));
        for (let i = 0; i < 6; i++) await cdp.evalJson(`document.querySelector('[title="Larger text"]')?.click()`);
        await delay(120);
        const big = findCard((await inspectViewport(cdp)).cards, card.id);
        checkCardRunsLayout(big);
        assertOk(big.height >= card.height, "Card did not resize on larger font");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T2-1",
    tier: 2,
    features: ["F2"],
    title: "Unclosed brace, empty delimiters, and unknown macro all fall back safely",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t2-1-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "$\\frac{1}{2$ and $$ $$ and $\\noSuchMacro{x}$" });
        checkCardRunsLayout(c);
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T2-2",
    tier: 2,
    features: ["F2"],
    title: "Deeply nested continued fraction renders finite non-overlapping bounds",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t2-2-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "$$\\frac{1}{1+\\frac{1}{1+\\frac{1}{x}}}$$" });
        checkCardRunsLayout(c);
        assertOk(c.height > 60, "Continued fraction card too short");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T2-3",
    tier: 2,
    features: ["F2"],
    title: "Multiple inline math runs on one line do not overlap horizontally",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t2-3-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Check $a^2$ plus $b^2$ equals $c^2$" });
        checkCardRunsLayout(c);
        assertOk(c.runs.filter((r) => r.kind.includes("math")).length >= 3, "Expected 3 inline math runs");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T2-4",
    tier: 2,
    features: ["F2"],
    title: "Escaped currency dollar signs are treated as prose rather than LaTeX",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t2-4-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Cost is \\$100 and \\$200" });
        checkCardRunsLayout(c);
        assertOk(!c.runs.some((r) => r.kind === "math"), "Escaped $ triggered math mode");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T2-5",
    tier: 2,
    features: ["F2"],
    title: "Malformed LaTeX card does not break valid math sibling card",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t2-5-${Date.now()}`);
      try {
        const bad = await createCardOnCanvas(cdp, { text: "$\\sqrt{$", x: 240, y: 220 });
        const good = await createCardOnCanvas(cdp, { text: "$$\\sum_{k=1}^n k$$", x: 540, y: 220 });
        checkCardRunsLayout(bad);
        checkCardRunsLayout(good);
        assertOk(
          good.runs.some((r) => r.kind.includes("math")),
          "Valid sibling math broken",
        );
      } finally {
        await cdp.close();
      }
    },
  },
];
