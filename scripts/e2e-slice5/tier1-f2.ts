import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { queryAriaNodes } from "../e2e/cdp-input.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, checkCardRunsLayout } from "../e2e/inspect.ts";
import { getMcpSemanticTree } from "../e2e/page-ops.ts";
import { assertOk, isString } from "../e2e/types.ts";
import { captureAndDecode, createCardOnCanvas, openSlice5Board } from "./canvas-ops.ts";
import { assertRegionHasInk } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER1_F2: Slice5TestCase[] = [
  {
    id: "S5-F2-T1-1",
    tier: 1,
    features: ["F2"],
    title: "Inline LaTeX math renders in GPU framebuffer with finite run bounds",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t1-1-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Energy $E = mc^2$ inline" });
        checkCardRunsLayout(c);
        assertOk(
          c.runs.some((r) => r.kind.includes("math")),
          "Missing inline math run",
        );
        const shotPath = join(ctx.screenshotsDir, "f2-inline-math.png");
        const { png } = await captureAndDecode(cdp, shotPath);
        ctx.savedScreenshots.push(shotPath);
        assertRegionHasInk(png, c, "Inline math card pixels");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T1-2",
    tier: 1,
    features: ["F2"],
    title: "Display quadratic formula fraction and radical render cleanly via RaTeX",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t1-2-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "$$\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$" });
        checkCardRunsLayout(c);
        const mathRuns = c.runs.filter((r) => r.kind.includes("math"));
        const mathTop = Math.min(...mathRuns.map((r) => r.top));
        const mathBottom = Math.max(...mathRuns.map((r) => r.bottom));
        assertOk(
          mathRuns.length >= 4 && mathBottom - mathTop >= 25,
          `Expected tall display math span (runs=${mathRuns.length}, span=${mathBottom - mathTop})`,
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T1-3",
    tier: 1,
    features: ["F2"],
    title: "Integral and matrix LaTeX render with finite non-overlapping bounds",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t1-3-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, {
          text: "$$\\int_0^\\infty \\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix} dx$$",
        });
        checkCardRunsLayout(c);
        assertOk(
          c.runs.some((r) => r.kind.includes("math")),
          "Missing matrix math run",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T1-4",
    tier: 1,
    features: ["F2"],
    title: "Malformed LaTeX renders safe fallback pill without panic or console error",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f2-t1-4-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Broken $\\frac{x$ math" });
        checkCardRunsLayout(c);
        assertOk(
          c.runs.some((r) => r.kind === "math_fallback"),
          "Missing math_fallback run",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F2-T1-5",
    tier: 1,
    features: ["F2"],
    title: "Semantic tree and ARIA preserve spoken_label for math cards",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f2-t1-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await createCardOnCanvas(cdp, { text: "Formula $a^2 + b^2 = c^2$" });
        await delay(150);
        const aria = await queryAriaNodes(cdp);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(
          aria.some((n) => /squared/i.test(n.label) && /equals/i.test(n.label)),
          "ARIA label missing spoken math terms (squared / equals)",
        );
        assertOk(
          tree.nodeCount >= 1 &&
            tree.nodes.some((n) => {
              const txt = isString(n.spoken_math) ? n.spoken_math : isString(n.label) ? n.label : "";
              return /squared/i.test(txt);
            }),
          "MCP semantic tree missing spoken_math",
        );
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
