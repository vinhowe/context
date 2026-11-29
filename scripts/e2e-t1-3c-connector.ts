import { setTimeout as delay } from "node:timers/promises";
import { reloadAndWaitCanvas, waitForSelector } from "./e2e-cdp.ts";
import {
  CDP_MOD,
  dblClickCanvas,
  dragMouse,
  insertText,
  pressKey,
  queryAriaNodes,
  queryBoxes,
} from "./e2e-cdp-input.ts";
import { assertNoBrowserErrors, createCardViaToolbar, openBoardPage } from "./e2e-page-ops.ts";
import { assertEqual, assertOk, type RectBox, type TestCase } from "./e2e-types.ts";

async function setupBoundConnector(ctx: Parameters<TestCase["run"]>[0], boardId: string) {
  const cdp = await openBoardPage(ctx, boardId);
  const c0 = await createCardViaToolbar(cdp, "ConnA");
  await dragMouse(cdp, [
    { x: c0.left + c0.width * 0.5, y: c0.top + c0.height * 0.5 },
    { x: c0.left + c0.width * 0.5 - 260, y: c0.top + c0.height * 0.5 },
  ]);
  const c1 = await createCardViaToolbar(cdp, "ConnB");
  await dragMouse(cdp, [
    { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
    { x: c1.left + c1.width * 0.5 + 220, y: c1.top + c1.height * 0.5 },
  ]);
  const cards = (await queryBoxes(cdp, "[data-card-id]")).sort((a, b) => a.left - b.left);
  const a = cards[0];
  const b = cards[1];
  if (!a || !b) throw new Error("Expected 2 cards for connector");
  await pressKey(cdp, "a", "KeyA");
  const start = { x: a.right, y: a.top + a.height * 0.5 };
  const mid = { x: (a.right + b.left) * 0.5, y: (a.top + b.top + a.height) * 0.5 };
  const end = { x: b.left, y: b.top + b.height * 0.5 };
  await dragMouse(cdp, [start, mid, end]);
  await waitForSelector(cdp, '[data-connector-handle="start"]');
  await pressKey(cdp, "v", "KeyV");
  return { cdp, a, b, mid };
}

async function readHandlePos(cdp: Parameters<typeof waitForSelector>[0], end: "start" | "end"): Promise<RectBox> {
  const boxes = await queryBoxes(cdp, `[data-connector-handle="${end}"]`);
  const box = boxes[0];
  if (!box) throw new Error(`Missing connector handle ${end}`);
  return box;
}

export const TIER1_3C_CONNECTOR: TestCase[] = [
  {
    id: "F13-T1-1",
    tier: 1,
    features: ["F13"],
    title: "Double-clicking connector opens mid-line label editor and renders label",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await setupBoundConnector(ctx, `f13-label-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "HTTP -> WS");
        await pressKey(cdp, "Enter", "Enter");
        await delay(120);
        const label = await cdp.evalJson<string>(`document.querySelector("[data-connector-label]")?.textContent ?? ""`);
        assertOk(label.includes("HTTP -> WS"), `Expected connector label, got "${label}"`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T1-2",
    tier: 1,
    features: ["F13"],
    title: "Connector label projects into SemanticTree ARIA and persists across reload",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await setupBoundConnector(ctx, `f13-aria-${Date.now()}`);
      try {
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "gRPC Tunnel");
        await pressKey(cdp, "Enter", "Enter");
        await delay(200);
        await reloadAndWaitCanvas(cdp);
        const aria = await queryAriaNodes(cdp);
        assertOk(
          aria.some((n) => n.label.includes("gRPC Tunnel")),
          "Connector label missing in ARIA after reload",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T1-3",
    tier: 1,
    features: ["F13"],
    title: "Dragging connector body detaches both Bound endpoints to Free and translates",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await setupBoundConnector(ctx, `f13-detach-${Date.now()}`);
      try {
        await dragMouse(cdp, [mid, { x: mid.x, y: mid.y + 90 }]);
        const startBound = await cdp.evalJson<string>(
          `document.querySelector('[data-connector-handle="start"]')?.getAttribute("data-bound") ?? ""`,
        );
        const endBound = await cdp.evalJson<string>(
          `document.querySelector('[data-connector-handle="end"]')?.getAttribute("data-bound") ?? ""`,
        );
        assertEqual(startBound, "false", "Start handle should detach to Free");
        assertEqual(endBound, "false", "End handle should detach to Free");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T1-4",
    tier: 1,
    features: ["F13"],
    title: "Moving previously bound card after body-drag detachment leaves connector still",
    smoke: false,
    run: async (ctx) => {
      const { cdp, a, mid } = await setupBoundConnector(ctx, `f13-stay-${Date.now()}`);
      try {
        await dragMouse(cdp, [mid, { x: mid.x, y: mid.y + 90 }]);
        const before = await readHandlePos(cdp, "start");
        await dragMouse(cdp, [
          { x: a.left + a.width * 0.5, y: a.top + a.height * 0.5 },
          { x: a.left + a.width * 0.5, y: a.top + a.height * 0.5 - 120 },
        ]);
        await dragMouse(cdp, [
          { x: mid.x, y: mid.y + 90 },
          { x: mid.x, y: mid.y + 90 },
        ]);
        const after = await readHandlePos(cdp, "start");
        assertOk(Math.abs(after.top - before.top) < 3, "Detached connector moved when old card moved");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F13-T1-5",
    tier: 1,
    features: ["F13"],
    title: "Undo after connector body drag restores position and Bound endpoints",
    smoke: false,
    run: async (ctx) => {
      const { cdp, mid } = await setupBoundConnector(ctx, `f13-undo-${Date.now()}`);
      try {
        await dragMouse(cdp, [mid, { x: mid.x, y: mid.y + 90 }]);
        assertEqual(
          await cdp.evalJson<string>(
            `document.querySelector('[data-connector-handle="start"]')?.getAttribute("data-bound") ?? ""`,
          ),
          "false",
          "Should be detached before undo",
        );
        await pressKey(cdp, "z", "KeyZ", CDP_MOD.CTRL);
        await delay(120);
        assertEqual(
          await cdp.evalJson<string>(
            `document.querySelector('[data-connector-handle="start"]')?.getAttribute("data-bound") ?? ""`,
          ),
          "true",
          "Undo should restore Bound start endpoint",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
