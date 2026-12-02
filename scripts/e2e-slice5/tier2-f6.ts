import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createBoardApi } from "../e2e/clients.ts";
import { inspectViewport } from "../e2e/inspect.ts";
import { assertEqual, assertOk, isNumber, isRecord } from "../e2e/types.ts";
import { runWasmInChrome } from "../e2e/wasm-probe.ts";
import { createCardOnCanvas, findCard, openSlice5Board, seedStyledCardMcp } from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F6: Slice5TestCase[] = [
  {
    id: "S5-F6-T2-1",
    tier: 2,
    features: ["F6"],
    title: "Missing font request never delivers valid TTF while valid fonts load cleanly",
    smoke: false,
    run: async (ctx) => {
      const missingRes = await fetch(`${ctx.webUrl}/assets/fonts/nonexistent-font-999.ttf`);
      if (missingRes.status === 200) {
        const magic = Buffer.from(await missingRes.arrayBuffer())
          .subarray(0, 4)
          .toString("hex");
        assertOk(magic !== "00010000" && magic !== "4f54544f", "Missing font URL unexpectedly returned TTF bytes");
      } else {
        assertEqual(missingRes.status, 404, "Expected 404 for missing font URL");
      }
      const validRes = await fetch(`${ctx.webUrl}/assets/fonts/dm-sans-latin-wght-normal.ttf`);
      assertEqual(validRes.status, 200, "Valid font fetch failed");
      const validMagic = Buffer.from(await validRes.arrayBuffer())
        .subarray(0, 4)
        .toString("hex");
      assertOk(validMagic === "00010000" || validMagic === "4f54544f", `Invalid font magic ${validMagic}`);
      const cdp = await openSlice5Board(ctx, `s5-f6-t2-1-${Date.now()}`);
      try {
        assertOk((await inspectViewport(cdp)).fontGeneration > 0, "Font generation failed");
        const c = await createCardOnCanvas(cdp, { text: "FontStillWorks" });
        assertOk(c.runs.length > 0, "Card runs failed after missing font check");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F6-T2-2",
    tier: 2,
    features: ["F6"],
    title: "Re-registering identical font bytes does not thrash fontGeneration",
    smoke: false,
    run: async (ctx) => {
      const res = await runWasmInChrome<{ g1: number; g2: number }>(
        ctx,
        `const resp = await fetch("/assets/fonts/dm-sans-latin-wght-normal.ttf");
         const bytes = new Uint8Array(await resp.arrayBuffer());
         canvas.registerFont("dup-font", bytes);
         const g1 = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         canvas.registerFont("dup-font", bytes);
         const g2 = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         return { g1, g2 };`,
        (v): v is { g1: number; g2: number } => isRecord(v) && isNumber(v.g1) && isNumber(v.g2),
      );
      assertEqual(res.g2, res.g1, "Duplicate registerFont thrashed fontGeneration");
    },
  },
  {
    id: "S5-F6-T2-3",
    tier: 2,
    features: ["F6"],
    title: "Registering distinct font bytes bumps fontGeneration and re-shapes cleanly",
    smoke: false,
    run: async (ctx) => {
      const res = await runWasmInChrome<{ g1: number; g2: number }>(
        ctx,
        `const r1 = await fetch("/assets/fonts/dm-sans-latin-wght-normal.ttf");
         canvas.registerFont("swappable", new Uint8Array(await r1.arrayBuffer()));
         const g1 = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         const r2 = await fetch("/assets/fonts/ibm-plex-mono-latin-400-normal.ttf");
         canvas.registerFont("swappable", new Uint8Array(await r2.arrayBuffer()));
         const g2 = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         return { g1, g2 };`,
        (v): v is { g1: number; g2: number } => isRecord(v) && isNumber(v.g1) && isNumber(v.g2),
      );
      assertOk(res.g2 > res.g1, `Expected fontGeneration bump: ${res.g1} -> ${res.g2}`);
    },
  },
  {
    id: "S5-F6-T2-4",
    tier: 2,
    features: ["F6"],
    title: "Pre-seeded math card settles cleanly after async boot font registration",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f6-t2-4-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "pre-m",
        x: 180,
        y: 180,
        text: "$$\\int_0^1 x^2 dx$$",
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await inspectViewport(cdp);
        const card = findCard(ins.cards, "pre-m");
        assertOk(ins.fontGeneration > 0, "Font generation did not settle");
        assertOk(
          card.runs.some((r) => r.kind.includes("math")),
          "Pre-seeded math card missing math runs",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F6-T2-5",
    tier: 2,
    features: ["F6"],
    title: "All bundled TTF files in assets/fonts have valid SFNT/OTTO magic headers",
    smoke: false,
    run: () => {
      const dir = join(process.cwd(), "assets/fonts");
      assertOk(existsSync(dir), "Missing assets/fonts");
      const ttfs = readdirSync(dir).filter((f) => f.endsWith(".ttf"));
      assertOk(ttfs.length >= 20, `Expected >= 20 TTFs, got ${ttfs.length}`);
      for (const f of ttfs) {
        const tag = readFileSync(join(dir, f)).subarray(0, 4).toString("hex");
        assertOk(tag === "00010000" || tag === "4f54544f", `Invalid TTF magic ${tag} in ${f}`);
      }
      return Promise.resolve();
    },
  },
];
