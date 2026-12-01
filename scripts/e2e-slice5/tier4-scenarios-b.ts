import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dblClickCanvas, pressKey, queryBoxes } from "../e2e/cdp-input.ts";
import { reloadAndWaitCanvas, waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, checkCardRunsLayout, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { setEmulatedTheme } from "../e2e/page-ops.ts";
import { assertEqual, assertOk, isNumber } from "../e2e/types.ts";
import { runWasmInChrome } from "../e2e/wasm-probe.ts";
import {
  captureAndDecode,
  clickFontChoice,
  createCardOnCanvas,
  findCard,
  openSlice5Board,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import {
  fetchBlobApi,
  makeCorruptPayload,
  makeMediaNode,
  makeSolidPng,
  makeValidPdf,
  sha256Hex,
  uploadBlobApi,
  uploadBlobOk,
} from "./media-fixtures.ts";
import {
  assertRegionHasInk,
  assertThemeContrastShift,
  assertZOrderColorDominant,
  computeRegionSharpness,
} from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

async function seedFaultBoard(ownerUrl: string, boardId: string): Promise<void> {
  await createBoardApi(ownerUrl, { id: boardId, title: boardId });
  const badBytes = makeCorruptPayload("png");
  const upBad = await uploadBlobApi(ownerUrl, badBytes, "image/png");
  const upGood = await uploadBlobOk(ownerUrl, makeSolidPng(24, 24, [40, 200, 90, 255]), "image/png");
  await seedNodeMcp(
    ownerUrl,
    boardId,
    makeMediaNode("s7-miss", { x: 60, y: 120, sha256: "f".repeat(64), kind: "image" }),
  );
  await seedNodeMcp(
    ownerUrl,
    boardId,
    makeMediaNode("s7-corrupt", { x: 330, y: 120, sha256: upBad.sha256 ?? sha256Hex(badBytes), kind: "image" }),
  );
  await seedNodeMcp(
    ownerUrl,
    boardId,
    makeMediaNode("s7-good", { x: 600, y: 120, sha256: upGood.sha256, kind: "image" }),
  );
}

export const TIER4_SCENARIOS_B: Slice5TestCase[] = [
  {
    id: "S5-S5",
    tier: 4,
    features: ["F1", "F2", "F3", "F6", "F8"],
    title: "Typography 5-Voice Switching, CJK, Math & Async Font Settlement",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-s5-${Date.now()}`, { dark: false });
      try {
        const card = await createCardOnCanvas(cdp, { text: "日本語 5-Voice $\\sum_{k=1}^n k^2$" });
        for (const v of ["sans", "serif", "mono", "sketch", "rounded"] as const) {
          await selectRectCenter(cdp, card);
          await clickFontChoice(cdp, v);
        }
        await reloadAndWaitCanvas(cdp);
        const ins = await waitForInspect(
          cdp,
          (i) => i.fontGeneration > 0 && i.cards.some((c) => c.id === card.id),
          "settled reload",
        );
        const settled = findCard(ins.cards, card.id);
        checkCardRunsLayout(settled);
        await dblClickCanvas(cdp, settled.left + settled.width * 0.5, settled.top + settled.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        const ed = (await queryBoxes(cdp, "[data-card-editor]"))[0];
        assertOk(ed !== undefined && Math.abs(ed.top - settled.top) <= 4, "Focus-Swap jumped after reload");
        await pressKey(cdp, "Escape", "Escape");
        await setEmulatedTheme(cdp, "light");
        const light = await captureAndDecode(cdp, join(ctx.screenshotsDir, "s5-s5-light.png"));
        await setEmulatedTheme(cdp, "dark");
        const dark = await captureAndDecode(cdp, join(ctx.screenshotsDir, "s5-s5-dark.png"));
        ctx.savedScreenshots.push(light.path, dark.path);
        assertThemeContrastShift({ lightPng: light.png, darkPng: dark.png, rect: settled, label: "S5 5-voice" });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-S6",
    tier: 4,
    features: ["F4", "F5", "F8", "F9", "F12"],
    title: "Dense Board <= 2.0ms prepareFrame & 25%-800% Zoom-Sharp PDF Re-Rasterization",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `for (let i = 0; i < 30; i++) {
           const id = "d-" + i;
           const txt = "Dense " + i + " $\\\\frac{x}{y}$";
           canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: { id, parent: null,
             bounds: { x: (i % 6) * 260, y: Math.floor(i / 6) * 160, width: 240, height: 120 }, rotation_rad: 0, z_order: "z-" + i,
             kind: { type: "card", text_key: "text-" + id, fill: { l: 0.22, c: 0.01, h: 250, a: 1 } } }, agent_turn: null }));
           canvas.applyTextSplice(id, 0, 0, txt, txt.length);
         }
         canvas.prepareFrame(1280, 800);
         if (JSON.parse(canvas.inspectViewportJson()).cards[0].runs.length === 0) throw new Error("S6 dense WASM seed empty");
         for (let i = 0; i < 8; i++) canvas.prepareFrame(1280, 800);
         const t = [];
         for (let i = 0; i < 30; i++) { const s = performance.now(); canvas.prepareFrame(1280, 800); t.push(performance.now() - s); }
         t.sort((a, b) => a - b);
         return t[15];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `Dense prepareFrame ${medianMs.toFixed(3)}ms > 2.0ms`);
      const boardId = `s5-s6-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeValidPdf(1, "DenseSharp"), "application/pdf");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("s6-pdf", { x: 402, y: 220, width: 220, height: 280, sha256: up.sha256, kind: "pdf_page" }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(cdp, (i) => i.media.some((m) => m.status === "loaded"), "pdf loaded");
        await stepZoomToTarget(cdp, 0.26);
        await stepZoomToTarget(cdp, 1.0);
        await stepZoomToTarget(cdp, 3.9);
        await delay(400);
        const zPdf = requireVal((await inspectViewport(cdp)).media[0], "zoomed PDF");
        const shot = join(ctx.screenshotsDir, "s5-s6-zoom400.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, zPdf, "S6 400% PDF pixels");
        assertOk(computeRegionSharpness(png, zPdf) > 0.2, "S6 PDF sharpness low");
        await stepZoomToTarget(cdp, 7.9);
        await delay(400);
        const zPdf800 = requireVal((await inspectViewport(cdp)).media[0], "800% PDF");
        assertEqual(zPdf800.status, "loaded", "S6 800% PDF not loaded");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-S7",
    tier: 4,
    features: ["F2", "F9", "F12", "F13"],
    title: "Fault Isolation: Corrupt Blob, Missing 404 Blob & Malformed LaTeX Recovery",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-s7-${Date.now()}`;
      await seedFaultBoard(ctx.ownerUrl, boardId);
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await createCardOnCanvas(cdp, { text: "Malformed $\\frac{x$", x: 60, y: 340 });
        const ins = await waitForInspect(
          cdp,
          (i) =>
            i.media.some((m) => m.id === "s7-good" && m.status === "loaded") &&
            i.media.some((m) => m.id === "s7-miss" && m.status !== "loading") &&
            i.media.some((m) => m.id === "s7-corrupt" && m.status !== "loading") &&
            i.cards.length === 1,
          "fault board settled",
        );
        const miss = requireVal(
          ins.media.find((m) => m.id === "s7-miss"),
          "s7-miss",
        );
        const corrupt = requireVal(
          ins.media.find((m) => m.id === "s7-corrupt"),
          "s7-corrupt",
        );
        const good = requireVal(
          ins.media.find((m) => m.id === "s7-good"),
          "s7-good",
        );
        assertOk(miss.status !== "loaded" && corrupt.status !== "loaded", "Invalid media unexpectedly loaded");
        const shot = join(ctx.screenshotsDir, "s5-s7-isolation.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, miss, "S7 missing fallback card");
        assertRegionHasInk(png, corrupt, "S7 corrupt fallback card");
        assertZOrderColorDominant({
          png,
          rect: good,
          targetRgb: [40, 200, 90],
          tolerance: 55,
          label: "S7 valid sibling",
        });
        await selectRectCenter(cdp, miss);
        await pressKey(cdp, "Backspace", "Backspace");
        await waitForInspect(cdp, (i) => i.media.length === 2 && i.cards.length === 1, "deleted missing blob node");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-S8",
    tier: 4,
    features: ["F10", "F11", "F12", "F13"],
    title: "Server Restart Persistence & sha256 Dedup Lifecycle",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-s8-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const pngBytes = makeSolidPng(24, 24, [15, 220, 180, 255]);
      const up1 = await uploadBlobOk(ctx.ownerUrl, pngBytes, "image/png");
      const up2 = await uploadBlobOk(ctx.ownerUrl, pngBytes, "image/png");
      assertEqual(up1.sha256, up2.sha256, "Expected sha256 dedup");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("s8-m", { x: 160, y: 140, sha256: up1.sha256, kind: "image", isLocked: true }),
      );
      await ctx.restartServer();
      assertEqual((await fetchBlobApi(ctx.ownerUrl, up1.sha256)).status, 200, "Blob lost after server restart");
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.some((m) => m.id === "s8-m" && m.status === "loaded"),
          "restarted board",
        );
        assertEqual(ins.media[0]?.isLocked, true, "Lock state lost after restart");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
