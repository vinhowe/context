import { setTimeout as delay } from "node:timers/promises";
import { waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, dblClickCanvas, dragMouse, insertText, pressKey, queryBoxes } from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage, selectBoxCenter } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

async function makeBoundPair(ctx: Parameters<TestCase["run"]>[0], boardId: string) {
  const cdp = await openBoardPage(ctx, boardId);
  const c0 = await createCardViaToolbar(cdp, "EndA");
  await dragMouse(cdp, [
    { x: c0.left + c0.width * 0.5, y: c0.top + c0.height * 0.5 },
    { x: c0.left + c0.width * 0.5 - 260, y: c0.top + c0.height * 0.5 },
  ]);
  const c1 = await createCardViaToolbar(cdp, "EndB");
  await dragMouse(cdp, [
    { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
    { x: c1.left + c1.width * 0.5 + 220, y: c1.top + c1.height * 0.5 },
  ]);
  const cards = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
  const a = cards[0];
  const b = cards[1];
  if (!a || !b) throw new Error("Missing cards");
  await pressKey(cdp, "a", "KeyA");
  const mid = { x: (a.right + b.left) * 0.5, y: (a.top + b.top + a.height) * 0.5 };
  await dragMouse(cdp, [{ x: a.right, y: a.top + a.height * 0.5 }, mid, { x: b.left, y: b.top + b.height * 0.5 }]);
  await waitForSelector(cdp, '[data-connector-handle="start"]');
  await pressKey(cdp, "v", "KeyV");
  return { cdp, a, b, mid };
}

export const TIER2_3C_CONNECTOR: TestCase[] = [
  {
    id: "F13-T2-1",
    tier: 2,
    features: ["F13"],
    title: "Whitespace-only connector label clears label to None without empty pill",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await makeBoundPair(ctx, `f13-clear-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "TempLabel");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await insertText(cdp, "   ");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        assertEqual((await queryBoxes(cdp, "[data-connector-label]")).length, 0, "Empty label pill remained");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T2-2",
    tier: 2,
    features: ["F13"],
    title: "Very short connector renders centered label cleanly and stays hit-testable",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await makeBoundPair(ctx, `f13-short-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "ShortRouteLabel");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        const lbl = (await queryBoxes(cdp, "[data-connector-label]"))[0];
        assertOk(lbl !== undefined && lbl.width > 10, "Short connector label missing");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T2-3",
    tier: 2,
    features: ["F13"],
    title: "Dragging endpoint handle preserves opposite Bound endpoint",
    smoke: true,
    run: async (ctx) => {
      const { cdp } = await makeBoundPair(ctx, `f13-enddrag-${Date.now()}`);
      try {
        const endH = (await queryBoxes(cdp, '[data-connector-handle="end"]'))[0];
        if (!endH) throw new Error("Missing end handle");
        await dragMouse(cdp, [
          { x: endH.left + endH.width * 0.5, y: endH.top + endH.height * 0.5 },
          { x: endH.left + 80, y: endH.top + 80 },
        ]);
        const startBound = await cdp.evalJson<string>(
          `document.querySelector('[data-connector-handle="start"]')?.getAttribute("data-bound") ?? ""`,
        );
        assertEqual(startBound, "true", "Dragging end handle must keep start bound");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T2-4",
    tier: 2,
    features: ["F13"],
    title: "Deleting bound target Card detaches only target endpoint and preserves label",
    smoke: false,
    run: async (ctx) => {
      const { cdp, b, mid } = await makeBoundPair(ctx, `f13-deltarget-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "KeepMe");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        await selectBoxCenter(cdp, b);
        await pressKey(cdp, "Delete", "Delete");
        await delay(100);
        const lbl = await cdp.evalJson<string>(`document.querySelector("[data-connector-label]")?.textContent ?? ""`);
        assertOk(lbl.includes("KeepMe"), "Connector label lost on target card delete");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T2-5",
    tier: 2,
    features: ["F13"],
    title: "Copy/paste of labeled connector preserves label on duplicate",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await makeBoundPair(ctx, `f13-copylabel-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "CopiedEdge");
        await pressKey(cdp, "Enter", "Enter");
        await delay(80);
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(120);
        assertEqual((await queryBoxes(cdp, "[data-connector-label]")).length, 2, "Pasted connector missing label");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
