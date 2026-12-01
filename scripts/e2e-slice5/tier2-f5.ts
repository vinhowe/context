import { dragMouse, pressKey } from "../e2e/cdp-input.ts";
import { inspectViewport } from "../e2e/inspect.ts";
import { assertOk, isNumber } from "../e2e/types.ts";
import { runWasmInChrome } from "../e2e/wasm-probe.ts";
import { createCardOnCanvas, editCardTextViaDblClick, openSlice5Board, zoomByKey } from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

function buildWorstCaseSeed(): string {
  return `
    for (let i = 0; i < 50; i++) {
      const id = "wc-" + i;
      const txt = "# Card " + i + "\\n$\\\\frac{a}{b} + \\\\sqrt{c}$ prose";
      canvas.dispatchJson(JSON.stringify({
        cmd: "create_node",
        node: {
          id, parent: null,
          bounds: { x: (i % 10) * 260, y: Math.floor(i / 10) * 160, width: 240, height: 130 },
          rotation_rad: (i % 3) * 0.1, z_order: "z-" + i,
          kind: { type: "card", text_key: "text-" + id, fill: { l: 0.22, c: 0.01, h: 250, a: 1 } }
        },
        agent_turn: null
      }));
      canvas.applyTextSplice(id, 0, 0, txt, txt.length);
    }
    canvas.prepareFrame(1440, 900);
    const seedIns = JSON.parse(canvas.inspectViewportJson());
    if (!seedIns.cards[0] || seedIns.cards[0].runs.length === 0) {
      throw new Error("Worst-case WASM seed has no runs");
    }
  `;
}

export const TIER2_F5: Slice5TestCase[] = [
  {
    id: "S5-F5-T2-1",
    tier: 2,
    features: ["F5"],
    title: "50-card rotated math+prose worst-case frame stays within <= 2.0ms median",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `${buildWorstCaseSeed()}
         for (let i = 0; i < 8; i++) canvas.prepareFrame(1440, 900);
         const t = [];
         for (let i = 0; i < 40; i++) { const s = performance.now(); canvas.prepareFrame(1440, 900); t.push(performance.now() - s); }
         t.sort((a, b) => a - b);
         return t[20];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `Worst-case prepareFrame ${medianMs.toFixed(3)}ms exceeded 2.0ms`);
    },
  },
  {
    id: "S5-F5-T2-2",
    tier: 2,
    features: ["F5"],
    title: "Repeated pan/zoom cache oscillation does not thrash prepareFrame",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `${buildWorstCaseSeed()}
         const t = [];
         for (let i = 0; i < 40; i++) {
           canvas.pan((i % 2 === 0 ? 1 : -1) * 35, ((i % 3) - 1) * 20);
           canvas.zoom(640, 400, i % 2 === 0 ? 1.15 : 1 / 1.15);
           const s = performance.now();
           canvas.prepareFrame(1280, 800);
           t.push(performance.now() - s);
         }
         t.sort((a, b) => a - b);
         return t[20];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `Oscillating prepareFrame ${medianMs.toFixed(3)}ms exceeded 2.0ms`);
    },
  },
  {
    id: "S5-F5-T2-3",
    tier: 2,
    features: ["F5"],
    title: "Extreme zoom-out produces finite positive bounds without NaN",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t2-3-${Date.now()}`);
      try {
        await createCardOnCanvas(cdp, { text: "TinyZoom" });
        await zoomByKey(cdp, "out", 10);
        const ins = await inspectViewport(cdp);
        assertOk(ins.camera.zoom > 0 && Number.isFinite(ins.camera.zoom), "Zoom underflowed");
        assertOk(
          ins.cards.every((c) => Number.isFinite(c.width) && c.width > 0),
          "Invalid tiny card dims",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F5-T2-4",
    tier: 2,
    features: ["F5"],
    title: "Panning cards off-screen keeps engine stable with zero console errors",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t2-4-${Date.now()}`);
      try {
        await createCardOnCanvas(cdp, { text: "CullMe" });
        await pressKey(cdp, "h", "KeyH");
        await dragMouse(cdp, [
          { x: 100, y: 100 },
          { x: 900, y: 650 },
        ]);
        await dragMouse(cdp, [
          { x: 100, y: 100 },
          { x: 900, y: 650 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        assertOk(Number.isFinite((await inspectViewport(cdp)).camera.x), "Camera NaN after far pan");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F5-T2-5",
    tier: 2,
    features: ["F5"],
    title: "Rapid sequential text edits update card bounds without stale cache hits",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f5-t2-5-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "A" });
        const e1 = await editCardTextViaDblClick(cdp, c, "\n\nB\n\nC\n\nD\n\nE\n\nF");
        assertOk(e1.height > c.height + 10, `First sequential edit did not grow height: ${c.height} -> ${e1.height}`);
        const e2 = await editCardTextViaDblClick(cdp, e1, "\n\nG\n\nH");
        assertOk(e2.height > e1.height + 10, `Second sequential edit stale cache: ${e1.height} -> ${e2.height}`);
        assertOk(
          e2.runs.some((r) => r.text.includes("G")),
          "Sequential edit text lost",
        );
      } finally {
        await cdp.close();
      }
    },
  },
];
