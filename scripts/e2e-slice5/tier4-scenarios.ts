import { join } from "node:path";
import { dblClickCanvas, dragMouse, insertText, pressKey } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { setEmulatedTheme } from "../e2e/page-ops.ts";
import { connectAndHello } from "../e2e/sync-client.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import { makeWidgetNode } from "../e2e-t1-widgets-core.ts";
import {
  assertUprightCardEditor,
  captureAndDecode,
  createCardOnCanvas,
  createConnectorDrag,
  createSectionDrag,
  findCard,
  openSlice5Board,
  reloadOfflineBlobCheck,
  renameConnectorInline,
  renameSectionInline,
  requireVal,
  seedNodeMcp,
  seedStyledCardMcp,
  selectRectCenter,
  stepZoomToTarget,
  toggleLockHotkey,
} from "./canvas-ops.ts";
import { dispatchCanvasDropFile, makeMediaNode, makeSolidPng, makeValidPdf, uploadBlobOk } from "./media-fixtures.ts";
import { assertRegionHasInk, assertThemeContrastShift, assertZOrderColorDominant } from "./png-assert.ts";
import { type Slice5TestCase } from "./types.ts";

async function seedOfflineBoard(ownerUrl: string, boardId: string): Promise<void> {
  await createBoardApi(ownerUrl, { id: boardId, title: boardId });
  const upImg = await uploadBlobOk(ownerUrl, makeSolidPng(28, 28, [30, 170, 220, 255]), "image/png");
  const upPdf = await uploadBlobOk(ownerUrl, makeValidPdf(1, "S3"), "application/pdf");
  await seedNodeMcp(
    ownerUrl,
    boardId,
    makeMediaNode("s3-img", { x: 100, y: 120, sha256: upImg.sha256, kind: "image" }),
  );
  await seedNodeMcp(
    ownerUrl,
    boardId,
    makeMediaNode("s3-pdf", { x: 380, y: 120, sha256: upPdf.sha256, kind: "pdf_page" }),
  );
  const snap = makeSolidPng(24, 24, [220, 120, 30, 255]).toString("base64");
  await seedNodeMcp(ownerUrl, boardId, makeWidgetNode("s3-w", 660, 120, { snapshot: `data:image/png;base64,${snap}` }));
}

export const TIER4_SCENARIOS_A: Slice5TestCase[] = [
  {
    id: "S5-S1",
    tier: 4,
    features: ["F1", "F2", "F5", "F8", "F10", "F11", "F12", "F13"],
    title: "Math Lecture Annotation on Pinned Multi-Page PDF across Zoom & Themes",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-s1-${Date.now()}`, { width: 1440, height: 900, dark: false });
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeValidPdf(12, "Lecture"),
          name: "lecture.pdf",
          mime: "application/pdf",
          x: 560,
          y: 420,
        });
        await waitForSelector(cdp, '[role="dialog"]');
        await pressKey(cdp, "Enter", "Enter");
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.length >= 1 && i.media.every((m) => m.status === "loaded"),
          "PDF pages loaded",
          15_000,
        );
        const page0 = requireVal(ins.media[0], "imported PDF page");
        await selectRectCenter(cdp, page0);
        await toggleLockHotkey(cdp);
        await pressKey(cdp, "p", "KeyP");
        await dragMouse(cdp, [
          { x: page0.left + 30, y: page0.top + 50 },
          { x: page0.left + 170, y: page0.top + 80 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        const note = await createCardOnCanvas(cdp, {
          text: "Theorem: $\\int_0^1 x^2 dx = \\frac{1}{3}$",
          x: 720,
          y: 450,
        });
        const zLow = await stepZoomToTarget(cdp, 0.26);
        assertOk(zLow <= 0.26, `S1 zoom out failed: ${zLow}`);
        const z400 = await stepZoomToTarget(cdp, 3.9);
        assertOk(z400 >= 3.9, `S1 zoom 400% failed: ${z400}`);
        await setEmulatedTheme(cdp, "light");
        const light = await captureAndDecode(cdp, join(ctx.screenshotsDir, "s5-s1-light.png"));
        await setEmulatedTheme(cdp, "dark");
        const dark = await captureAndDecode(cdp, join(ctx.screenshotsDir, "s5-s1-dark.png"));
        ctx.savedScreenshots.push(light.path, dark.path);
        const curNote = requireVal(
          (await inspectViewport(cdp)).cards.find((c) => c.id === note.id),
          "lecture note",
        );
        assertThemeContrastShift({ lightPng: light.png, darkPng: dark.png, rect: curNote, label: "S1 lecture note" });
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-S2",
    tier: 4,
    features: ["F1", "F2", "F3", "F4", "F7", "F9"],
    title: "Multi-User Collaborative Diagramming, Labeled Connectors & Rotated Focus-Swap",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-s2-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "s2-rot",
        x: 520,
        y: 200,
        text: "RotMath $x^2$",
        rotationRad: 0.3,
      });
      const cdp = await openSlice5Board(ctx, boardId, { width: 1280, height: 800 });
      const peer = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "s2-peer", displayName: "Lin" });
      try {
        const sec = await createSectionDrag(cdp, { left: 100, top: 100, width: 680, height: 420 });
        await renameSectionInline(cdp, sec, "Diagram");
        const a = await createCardOnCanvas(cdp, { text: "Producer", x: 180, y: 220 });
        const b = findCard((await inspectViewport(cdp)).cards, "s2-rot");
        assertOk(b.runs.length > 0, "S2 rotated card missing seeded runs");
        const conn = await createConnectorDrag(cdp, { x: a.right, y: a.top + 30 }, { x: b.left, y: b.top + 30 });
        await renameConnectorInline(cdp, conn, "Events");
        await dblClickCanvas(cdp, b.left + b.width * 0.5, b.top + b.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-content");
        await assertUprightCardEditor(cdp, b);
        await insertText(cdp, " updated");
        await pressKey(cdp, "Escape", "Escape");
        const afterIns = await waitForInspect(
          cdp,
          (i) => i.cards.some((c) => c.id === "s2-rot" && !c.isEditing),
          "S2 rotated edit exit",
        );
        assertOk(
          findCard(afterIns.cards, "s2-rot").runs.some((r) => r.text.includes("updated")),
          "S2 rotated Focus-Swap edit did not persist",
        );
        peer.client.sendJson({
          type: "presence",
          cursor: { x: 300, y: 260 },
          tool: "select",
        });
        await waitForInspect(cdp, (i) => i.peers.length >= 1, "peer presence");
        await assertZeroRestingDom(cdp);
      } finally {
        peer.client.close();
        await cdp.close();
      }
    },
  },
  {
    id: "S5-S3",
    tier: 4,
    features: ["F10", "F11", "F12", "F9"],
    title: "Offline Cache Reload with Media Image, PDF & Unactivated Widget Snapshot",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-s3-${Date.now()}`;
      await seedOfflineBoard(ctx.ownerUrl, boardId);
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await waitForInspect(
          cdp,
          (i) => i.media.length === 2 && i.media.every((m) => m.status === "loaded") && i.widgets.length === 1,
          "initial media+widget",
        );
        const net = await reloadOfflineBlobCheck(cdp);
        const ins = await waitForInspect(
          cdp,
          (i) => i.media.every((m) => m.status === "loaded") && i.widgets[0]?.hasSnapshot === true,
          "reloaded offline cache",
        );
        assertEqual(net.fetchHits, 0, "Offline reload triggered /api/blobs/ fetch");
        assertEqual(net.resourceHits, 0, "Offline reload triggered /api/blobs/ network resource");
        assertEqual(ins.widgets[0]?.active, false, "Widget active after reload");
        const shot = join(ctx.screenshotsDir, "s5-s3-offline.png");
        const { png } = await captureAndDecode(cdp, shot);
        ctx.savedScreenshots.push(shot);
        const imgM = requireVal(
          ins.media.find((m) => m.id === "s3-img"),
          "s3-img",
        );
        const pdfM = requireVal(
          ins.media.find((m) => m.id === "s3-pdf"),
          "s3-pdf",
        );
        const w = requireVal(ins.widgets[0], "s3-w");
        assertZOrderColorDominant({
          png,
          rect: imgM,
          targetRgb: [30, 170, 220],
          tolerance: 55,
          label: "S3 cached img",
        });
        assertRegionHasInk(png, pdfM, "S3 cached PDF pixels");
        assertZOrderColorDominant({ png, rect: w, targetRgb: [220, 120, 30], tolerance: 55, label: "S3 widget snap" });
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
