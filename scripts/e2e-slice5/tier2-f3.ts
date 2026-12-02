import { setTimeout as delay } from "node:timers/promises";
import { CDP_MOD, dblClickCanvas, insertText, pressKey, queryBoxes } from "../e2e/cdp-input.ts";
import { waitForSelector } from "../e2e/cdp.ts";
import { createBoardApi } from "../e2e/clients.ts";
import { assertZeroRestingDom, inspectViewport, waitForInspect } from "../e2e/inspect.ts";
import { assertEqual, assertOk } from "../e2e/types.ts";
import {
  assertUprightCardEditor,
  createCardOnCanvas,
  findCard,
  openSlice5Board,
  requireVal,
  seedStyledCardMcp,
  tryCreateLooseTextAndExit,
} from "./canvas-ops.ts";
import { type Slice5TestCase } from "./types.ts";

export const TIER2_F3: Slice5TestCase[] = [
  {
    id: "S5-F3-T2-1",
    tier: 2,
    features: ["F3"],
    title: "Rotated card (>2 deg) enters upright Focus-Swap editing lens cleanly",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f3-t2-1-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "rot-ed",
        x: 240,
        y: 200,
        text: "Rotated",
        rotationRad: 0.45,
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const card = findCard((await inspectViewport(cdp)).cards, "rot-ed");
        assertOk(card.runs.length > 0, "Seeded rotated card missing runs");
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-content");
        await assertUprightCardEditor(cdp, card);
        await insertText(cdp, " Lens");
        await pressKey(cdp, "Escape", "Escape");
        const ins = await waitForInspect(
          cdp,
          (i) => i.cards.some((c) => c.id === "rot-ed" && !c.isEditing),
          "rotated edit exit",
        );
        const after = findCard(ins.cards, "rot-ed");
        assertOk(
          after.runs.some((r) => r.text.includes("Lens")),
          "Edited Lens text did not persist in card runs",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T2-2",
    tier: 2,
    features: ["F3"],
    title: "Rapid Focus-Swap enter and Mod+Enter exit leaves zero residual DOM",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t2-2-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "RapidToggle" });
        for (let i = 0; i < 3; i++) {
          await dblClickCanvas(cdp, c.left + c.width * 0.5, c.top + c.height * 0.5);
          await waitForSelector(cdp, "[data-card-editor]");
          await pressKey(cdp, "Enter", "Enter", CDP_MOD.CTRL);
          await waitForInspect(cdp, (ins) => ins.cards.some((k) => k.id === c.id && !k.isEditing), "exit cycle");
        }
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T2-3",
    tier: 2,
    features: ["F3"],
    title: "CardEditorOverlay renders live-math preview nodes only while active",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t2-3-${Date.now()}`);
      try {
        const c = await createCardOnCanvas(cdp, { text: "Check\n\n$$x^3 + 1$$" });
        await dblClickCanvas(cdp, c.left + c.width * 0.5, c.top + 18);
        await waitForSelector(cdp, "[data-card-editor]");
        assertOk(
          (await cdp.evalJson<number>(`document.querySelectorAll("[data-live-math]").length`)) >= 1,
          "Missing [data-live-math]",
        );
        await pressKey(cdp, "Escape", "Escape");
        await delay(120);
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("[data-live-math]").length`),
          0,
          "Leaked live-math",
        );
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T2-4",
    tier: 2,
    features: ["F3"],
    title: "Fixed-sizing narrow card matches editor wrapping width on Focus-Swap",
    smoke: false,
    run: async (ctx) => {
      const boardId = `s5-f3-t2-4-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await seedStyledCardMcp(ctx.ownerUrl, boardId, {
        id: "fixed-c",
        x: 200,
        y: 180,
        width: 150,
        height: 140,
        text: "Narrow fixed card wrap test",
        sizing: "fixed",
      });
      const cdp = await openSlice5Board(ctx, boardId);
      try {
        const card = findCard((await inspectViewport(cdp)).cards, "fixed-c");
        assertOk(card.runs.length > 0, "Fixed seeded card missing runs");
        await dblClickCanvas(cdp, card.left + card.width * 0.5, card.top + card.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor]");
        const edBox = requireVal((await queryBoxes(cdp, "[data-card-editor]"))[0], "[data-card-editor]");
        assertOk(Math.abs(edBox.width - card.width) <= 4, "Fixed width mismatch");
        await pressKey(cdp, "Escape", "Escape");
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "S5-F3-T2-5",
    tier: 2,
    features: ["F3"],
    title: "Creating empty loose text and pressing Escape immediately creates zero cards",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openSlice5Board(ctx, `s5-f3-t2-5-${Date.now()}`);
      try {
        await tryCreateLooseTextAndExit(cdp, { text: "" });
        await delay(120);
        assertEqual((await inspectViewport(cdp)).cards.length, 0, "Empty loose text persisted");
        await assertZeroRestingDom(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
