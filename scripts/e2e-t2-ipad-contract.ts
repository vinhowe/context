import { setTimeout as delay } from "node:timers/promises";
import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { getMcpSemanticTree } from "./e2e-page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello, extractSnapshotNodeIds } from "./e2e-sync-client.ts";
import { assertEqual, assertOk, asString, type TestCase } from "./e2e-types.ts";

export const TIER2_IPAD_CONTRACT: TestCase[] = [
  {
    id: "F19-T2-1",
    tier: 2,
    features: ["F19"],
    title: "Empty Vision OCR writeback does not overwrite valid OCR text",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-emptyocr-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            id: "ink-keep",
            parent: null,
            bounds: { x: 20, y: 20, width: 100, height: 40 },
            rotation_rad: 0,
            z_order: "z-1",
            kind: {
              type: "ink",
              origin: { x: 20, y: 20 },
              created_at_ms: 1700000000,
              color: { l: 0.7, c: 0.1, h: 250, a: 1 },
              base_width: 3,
              points: [{ dx: 20, dy: 0, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
              ocr_text: "ExistingNote",
            },
          },
          agent_turn: null,
        },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", { board_id: boardId, node_id: "ink-keep", ocr_text: "" });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      const hit = tree.nodes.find((n) => n.id === "ink-keep");
      assertOk(
        hit !== undefined && asString(hit.label, "lbl").includes("ExistingNote"),
        "Empty OCR overwrote existing text",
      );
    },
  },
  {
    id: "F19-T2-2",
    tier: 2,
    features: ["F19"],
    title: "OCR writeback for concurrently erased InkStroke avoids resurrecting zombie node",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-zombie-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            id: "ink-gone",
            parent: null,
            bounds: { x: 20, y: 20, width: 100, height: 40 },
            rotation_rad: 0,
            z_order: "z-1",
            kind: {
              type: "ink",
              origin: { x: 20, y: 20 },
              created_at_ms: 1700000000,
              color: { l: 0.7, c: 0.1, h: 250, a: 1 },
              base_width: 3,
              points: [{ dx: 20, dy: 0, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
            },
          },
          agent_turn: null,
        },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "delete_nodes", ids: ["ink-gone"], agent_turn: null },
      });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
        board_id: boardId,
        node_id: "ink-gone",
        ocr_text: "Zombie",
      });
      assertEqual(res.isError, true, "Deleted ink writeback should report error cleanly");
      const check = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "z-check" });
      try {
        assertEqual(extractSnapshotNodeIds(check.snapshot).includes("ink-gone"), false, "Zombie ink resurrected");
      } finally {
        check.client.close();
      }
    },
  },
  {
    id: "F19-T2-3",
    tier: 2,
    features: ["F19"],
    title: "Invalid widget payload from iPad peer never crashes Web or server sync",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-badw-${Date.now()}`;
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-err" });
      try {
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-err", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode("w-err", 40, 40, { stateJson: "{bad-json" }) }],
            inverse: [],
            agent_turn: null,
          },
        });
        await delay(150);
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        assertEqual(tree.nodeCount, 1, "Widget node should still project safely");
      } finally {
        ipad.client.close();
      }
    },
  },
  {
    id: "F19-T2-4",
    tier: 2,
    features: ["F19"],
    title: "Unactivated widget without snapshot renders declarative fallback cleanly across platforms",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-nosnap-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-nosnap", 40, 40, { title: "NoSnapYet", snapshot: null }),
          agent_turn: null,
        },
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertOk(JSON.stringify(tree).includes("NoSnapYet"), "No-snapshot widget missing from SemanticTree");
    },
  },
  {
    id: "F19-T2-5",
    tier: 2,
    features: ["F19"],
    title: "OCR writeback targeting wrong board_id is rejected cleanly",
    smoke: false,
    run: async (ctx) => {
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
        board_id: "nonexistent-board-xyz",
        node_id: "missing-ink",
        ocr_text: "WrongBoard",
      });
      assertEqual(res.isError, true, "Wrong-board OCR writeback must return tool error");
    },
  },
];
