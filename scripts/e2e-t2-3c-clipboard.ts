import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dblClickCanvas, dragMouse, insertText, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, selectBoxCenter } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER2_3C_CLIPBOARD: TestCase[] = [
  {
    id: "F11-T2-1",
    tier: 2,
    features: ["F11"],
    title: "Ctrl+V with empty clipboard is a clean no-op",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-empty-${Date.now()}`);
      try {
        await createCardViaToolbar(cdp, "OnlyOne");
        await clickAt(cdp, 40, 140);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(80);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "Empty clipboard paste must be a no-op");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T2-2",
    tier: 2,
    features: ["F11"],
    title: "Deleting source card after Ctrl+C still pastes intact snapshot including text",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-snap-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "SurvivingCopyText");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "Delete", "Delete");
        await delay(80);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 0, "Source deleted");
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(120);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "Pasted card missing after source delete");
        const txt = await cdp.evalJson<string>(`document.querySelector("[data-card-id]")?.textContent ?? ""`);
        assertOk(txt.includes("SurvivingCopyText"), "Pasted card lost copied text");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T2-3",
    tier: 2,
    features: ["F11"],
    title: "Pasted copy receives distinct text_key so editing copy never mutates original",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-textkey-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "OriginalText");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(100);
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        const pasted = boxes[1];
        if (!pasted) throw new Error("Missing pasted card");
        await dblClickCanvas(cdp, pasted.left + pasted.width * 0.5, pasted.top + pasted.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-content");
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await insertText(cdp, "MutatedCopy");
        await pressKey(cdp, "Escape", "Escape");
        await delay(120);
        const origText = await cdp.evalJson<string>(`document.querySelector("[data-card-id]")?.textContent ?? ""`);
        assertOk(
          origText.includes("OriginalText") && !origText.includes("MutatedCopy"),
          "Editing copy mutated original card",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T2-4",
    tier: 2,
    features: ["F11"],
    title: "Ctrl+C/V inside CardEditorOverlay uses editor text clipboard, not node clipboard",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-editorclip-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "EditorClipboard");
        await dblClickCanvas(cdp, c1.left + c1.width * 0.5, c1.top + c1.height * 0.5);
        await waitForSelector(cdp, "[data-card-editor] .cm-content");
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "Escape", "Escape");
        await delay(80);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "Editor Ctrl+C must not clone node");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T2-5",
    tier: 2,
    features: ["F11"],
    title: "Smart Ctrl+D resets step delta when selection changes",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-resetd-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "Base1");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "d", "KeyD", CDP_MOD.CTRL);
        await dragMouse(cdp, [
          { x: c1.left + 30, y: c1.top + 30 },
          { x: c1.left + 230, y: c1.top + 30 },
        ]);
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "d", "KeyD", CDP_MOD.CTRL);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 3, "Expected 3 cards cleanly");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
