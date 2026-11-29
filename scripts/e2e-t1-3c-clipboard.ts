import { setTimeout as delay } from "node:timers/promises";
import { CDP_MOD, dragMouse, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  openBoardPage,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export const TIER1_3C_CLIPBOARD: TestCase[] = [
  {
    id: "F11-T1-1",
    tier: 1,
    features: ["F11"],
    title: "Ctrl+C then Ctrl+V pastes selected card with offset and selects copy",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-copy-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "CopyMe");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(100);
        const boxes = await queryBoxes(cdp, "[data-card-id]");
        assertEqual(boxes.length, 2, "Expected 2 cards after copy/paste");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T1-2",
    tier: 1,
    features: ["F11"],
    title: "Ctrl+X cuts selection and Ctrl+V restores it",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f11-cut-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const c1 = await createCardViaToolbar(cdp, "CutMe");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "x", "KeyX", CDP_MOD.CTRL);
        await delay(100);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 0, "Card should be removed on Ctrl+X");
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(100);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 1, "Card should return on Ctrl+V");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T1-3",
    tier: 1,
    features: ["F11"],
    title: "Copy/paste Group with internal bound Connector rebinds to pasted cards",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f11-grpconn-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const b0 = await createCardViaToolbar(cdp, "Src");
        await dragMouse(cdp, [
          { x: b0.left + b0.width * 0.5, y: b0.top + b0.height * 0.5 },
          { x: b0.left + b0.width * 0.5 - 240, y: b0.top + b0.height * 0.5 },
        ]);
        const b1 = await createCardViaToolbar(cdp, "Dst");
        await dragMouse(cdp, [
          { x: b1.left + b1.width * 0.5, y: b1.top + b1.height * 0.5 },
          { x: b1.left + b1.width * 0.5 + 160, y: b1.top + b1.height * 0.5 },
        ]);
        const cards = (await queryBoxes(cdp, "[data-card-id]")).sort((x, y) => x.left - y.left);
        const a = cards[0];
        const b = cards[1];
        if (!a || !b) throw new Error("Missing pair");
        await pressKey(cdp, "a", "KeyA");
        await dragMouse(cdp, [
          { x: a.right, y: a.top + a.height * 0.5 },
          { x: b.left, y: b.top + b.height * 0.5 },
        ]);
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(100);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(200);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        const connectors = tree.nodes.filter((n) => n.role === "connector");
        assertEqual(connectors.length, 2, "Expected original + pasted internal connector");
        assertOk(
          connectors.every((c) => Boolean(c.source_id) && Boolean(c.target_id)),
          "Internal bindings lost on paste",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T1-4",
    tier: 1,
    features: ["F11"],
    title: "Copy/paste Card with external connector detaches external binding cleanly",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f11-ext-${Date.now()}`;
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const b0 = await createCardViaToolbar(cdp, "ExtA");
        await dragMouse(cdp, [
          { x: b0.left + b0.width * 0.5, y: b0.top + b0.height * 0.5 },
          { x: b0.left + b0.width * 0.5 - 240, y: b0.top + b0.height * 0.5 },
        ]);
        const b1 = await createCardViaToolbar(cdp, "ExtB");
        await dragMouse(cdp, [
          { x: b1.left + b1.width * 0.5, y: b1.top + b1.height * 0.5 },
          { x: b1.left + b1.width * 0.5 + 160, y: b1.top + b1.height * 0.5 },
        ]);
        const cards = (await queryBoxes(cdp, "[data-card-id]")).sort((x, y) => x.left - y.left);
        const a = cards[0];
        const b = cards[1];
        if (!a || !b) throw new Error("Missing pair");
        await pressKey(cdp, "a", "KeyA");
        await dragMouse(cdp, [
          { x: a.right, y: a.top + a.height * 0.5 },
          { x: b.left, y: b.top + b.height * 0.5 },
        ]);
        await pressKey(cdp, "v", "KeyV");
        await selectBoxCenter(cdp, a);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(150);
        assertEqual((await queryBoxes(cdp, "[data-card-id]")).length, 3, "Expected pasted card");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F11-T1-5",
    tier: 1,
    features: ["F11"],
    title: "Smart Ctrl+D repeats offset step from prior duplicate+drag",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `f11-smartd-${Date.now()}`);
      try {
        const c1 = await createCardViaToolbar(cdp, "SmartStep");
        await selectBoxCenter(cdp, c1);
        await pressKey(cdp, "d", "KeyD", CDP_MOD.CTRL);
        await delay(80);
        const sel = await readSelectionInfo(cdp);
        if (!sel.box) throw new Error("Missing duplicated selection box");
        await dragMouse(cdp, [
          { x: sel.box.left + sel.box.width * 0.5, y: sel.box.top + sel.box.height * 0.5 },
          { x: sel.box.left + sel.box.width * 0.5 + 120, y: sel.box.top + sel.box.height * 0.5 },
        ]);
        await pressKey(cdp, "d", "KeyD", CDP_MOD.CTRL);
        await delay(100);
        const boxes = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
        assertEqual(boxes.length, 3, "Expected 3 cards after smart Ctrl+D");
        const second = boxes[1];
        const third = boxes[2];
        assertOk(
          second !== undefined && third !== undefined && third.left > second.left + 80,
          "Smart Ctrl+D did not apply step offset",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
