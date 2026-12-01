import { setTimeout as delay } from "node:timers/promises";
import { CDP_MOD, pressKey } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  createCardOnCanvas,
  openSlice5Board,
  requireVal,
  seedNodeMcp,
  selectRectCenter,
  toggleLockHotkey,
} from "./canvas-ops.ts";
import {
  dispatchCanvasDropFile,
  makeMediaNode,
  makeOversizedPngBuffer,
  makeSolidPng,
  makeValidPdf,
  uploadBlobOk,
} from "./media-fixtures.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F13: Slice5TestCase[] = [
  {
    id: "S5-F13-T2-1",
    tier: 2,
    features: ["F13"],
    title: "Dropping unsupported text file is rejected without crashing or creating Media",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t2-1-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: Buffer.from("hello", "utf8"),
          name: "bad.txt",
          mime: "text/plain",
          x: 360,
          y: 280,
        });
        await delay(250);
        assertEqual((await inspectViewport(cdp)).media.length, 0, "Invalid file created Media");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T2-2",
    tier: 2,
    features: ["F13"],
    title: "Dropping >25 MiB image is rejected without creating orphan Media node",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t2-2-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeOversizedPngBuffer(),
          name: "huge.png",
          mime: "image/png",
          x: 360,
          y: 280,
        });
        await delay(300);
        assertEqual((await inspectViewport(cdp)).media.length, 0, "Oversized upload created Media");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T2-3",
    tier: 2,
    features: ["F13"],
    title: "Canceling >10 page PDF range prompt with Escape imports zero pages",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f13-t2-3-${Date.now()}`);
      try {
        await dispatchCanvasDropFile(cdp, {
          bytes: makeValidPdf(12),
          name: "cancel-12p.pdf",
          mime: "application/pdf",
          x: 360,
          y: 280,
        });
        await waitForSelector(cdp, '[role="dialog"]');
        await pressKey(cdp, "Escape", "Escape");
        await delay(200);
        assertEqual((await inspectViewport(cdp)).media.length, 0, "Canceled PDF still imported pages");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T2-4",
    tier: 2,
    features: ["F13"],
    title: "Context menu or SelectionBar unlocks locked Media so it can be deleted again",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f13-t2-4-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [180, 120, 40, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("unlock-m", { x: 180, y: 180, sha256: up.sha256, kind: "image", isLocked: true }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const m = requireVal(
          (await waitForInspect(cdp, (i) => i.media.length === 1, "locked media")).media[0],
          "locked media",
        );
        assertOk(m.isLocked, "Media not locked");
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mousePressed",
          x: m.left + 40,
          y: m.top + 40,
          button: "right",
          clickCount: 1,
        });
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: m.left + 40,
          y: m.top + 40,
          button: "right",
          clickCount: 1,
        });
        await waitForSelector(cdp, '[data-context-action="arrange.toggle_lock"]');
        await cdp.evalJson(`document.querySelector('[data-context-action="arrange.toggle_lock"]')?.click()`);
        await waitForInspect(cdp, (i) => i.media.some((x) => !x.isLocked), "unlocked media");
        await selectRectCenter(cdp, m);
        await pressKey(cdp, "Backspace", "Backspace");
        await waitForInspect(cdp, (i) => i.media.length === 0, "deleted unlocked media");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F13-T2-5",
    tier: 2,
    features: ["F13"],
    title: "SelectAll + Backspace skips locked Media while deleting unlocked sibling card",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f13-t2-5-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const up = await uploadBlobOk(ctx.ownerUrl, makeSolidPng(24, 24, [40, 120, 220, 255]), "image/png");
      await seedNodeMcp(
        ctx.ownerUrl,
        boardId,
        makeMediaNode("keep-locked", { x: 140, y: 140, sha256: up.sha256, kind: "image", isLocked: true }),
      );
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        await createCardOnCanvas(cdp, { text: "DeleteMe", x: 500, y: 200 });
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await pressKey(cdp, "Backspace", "Backspace");
        const ins = await waitForInspect(cdp, (i) => i.cards.length === 0, "unlocked card deleted");
        assertEqual(ins.media.length, 1, "Locked media was deleted by SelectAll+Backspace");
        await toggleLockHotkey(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
