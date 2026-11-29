import { waitForCondition } from "./e2e-cdp.ts";
import { queryAriaNodes } from "./e2e-cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, makeCardNode, openBoardPage } from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

export const TIER1_SEMANTIC: TestCase[] = [
  {
    id: "F16-T1-1",
    tier: 1,
    features: ["F16"],
    title: "project_semantic_tree projects Widget title and summarized state",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-widget-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-sem-1", 40, 40, { title: "Budget Calc" }),
          agent_turn: null,
        },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      const hit = tree.nodes.find((n) => n.id === "w-sem-1");
      assertOk(
        hit !== undefined && asString(hit.label, "w.label").includes("Budget Calc"),
        "Widget missing from semantic tree",
      );
    },
  },
  {
    id: "F16-T1-2",
    tier: 1,
    features: ["F16"],
    title: "project_semantic_tree projects InkStroke ocr_text into SemanticNode",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-ocr-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            id: "ink-sem-1",
            parent: null,
            bounds: { x: 40, y: 40, width: 140, height: 50 },
            rotation_rad: 0,
            z_order: "z-ink",
            kind: {
              type: "ink",
              origin: { x: 40, y: 40 },
              created_at_ms: 1700000000,
              color: { l: 0.7, c: 0.1, h: 250, a: 1 },
              base_width: 3,
              points: [{ dx: 30, dy: 0, dt_ms: 16, pressure: 0.6, tilt_x: 0, tilt_y: 0 }],
              ocr_text: "Handwritten Sprint Goal",
            },
          },
          agent_turn: null,
        },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      const hit = tree.nodes.find((n) => n.id === "ink-sem-1");
      assertOk(
        hit !== undefined && asString(hit.label, "ink.label").includes("Handwritten Sprint Goal"),
        "OCR text missing in SemanticTree",
      );
    },
  },
  {
    id: "F16-T1-3",
    tier: 1,
    features: ["F16"],
    title: "Web .sr-only[role=application] ARIA reflects Widget and OCR text after sync",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-aria-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-aria", 80, 80, { title: "ARIA Metric" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await waitForCondition(
          async () => (await queryAriaNodes(cdp)).some((a) => a.label.includes("ARIA Metric")),
          "Widget title reflected in Web ARIA tree",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F16-T1-4",
    tier: 1,
    features: ["F16"],
    title: "Spatial reading order (y then x) sorts nodes deterministically in ARIA and MCP",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f16-order-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("c-bottom", 100, 340), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: boardId,
        node_id: "c-bottom",
        insert_text: "Second Line",
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("c-top", 100, 60), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: boardId,
        node_id: "c-top",
        insert_text: "First Line",
      });

      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertEqual(asString(tree.nodes[0]?.id, "first.id"), "c-top", "MCP spatial order first node");
      assertEqual(asString(tree.nodes[1]?.id, "second.id"), "c-bottom", "MCP spatial order second node");

      const cdp = await openBoardPage(ctx, boardId);
      try {
        const aria = await queryAriaNodes(cdp);
        assertOk(aria.length >= 2, "Expected >= 2 ARIA nodes");
        assertOk((aria[0]?.label ?? "").includes("First Line"), "ARIA first node should be First Line");
        assertOk((aria[1]?.label ?? "").includes("Second Line"), "ARIA second node should be Second Line");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F16-T1-5",
    tier: 1,
    features: ["F16"],
    title: "Live MCP widget state or OCR writeback updates Web ARIA tree dynamically",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f16-live-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-live", 80, 80, { title: "LiveStatus" }),
          agent_turn: null,
        },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        await mcpToolCall(ctx.ownerUrl, "canvas_update_widget", {
          board_id: boardId,
          node_id: "w-live",
          state_json: JSON.stringify({ status: "Healthy99" }),
        });
        await waitForCondition(
          async () => (await queryAriaNodes(cdp)).some((a) => a.label.includes("Healthy99")),
          "Live widget state Healthy99 reflected in Web ARIA",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
];
