import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { dblClickCanvas, pressKey, queryAriaNodes, queryBoxes } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, checkCardRunsLayout, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { setEmulatedTheme } from "../e2e/page-ops.ts";
import { connectAndHello } from "../e2e/sync-client.ts";
import { assertEqual, assertOk, isNumber, isRecord } from "../e2e/types.ts";
import { runWasmInChrome } from "../e2e/wasm-probe.ts";
import {
  captureAndDecode,
  clickFontChoice,
  createCardOnCanvas,
  createConnectorDrag,
  createSectionDrag,
  findCard,
  openSlice5Board,
  renameConnectorInline,
  renameSectionInline,
  seedStyledCardMcp,
  selectRectCenter,
  stepZoomToTarget,
} from "./canvas-ops.ts";
import { assertRegionHasInk, assertThemeContrastShift } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER3_PAIRWISE_A: Slice5TestCase[] = [
  {
    id: "S5-P01",
    tier: 3,
    features: ["F1", "F3", "F6"],
    title: "5-voice font switching x Focus-Swap zero-jump x fontGeneration",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p01-${Date.now()}`);
      try {
        const ins0 = await inspectViewport(cdp);
        assertOk(ins0.fontGeneration > 0, "Fonts not loaded");
        const card = await createCardOnCanvas(cdp, { text: "Voice Switch Alignment" });
        await selectRectCenter(cdp, card);
        await clickFontChoice(cdp, "mono");
        const updated = findCard((await inspectViewport(cdp)).cards, card.id);
        await dblClickCanvas(cdp, updated.left + updated.width * 0.5, updated.top + updated.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        const edBox = (await queryBoxes(cdp, "[data-card-editor]"))[0];
        assertOk(edBox !== undefined && Math.abs(edBox.top - updated.top) <= 4, "Focus-Swap jumped after voice switch");
        await pressKey(cdp, "Escape", "Escape");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P02",
    tier: 3,
    features: ["F2", "F4", "F8"],
    title: "RaTeX display math x Slug curve shader x Light/Dark theme switch",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p02-${Date.now()}`, { dark: false });
      try {
        const card = await createCardOnCanvas(cdp, { text: "$$\\oint_C \\frac{dz}{z} = 2\\pi i$$" });
        checkCardRunsLayout(card);
        await setEmulatedTheme(cdp, "light");
        const light = (await captureAndDecode(cdp, join(ctx.screenshotsDir, "p02-light.png"))).png;
        await setEmulatedTheme(cdp, "dark");
        const dark = (await captureAndDecode(cdp, join(ctx.screenshotsDir, "p02-dark.png"))).png;
        assertThemeContrastShift({ lightPng: light, darkPng: dark, rect: card, label: "P02 math light/dark" });
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P03",
    tier: 3,
    features: ["F4", "F5", "F8"],
    title: "Rotated Slug glyphs x multi-zoom 25%-800% x <= 2.0ms prepareFrame",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await runWasmInChrome<number>(
        ctx,
        `const txt = "RotZoom O $\\\\frac{x^2}{y}$";
         canvas.dispatchJson(JSON.stringify({
           cmd: "create_node",
           node: { id: "p03-w", parent: null, bounds: { x: 200, y: 180, width: 260, height: 110 }, rotation_rad: 0.25, z_order: "z1",
             kind: { type: "card", text_key: "text-p03", fill: { l: 0.22, c: 0.01, h: 250, a: 1 } } },
           agent_turn: null
         }));
         canvas.applyTextSplice("p03-w", 0, 0, txt, txt.length);
         canvas.prepareFrame(1280, 800);
         if (JSON.parse(canvas.inspectViewportJson()).cards[0].runs.length === 0) throw new Error("P03 WASM seed empty");
         const t = [];
         for (let i = 0; i < 30; i++) {
           canvas.zoom(640, 400, i % 2 === 0 ? 1.15 : 1 / 1.15);
           const t0 = performance.now();
           canvas.prepareFrame(1280, 800);
           t.push(performance.now() - t0);
         }
         t.sort((a, b) => a - b);
         return t[15];`,
        isNumber,
      );
      assertOk(medianMs <= 2.0, `P03 rotated zoom prepareFrame ${medianMs.toFixed(3)}ms exceeded 2.0ms`);
      const boardId = `s5-p03-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "p03-c",
        x: 450,
        y: 345,
        text: "RotZoom O",
        rotationRad: 0.25,
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const zLow = await stepZoomToTarget(cdp, 0.26);
        assertOk(zLow <= 0.26, `P03 zoom out failed: ${zLow}`);
        const zHigh = await stepZoomToTarget(cdp, 7.9);
        assertOk(zHigh >= 7.9, `P03 zoom in failed: ${zHigh}`);
        const cur = findCard((await inspectViewport(cdp)).cards, "p03-c");
        assertOk(cur.runs.length > 0, "P03 seeded card missing runs");
        const shot = join(ctx.screenshotsDir, "p03-zoom.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        assertRegionHasInk(png, cur, "P03 rotated zoom pixels");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P04",
    tier: 3,
    features: ["F1", "F7", "F9"],
    title: "Prose card + loose text x Section & labeled Connector x zero DOM + ARIA",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p04-${Date.now()}`);
      try {
        await createSectionDrag(cdp, { left: 140, top: 120, width: 520, height: 340 });
        const a = await createCardOnCanvas(cdp, { text: "# Client", x: 200, y: 200 });
        const b = await createCardOnCanvas(cdp, { tool: "text", text: "Server", x: 520, y: 200 });
        const conn = await createConnectorDrag(cdp, { x: a.right, y: a.top + 25 }, { x: b.left, y: b.top + 25 });
        await renameConnectorInline(cdp, conn, "HTTP2");
        await assertZeroRestingDom(cdp);
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((n) => n.label.includes("Client")),
          "ARIA missing card",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P05",
    tier: 3,
    features: ["F3", "F7", "F9"],
    title: "Section inline rename x Card Focus-Swap x GPU selection handles",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-p05-${Date.now()}`);
      try {
        const sec = await createSectionDrag(cdp, { left: 160, top: 140, width: 320, height: 220 });
        await renameSectionInline(cdp, sec, "Phase5");
        const card = await createCardOnCanvas(cdp, { text: "Editable", x: 240, y: 240 });
        await selectRectCenter(cdp, card);
        const ins = await inspectViewport(cdp);
        assertOk(ins.selection.handles.length >= 4, "Missing GPU handles");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-P06",
    tier: 3,
    features: ["F5", "F6", "F2"],
    title: "Font registration invalidation x math layout cache x prepareFrame budget",
    smoke: false,
    run: async (ctx) => {
      const res = await runWasmInChrome<{ before: number; after: number; ms: number }>(
        ctx,
        `const txt = "$$\\\\frac{a}{b} + \\\\sqrt{c}$$";
         canvas.dispatchJson(JSON.stringify({
           cmd: "create_node",
           node: { id: "c1", parent: null, bounds: { x: 40, y: 40, width: 260, height: 120 }, rotation_rad: 0, z_order: "z1",
             kind: { type: "card", text_key: "text-c1", fill: { l: 0.22, c: 0.01, h: 250, a: 1 } } },
           agent_turn: null
         }));
         canvas.applyTextSplice("c1", 0, 0, txt, txt.length);
         canvas.prepareFrame(1280, 800);
         if (JSON.parse(canvas.inspectViewportJson()).cards[0].runs.length === 0) throw new Error("P06 card has no runs");
         const before = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         const resp = await fetch("/assets/fonts/ibm-plex-mono-latin-400-normal.ttf");
         canvas.registerFont("p06-mono", new Uint8Array(await resp.arrayBuffer()));
         const after = JSON.parse(canvas.inspectViewportJson()).fontGeneration;
         const t0 = performance.now();
         canvas.prepareFrame(1280, 800);
         return { before, after, ms: performance.now() - t0 };`,
        (v): v is { before: number; after: number; ms: number } =>
          isRecord(v) && isNumber(v.before) && isNumber(v.after) && isNumber(v.ms),
      );
      assertOk(res.after > res.before, "Font invalidation did not bump generation");
      assertOk(res.ms < 10.0, `Re-shape after font invalidation took too long: ${res.ms}ms`);
    },
  },
  {
    id: "S5-P07",
    tier: 3,
    features: ["F7", "F8", "F9"],
    title: "Live WS peer cursor x GPU theme contrast x zero PeerCursors DOM",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-p07-${Date.now()}`;
      const cdp = await openSlice5Board(ctx, boardId);
      const peer = await connectAndHello({
        baseUrl: ctx.ownerUrl,
        boardId,
        clientId: "p07-peer",
        displayName: "Grace",
        isAgent: true,
      });
      try {
        peer.client.sendJson({
          type: "presence",
          cursor: { x: 220, y: 180 },
          tool: "select",
        });
        await waitForInspect(cdp, (i) => i.peers.length === 1, "peer cursor");
        await setEmulatedTheme(cdp, "light");
        await delay(150);
        await assertZeroRestingDom(cdp);
        assertEqual((await inspectViewport(cdp)).peers[0]?.name, "Grace", "Peer name mismatch");
      } finally {
        peer.client.close();
        await cdp.close();
      }
    },
  },
];
