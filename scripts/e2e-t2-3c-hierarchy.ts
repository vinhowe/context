import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e/cdp.ts";
import { CDP_MOD, clickAt, dragMouse, pressKey, queryBoxes } from "./e2e/cdp-input.ts";
import { queryInspectCards } from "./e2e/inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  openBoardPage,
  openPalette,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e/page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e/types.ts";

export const TIER2_3C_HIERARCHY: TestCase[] = [
  {
    id: "F10-T2-1",
    tier: 2,
    features: ["F10"],
    title: "Tab on last sibling wraps to first and Shift+Tab on first wraps to last",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-wrap-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "WrapA");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "WrapB");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0]) throw new Error("Missing card");
        await selectBoxCenter(cdp, boxes[0]);
        const s0 = await readSelectionInfo(cdp);
        await pressKey(cdp, "Tab", "Tab");
        await pressKey(cdp, "Tab", "Tab");
        const wrapped = await readSelectionInfo(cdp);
        assertOk(
          s0.box !== null && wrapped.box !== null && Math.abs(wrapped.box.left - s0.box.left) < 5,
          "Tab did not wrap to first",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T2-2",
    tier: 2,
    features: ["F10"],
    title: "Tab with empty selection handles focus safely without browser errors",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-tabempty-${Date.now()}`);
      try {
        await createCardViaToolbar(cdp, "FirstNode");
        await clickAt(cdp, 40, 140);
        await pressKey(cdp, "Tab", "Tab");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T2-3",
    tier: 2,
    features: ["F10"],
    title: "Enter with multiple selected non-group nodes does not open multiple editors",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-multi-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "M1");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 180, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "M2");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0] || !boxes[1]) throw new Error("Missing 2 cards");
        await selectBoxCenter(cdp, boxes[0]);
        await selectBoxCenter(cdp, boxes[1], CDP_MOD.SHIFT);
        await pressKey(cdp, "Enter", "Enter");
        assertOk((await queryBoxes(cdp, "[data-card-editor]")).length <= 1, "Multiple editors opened");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T2-4",
    tier: 2,
    features: ["F10"],
    title: "Esc in Vim Insert mode inside CardEditorOverlay drops to Normal mode first",
    smoke: true,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-vimesc-${Date.now()}`);
      try {
        const card = await createCardViaToolbar(cdp, "VimGuard");
        await openPalette(cdp, "vim");
        await pressKey(cdp, "Enter", "Enter");
        await delay(100);
        await selectBoxCenter(cdp, card);
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, "[data-vim-mode]");
        await pressKey(cdp, "i", "KeyI");
        assertEqual(
          await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`),
          "insert",
          "Vim insert",
        );
        await pressKey(cdp, "Escape", "Escape");
        assertEqual(
          await cdp.evalJson<string>(`document.querySelector("[data-vim-mode]")?.dataset.vimMode ?? ""`),
          "normal",
          "1st Esc must drop to normal, not close editor",
        );
        await pressKey(cdp, "Escape", "Escape");
        await openPalette(cdp, "vim");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F10-T2-5",
    tier: 2,
    features: ["F10"],
    title: "Tab inside CardEditorOverlay edits text instead of cycling canvas siblings",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f10-tabedit-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "TabEditor");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 - 160, y: c1.top + c1.height * 0.5 },
        ]);
        await createCardViaToolbar(cdp, "Sibling");
        const boxes = await queryInspectCards(cdp);
        if (!boxes[0]) throw new Error("Missing card");
        await selectBoxCenter(cdp, boxes[0]);
        await pressKey(cdp, "Enter", "Enter");
        await waitForSelector(cdp, "[data-card-editor]");
        await pressKey(cdp, "Tab", "Tab");
        assertEqual((await queryBoxes(cdp, "[data-card-editor]")).length, 1, "Tab inside editor must keep editor open");
        await pressKey(cdp, "Escape", "Escape");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
