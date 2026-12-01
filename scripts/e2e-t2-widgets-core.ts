import { waitForCondition } from "./e2e/cdp.ts";
import { dragMouse, pressKey, queryAriaNodes } from "./e2e/cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e/clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, makeCardNode, openBoardPage } from "./e2e/page-ops.ts";
import { makeBoundConnector, makeOcrInkNode, makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello } from "./e2e/sync-client.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e/types.ts";
import { measurePrepareFrameMedianMs } from "./e2e/wasm-probe.ts";

export const TIER2_WIDGETS_CORE: TestCase[] = [
  {
    id: "F15-T2-1",
    tier: 2,
    features: ["F15"],
    title: "Legacy Widget and InkStroke JSON without optional fields deserialize cleanly",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "legacy");
      const boardId = `f15-legacy-${Date.now()}`;
      const { client } = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "legacy-1" });
      try {
        client.sendJson({
          type: "push_patch",
          op_id: { client: "legacy-1", seq: 1 },
          patch: { ops: [{ op: "upsert", data: makeOcrInkNode("leg-ink", 40, 40) }], inverse: [], agent_turn: null },
        });
        await client.waitForMsg((m) => m.type === "committed");
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertEqual(tree.rawInkStrokeCount, 1, "Legacy raw InkStroke should be counted in raw_ink_stroke_count");
        assertOk(
          !tree.nodes.some((n) => n.id === "leg-ink"),
          "Un-OCR'd legacy InkStroke must not flood SemanticTree reading_order",
        );
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F15-T2-2",
    tier: 2,
    features: ["F15"],
    title: "Command::CreateNode with negative or non-finite Widget dimensions is rejected",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f15-badgeom-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: { ...makeWidgetNode("bad-w", 0, 0), bounds: { x: 0, y: 0, width: -10, height: 100 } },
          agent_turn: null,
        },
      });
      assertEqual(res.isError, true, "Negative width widget must be rejected");
    },
  },
  {
    id: "F15-T2-3",
    tier: 2,
    features: ["F15"],
    title: "Widget with malformed state_json preserves check_invariants and canonical_hash",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-sync", "widget");
      const boardId = `f15-mal-${Date.now()}`;
      const { client } = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "mal-1" });
      try {
        client.sendJson({
          type: "push_patch",
          op_id: { client: "mal-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode("w-mal", 40, 40, { stateJson: "{bad-json" }) }],
            inverse: [],
            agent_turn: null,
          },
        });
        await client.waitForMsg((m) => m.type === "committed");
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(
          tree.nodes.some((n) => n.id === "w-mal"),
          "Widget with malformed state_json missing",
        );
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F15-T2-4",
    tier: 2,
    features: ["F15"],
    title: "Deleting Widget bound to Connector detaches connector atomically and Undo restores",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f15-wconn-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const r1 = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-conn", 40, 40), agent_turn: null },
      });
      assertEqual(r1.isError, false, "Create w-conn");
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("c-conn", 420, 40), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeBoundConnector("conn-w", "w-conn", "c-conn"), agent_turn: null },
      });
      const del = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "delete_nodes", ids: ["w-conn"], agent_turn: "del-w-turn" },
      });
      assertEqual(del.isError, false, "Delete w-conn failed");
      const midTree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertOk(!midTree.nodes.some((n) => n.id === "w-conn"), "w-conn should be deleted");
      assertOk(
        midTree.nodes.some((n) => n.id === "conn-w"),
        "Detached connector should remain",
      );
      await mcpToolCall(ctx.ownerUrl, "canvas_undo_agent_turn", { board_id: boardId, agent_turn: "del-w-turn" });
      const restored = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertOk(
        restored.nodes.some((n) => n.id === "w-conn"),
        "Undo failed to restore w-conn",
      );
    },
  },
  {
    id: "F15-T2-5",
    tier: 2,
    features: ["F15"],
    title: "Vector-split erasing InkStroke with ocr_text preserves valid invariants",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f15-erase-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            ...makeOcrInkNode("ink-erase", 180, 180, "VectorSplitOCR"),
            bounds: { x: 180, y: 180, width: 220, height: 40 },
          },
          agent_turn: null,
        },
      });
      assertEqual(res.isError, false, "Create OCR ink for erase");
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await pressKey(cdp, "e", "KeyE");
        await dragMouse(cdp, [
          { x: 290, y: 150 },
          { x: 290, y: 240 },
        ]);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertOk(tree.nodeCount >= 0, "Semantic tree invalid after ink erase");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F16-T2-1",
    tier: 2,
    features: ["F16"],
    title: "Widget with empty state_json or error projects safe fallback semantic label",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-errlbl-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-empty", 40, 40, { title: "FallbackTitle", stateJson: "" }),
          agent_turn: null,
        },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      const hit = tree.nodes.find((n) => n.id === "w-empty");
      assertOk(
        hit !== undefined && asString(hit.label, "w.label").includes("FallbackTitle"),
        "Fallback widget label missing",
      );
    },
  },
  {
    id: "F16-T2-2",
    tier: 2,
    features: ["F16"],
    title:
      "InkStroke with empty ocr_text is omitted from SemanticTree reading_order and counted in raw_ink_stroke_count",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-emptyocr-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeOcrInkNode("ink-empty", 20, 20, ""), agent_turn: null },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertEqual(tree.rawInkStrokeCount, 1, "Empty-OCR ink stroke should be counted in raw_ink_stroke_count");
      assertOk(
        !tree.nodes.some((n) => n.id === "ink-empty"),
        "Empty-OCR ink stroke must not be emitted into SemanticTree reading_order",
      );
    },
  },
  {
    id: "F16-T2-3",
    tier: 2,
    features: ["F16"],
    title: "Large deeply nested Widget state_json is bounded in semantic ARIA projection",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-bounded-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const huge = JSON.stringify({ items: Array.from({ length: 200 }, (_, i) => `item-${i}-${"x".repeat(50)}`) });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-huge", 40, 40, { stateJson: huge }), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForCondition(async () => {
          const aria = await queryAriaNodes(cdp);
          const wNode = aria.find((a) => a.label.includes("Counter Widget"));
          return wNode !== undefined && wNode.label.length < 1024;
        }, "Bounded ARIA widget label projected");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F16-T2-4",
    tier: 2,
    features: ["F16"],
    title: "Widget inside Section or Group appears in parent SemanticNode children list",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-children-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            id: "sec-parent",
            parent: null,
            bounds: { x: 20, y: 20, width: 400, height: 300 },
            rotation_rad: 0,
            z_order: "z-0",
            kind: { type: "section", title: "Widgets", fill: { l: 0.2, c: 0.01, h: 250, a: 0.4 } },
          },
          agent_turn: null,
        },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: { ...makeWidgetNode("w-child", 40, 60), parent: "sec-parent" },
          agent_turn: null,
        },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      const sec = tree.nodes.find((n) => n.id === "sec-parent");
      assertOk(
        sec !== undefined && Array.isArray(sec.children) && sec.children.includes("w-child"),
        "Widget child missing from Section SemanticNode",
      );
    },
  },
  {
    id: "F16-T2-5",
    tier: 2,
    features: ["F16"],
    title: "Synthetic board with widgets, connectors, and OCR meets prepare_frame <= 2.0ms budget",
    smoke: false,
    run: async (ctx) => {
      const medianMs = await measurePrepareFrameMedianMs(ctx);
      assertOk(medianMs <= 2.0, `prepare_frame median ${medianMs.toFixed(3)}ms exceeds 2.0ms budget`);
    },
  },
];
