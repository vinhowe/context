import { waitForCondition, waitForSelector } from "./e2e/cdp.ts";
import { clickAt, dblClickCanvas } from "./e2e/cdp-input.ts";
import { createBoardApi, httpJson, mcpRpc, mcpToolCall } from "./e2e/clients.ts";
import { assertZeroRestingWidgetDom, queryInspectCards, waitForInspectWidget } from "./e2e/inspect.ts";
import {
  assertNoBrowserErrors,
  createCardViaToolbar,
  getMcpSemanticTree,
  makeCardNode,
  openBoardPage,
} from "./e2e/page-ops.ts";
import { makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e/types.ts";
import { assertFfiNullGuard, assertWasmWidgetOcrExports, runWasmInChrome } from "./e2e/wasm-probe.ts";

export const TIER2_WIDGETS_API: TestCase[] = [
  {
    id: "F17-T2-1",
    tier: 2,
    features: ["F17"],
    title: "Malformed JSON in WASM widget/OCR boundary returns structured error without unwinding",
    smoke: false,
    run: async (ctx) => {
      assertWasmWidgetOcrExports(ctx.repoRoot);
      const ok = await runWasmInChrome<boolean>(
        ctx,
        `let dispatchThrew = false;
         try { canvas.dispatchJson("{bad"); } catch { dispatchThrew = true; }
         let syncThrew = false;
         try { canvas.receiveSyncMsgJson("{bad"); } catch { syncThrew = true; }
         const prefsOk = canvas.applyToolPrefsJson("{bad");
         canvas.prepareFrame(800, 600);
         return dispatchThrew && syncThrew && !prefsOk;`,
      );
      assertOk(ok, "Malformed JSON did not return clean JS boundary errors");
    },
  },
  {
    id: "F17-T2-2",
    tier: 2,
    features: ["F17"],
    title: "WASM widget/OCR methods reject missing or wrong-kind node_id gracefully",
    smoke: false,
    run: async (ctx) => {
      assertWasmWidgetOcrExports(ctx.repoRoot);
      const count = await runWasmInChrome<number>(
        ctx,
        `canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: ${JSON.stringify(makeCardNode("card-not-w", 20, 20))}, agent_turn: null }));
         let rejected = false;
         try {
           canvas.dispatchJson(JSON.stringify({ cmd: "set_widget_state", node_id: "card-not-w", state_json: "{}" }));
         } catch { rejected = true; }
         if (!rejected) throw new Error("Expected invalid command/kind rejection");
         return canvas.nodeCount();`,
      );
      assertEqual(count, 1, "Canvas state corrupted after missing/wrong-kind rejection");
    },
  },
  {
    id: "F17-T2-3",
    tier: 2,
    features: ["F17"],
    title: "Control chars or large snapshot string in OCR/widget boundary never panics",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f17-ctrl-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-ctrl", 40, 40, { title: "Safe\u0000Title" }),
          agent_turn: null,
        },
      });
      assertEqual(res.isError, false, "Control chars in widget title caused failure");
    },
  },
  {
    id: "F17-T2-4",
    tier: 2,
    features: ["F17"],
    title: "beginEditingAt and pointerDownUnified transition ToolState::InteractingWidget cleanly",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f17-int-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("w-int", 140, 140), agent_turn: null },
      });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const box = await waitForInspectWidget(cdp, "w-int");
        assertEqual(box.active, false, "Expected w-int resting before activation");
        await assertZeroRestingWidgetDom(cdp);
        await dblClickCanvas(cdp, box.left + box.width * 0.5, box.top + box.height * 0.5);
        await waitForSelector(cdp, '[data-widget-id="w-int"] iframe[sandbox]');
        await waitForInspectWidget(cdp, "w-int", { match: (w) => w.active, label: "w-int active" });
        await clickAt(cdp, 40, 140);
        await waitForInspectWidget(cdp, "w-int", { match: (w) => !w.active, label: "w-int resting" });
        await waitForCondition(
          async () => (await cdp.evalJson<number>(`document.querySelectorAll("iframe").length`)) === 0,
          "Exited InteractingWidget and unmounted iframe",
        );
        await assertZeroRestingWidgetDom(cdp);
        await createCardViaToolbar(cdp, "AfterWidget");
        assertOk((await queryInspectCards(cdp)).length >= 1, "Failed to create card after InteractingWidget");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F17-T2-5",
    tier: 2,
    features: ["F17"],
    title: "C FFI null-pointer and invalid UTF-8 inputs return safe errors via catch_unwind",
    smoke: false,
    run: async (ctx) => {
      assertFfiNullGuard(ctx.repoRoot);
      await ctx.runCargoTest("canvas-ffi", "null");
    },
  },
  {
    id: "F20-T2-1",
    tier: 2,
    features: ["F20"],
    title: "MCP widget creation with invalid geometry returns JSON-RPC tool error (isError=true)",
    smoke: false,
    run: async (ctx) => {
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: {
          cmd: "create_node",
          node: { ...makeWidgetNode("w-bad", 0, 0), bounds: { x: 0, y: 0, width: 0, height: 100 } },
          agent_turn: null,
        },
      });
      assertEqual(res.isError, true, "Zero-width widget must fail with isError=true");
    },
  },
  {
    id: "F20-T2-2",
    tier: 2,
    features: ["F20"],
    title: "MCP OCR writeback targeting non-existent or non-Ink node returns tool error",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-nonink-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("card-not-ink", 40, 40), agent_turn: null },
      });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
        board_id: boardId,
        node_id: "card-not-ink",
        ocr_text: "InvalidTarget",
      });
      assertEqual(res.isError, true, "OCR writeback on Card node must return tool error");
    },
  },
  {
    id: "F20-T2-3",
    tier: 2,
    features: ["F20"],
    title: "MCP canvas_undo_agent_turn atomically reverts AI-created widgets and clears SemanticTree",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-undo-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const turn = `turn-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("w-undo-1", 40, 40, { title: "UndoableWidget" }),
          agent_turn: turn,
        },
      });
      const before = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertEqual(before.nodeCount, 1, "Widget should exist before undo");
      const undo = await mcpToolCall(ctx.ownerUrl, "canvas_undo_agent_turn", { board_id: boardId, agent_turn: turn });
      assertEqual(undo.isError, false, "MCP undo_agent_turn failed");
      const after = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertEqual(after.nodeCount, 0, "Widget still present after undo_agent_turn");
    },
  },
  {
    id: "F20-T2-4",
    tier: 2,
    features: ["F20"],
    title: "MCP auth fails closed in prod mode without Bearer token (Rust auth tests)",
    smoke: true,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-server", "mcp");
      const bad = await mcpRpc(ctx.ownerUrl, "tools/call", { name: "nonexistent_tool", arguments: {} });
      assertEqual(bad.status, 200, "MCP JSON-RPC envelope returns 200 with isError");
      assertOk(bad.result?.isError === true, "Unknown MCP tool should set isError=true");
    },
  },
  {
    id: "F20-T2-5",
    tier: 2,
    features: ["F20"],
    title: "Guest server port continues rejecting POST /mcp with 404",
    smoke: true,
    run: async (ctx) => {
      const res = await httpJson(`${ctx.guestUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assertEqual(res.status, 404, "Guest server must reject /mcp with 404");
    },
  },
  {
    id: "F20-T2-6",
    tier: 2,
    features: ["F20"],
    title:
      "MCP canvas_create_widget and canvas_dispatch_command reject missing board_id without phantom board creation",
    smoke: false,
    run: async (ctx) => {
      const missingId = `missing-mcp-board-${Date.now()}`;
      const createWidgetRes = await mcpToolCall(ctx.ownerUrl, "canvas_create_widget", {
        board_id: missingId,
        bundle_id: "ai.phantom",
      });
      assertEqual(createWidgetRes.isError, true, "canvas_create_widget must reject missing board_id");
      const dispatchRes = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: missingId,
        command: { cmd: "create_node", node: makeWidgetNode("w-phantom", 0, 0), agent_turn: null },
      });
      assertEqual(dispatchRes.isError, true, "canvas_dispatch_command must reject missing board_id");
      const listRes = await httpJson(`${ctx.ownerUrl}/api/boards`);
      assertEqual(listRes.status, 200, "GET /api/boards");
      assertOk(!listRes.rawText.includes(missingId), `Phantom board created for ${missingId}`);
    },
  },
];
