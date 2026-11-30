import { setTimeout as delay } from "node:timers/promises";
import { waitForCanvasBoot, waitForCondition, waitForSelector } from "./e2e-cdp.ts";
import { CDP_MOD, clickAt, dblClickCanvas, dragMouse, insertText, pressKey } from "./e2e-cdp-input.ts";
import { createBoardApi, createShareLinkApi, httpJson, mcpToolCall } from "./e2e-clients.ts";
import { assertZeroRestingWidgetDom, queryInspectCards, waitForInspectWidget, widgetBox } from "./e2e-inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  openBoardPage,
  openPalette,
  readSelectionInfo,
  selectBoxCenter,
} from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

export const TIER3_PAIRWISE_A: TestCase[] = [
  {
    id: "P01",
    tier: 3,
    features: ["F7", "F8", "F18"],
    title: "Deep-Select x Widget Sandbox x mods:u8",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p01-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("p01-w", 120, 120), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const card = await createCardViaToolbar(cdp, "SiblingCard");
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await delay(100);
        await clickAt(cdp, 40, 140);
        const wBox = await waitForInspectWidget(cdp, "p01-w");
        await selectBoxCenter(cdp, widgetBox(wBox), CDP_MOD.CTRL);
        const sel = await readSelectionInfo(cdp);
        assertOk(
          sel.box !== null && sel.box.width < wBox.width + 20 && card.width > 0,
          "Deep-select widget inside group failed",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P02",
    tier: 3,
    features: ["F3", "F6", "F13"],
    title: "Connector Labels x FTS5 x Cmd+K Search",
    smoke: false,
    run: async (ctx) => {
      const b1 = asString((await createBoardApi(ctx.ownerUrl, { title: "ConnSearchSrc" })).id, "b.id");
      const cdp = await openBoardPage(ctx, b1);
      try {
        const c0 = await createCardViaToolbar(cdp, "SvcA");
        await dragMouse(cdp, [
          { x: c0.left + c0.width * 0.5, y: c0.top + c0.height * 0.5 },
          { x: c0.left + c0.width * 0.5 - 260, y: c0.top + c0.height * 0.5 },
        ]);
        const c1 = await createCardViaToolbar(cdp, "SvcB");
        await dragMouse(cdp, [
          { x: c1.left + c1.width * 0.5, y: c1.top + c1.height * 0.5 },
          { x: c1.left + c1.width * 0.5 + 220, y: c1.top + c1.height * 0.5 },
        ]);
        const cards = (await queryInspectCards(cdp)).sort((a, b) => a.left - b.left);
        if (!cards[0] || !cards[1]) throw new Error("Missing pair");
        await pressKey(cdp, "a", "KeyA");
        const mid = { x: (cards[0].right + cards[1].left) * 0.5, y: cards[0].top + cards[0].height * 0.5 };
        await dragMouse(cdp, [{ x: cards[0].right, y: mid.y }, mid, { x: cards[1].left, y: mid.y }]);
        await dblClickCanvas(cdp, mid.x, mid.y);
        await waitForSelector(cdp, "[data-connector-label-input]");
        await insertText(cdp, "gRPC Stream");
        await pressKey(cdp, "Enter", "Enter");
        await delay(150);
        await openPalette(cdp, "gRPC");
        await delay(200);
        const text = await cdp.evalJson<string>(`document.querySelector('[role="menu"]')?.textContent ?? ""`);
        assertOk(text.includes("gRPC") || text.includes("ConnSearchSrc"), "FTS5 Cmd+K missed connector label");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P03",
    tier: 3,
    features: ["F5", "F18"],
    title: "Board Switch x Active Widget Sandbox teardown",
    smoke: false,
    run: async (ctx) => {
      const b1 = asString((await createBoardApi(ctx.ownerUrl, { title: "WidgetBoard1" })).id, "b1.id");
      await createBoardApi(ctx.ownerUrl, { title: "WidgetBoard2" });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: b1,
        command: { cmd: "create_node", node: makeWidgetNode("p03-w", 120, 120), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, b1);
      try {
        const box = await waitForInspectWidget(cdp, "p03-w");
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="p03-w"] iframe[sandbox]');
        await openPalette(cdp, "WidgetBoard2");
        await pressKey(cdp, "Enter", "Enter");
        await waitForCanvasBoot(cdp);
        await assertZeroRestingWidgetDom(cdp);
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`),
          0,
          "Iframe leaked across board switch",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P04",
    tier: 3,
    features: ["F11", "F13", "F15"],
    title: "Structural Clipboard x Bound Connectors x Widget",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p04-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("p04-w", 720, 120), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const card = await createCardViaToolbar(cdp, "BoundCard");
        const wBox = await waitForInspectWidget(cdp, "p04-w");
        await pressKey(cdp, "a", "KeyA");
        await dragMouse(cdp, [
          { x: card.right, y: card.top + 30 },
          { x: wBox.left, y: wBox.top + 30 },
        ]);
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await pressKey(cdp, "c", "KeyC", CDP_MOD.CTRL);
        await pressKey(cdp, "v", "KeyV", CDP_MOD.CTRL);
        await delay(200);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(tree.nodeCount >= 6, `Expected >= 6 nodes after paste, got ${tree.nodeCount}`);
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P05",
    tier: 3,
    features: ["F9", "F10", "F12"],
    title: "Hierarchy Keys x Align/Distribute x Shift-Constraints",
    smoke: false,
    run: async (ctx) => {
      const cdp = await openBoardPage(ctx, `p05-${Date.now()}`);
      try {
        for (const [label, dx] of [
          ["H1", -340],
          ["H2", 0],
          ["H3", 340],
        ] as const) {
          const c = await createCardViaToolbar(cdp, label);
          await dragMouse(
            cdp,
            [
              { x: c.left + 20, y: c.top + 20 },
              { x: c.left + 20 + dx, y: c.top + 24 },
            ],
            CDP_MOD.SHIFT,
          );
          const moved = (await queryInspectCards(cdp)).at(-1);
          assertOk(moved !== undefined && Math.abs(moved.top - c.top) < 4, `Shift-drag Y drifted for ${label}`);
        }
        await pressKey(cdp, "a", "KeyA", CDP_MOD.CTRL);
        await waitForSelector(cdp, '[data-selection-action="distribute_horizontal"]');
        await cdp.evalJson(`document.querySelector('[data-selection-action="distribute_horizontal"]')?.click()`);
        await cdp.evalJson(`document.querySelector('[data-selection-action="group"]')?.click()`);
        await waitForSelector(cdp, '[data-selection-action="ungroup"]');
        const grpW = (await readSelectionInfo(cdp)).box?.width ?? 0;
        await pressKey(cdp, "Enter", "Enter");
        await waitForCondition(async () => {
          const s = await readSelectionInfo(cdp);
          return s.box !== null && s.box.width < grpW - 20;
        }, "Enter drills into first child");
        const leaf = (await readSelectionInfo(cdp)).box;
        if (!leaf) throw new Error("Missing leaf box");
        await pressKey(cdp, "Tab", "Tab");
        await waitForCondition(async () => {
          const s = await readSelectionInfo(cdp);
          return s.box !== null && Math.abs(s.box.left - leaf.left) > 20;
        }, "Tab cycles to sibling");
        await pressKey(cdp, "Escape", "Escape");
        await waitForCondition(async () => {
          const s = await readSelectionInfo(cdp);
          return s.box !== null && s.box.width > leaf.width + 40;
        }, "Escape exits to group");
        await pressKey(cdp, "Escape", "Escape");
        await waitForCondition(async () => (await readSelectionInfo(cdp)).count === 0, "Escape clears selection");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "P06",
    tier: 3,
    features: ["F4", "F18"],
    title: "Guest Isolation x Widget Preview/Read-Only",
    smoke: false,
    run: async (ctx) => {
      const boardId = `p06-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("p06-w", 100, 100, { title: "GuestPreview" }),
          agent_turn: null,
        },
      });
      await createShareLinkApi(ctx.ownerUrl, { board_id: boardId, role: "view" });
      const cdp = await openBoardPage(ctx, boardId, { guestQuery: true });
      try {
        const widget = await waitForInspectWidget(cdp, "p06-w");
        assertEqual(widget.active, false, "Guest view renders at-rest widget");
        await assertZeroRestingWidgetDom(cdp);
        assertEqual((await httpJson(`${ctx.guestUrl}/api/boards`)).status, 404, "Guest port blocked");
        assertEqual(
          await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`),
          0,
          "Guest view renders at-rest widget",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
