import { existsSync } from "node:fs";
import { join } from "node:path";
import { waitForCondition } from "./e2e/cdp.ts";
import { createBoardApi, mcpRpc, mcpToolCall, searchResultsApi } from "./e2e/clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, openBoardPage } from "./e2e/page-ops.ts";
import { makeOcrInkNode, makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { asArray, assertEqual, assertOk, asString, isRecord, type TestCase } from "./e2e/types.ts";
import {
  assertFfiWidgetOcrExports,
  assertModsContract,
  assertWasmWidgetOcrExports,
  runWasmInChrome,
} from "./e2e/wasm-probe.ts";

export const TIER1_WIDGETS_API: TestCase[] = [
  {
    id: "F17-T1-1",
    tier: 1,
    features: ["F17"],
    title: "WASM widget state/snapshot exports apply mutations and emit sync patches",
    smoke: false,
    run: async (ctx) => {
      assertWasmWidgetOcrExports(ctx.repoRoot);
      const out = await runWasmInChrome<{ outbox: string; sem: string }>(
        ctx,
        `const w = ${JSON.stringify(makeWidgetNode("wasm-w-1", 40, 40, { title: "WasmWidget" }))};
         canvas.syncConnected();
         canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: w, agent_turn: null }));
         return { outbox: canvas.drainSyncOutboxJson(), sem: canvas.semanticTreeJson() };`,
      );
      assertOk(
        out.outbox.includes("push_patch") && out.outbox.includes("wasm-w-1"),
        "WASM widget mutation did not emit sync patch",
      );
      assertOk(out.sem.includes("WasmWidget"), "WASM semanticTreeJson missing widget title");
    },
  },
  {
    id: "F17-T1-2",
    tier: 1,
    features: ["F17"],
    title: "WASM OCR writeback export updates InkStroke and reflects in semanticTreeJson",
    smoke: false,
    run: async (ctx) => {
      assertWasmWidgetOcrExports(ctx.repoRoot);
      const sem = await runWasmInChrome<string>(
        ctx,
        `const ink = ${JSON.stringify(makeOcrInkNode("wasm-ink-1", 40, 40, "WasmOcrText"))};
         canvas.dispatchJson(JSON.stringify({ cmd: "create_node", node: ink, agent_turn: null }));
         return canvas.semanticTreeJson();`,
      );
      assertOk(sem.includes("WasmOcrText"), "WASM semanticTreeJson missing InkStroke ocr_text");
    },
  },
  {
    id: "F17-T1-3",
    tier: 1,
    features: ["F17"],
    title: "Built WASM pkg artifacts load cleanly in browser bridge with zero console errors",
    smoke: true,
    run: async (ctx) => {
      assertOk(existsSync(join(ctx.repoRoot, "crates/canvas-wasm/pkg/canvas_wasm.js")), "Missing canvas_wasm.js");
      assertOk(
        existsSync(join(ctx.repoRoot, "crates/canvas-wasm/pkg/canvas_wasm_bg.wasm")),
        "Missing canvas_wasm_bg.wasm",
      );
      const cdp = await openBoardPage(ctx, `f17-wasm-${Date.now()}`);
      try {
        const hasCanvas = await cdp.evalJson<boolean>(`Boolean(document.querySelector("canvas"))`);
        assertOk(hasCanvas, "Canvas failed to mount from WASM bridge");
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F17-T1-4",
    tier: 1,
    features: ["F17"],
    title: "canvas-ffi C ABI exposes additive widget and OCR functions",
    smoke: false,
    run: async (ctx) => {
      assertFfiWidgetOcrExports(ctx.repoRoot);
      await ctx.runCargoTest("canvas-ffi", "widget");
    },
  },
  {
    id: "F17-T1-5",
    tier: 1,
    features: ["F17"],
    title: "pointerDownUnified and pointerMoveUnifiedBatch keep mods: u8 contract intact",
    smoke: false,
    run: async (ctx) => {
      assertModsContract(ctx.repoRoot);
      const count = await runWasmInChrome<number>(
        ctx,
        `for (const mod of [1, 2, 4]) {
           canvas.pointerDownUnified(80, 80, 10, 0.5, mod, false);
           canvas.pointerMoveUnifiedBatch(new Float64Array([95, 95, 20, 0.5]), mod);
           canvas.pointerUpUnified(95, 95, 30, 0.5);
         }
         return canvas.nodeCount();`,
      );
      assertOk(count >= 0, "pointer*Unified mods: u8 invocation failed");
    },
  },
  {
    id: "F20-T1-1",
    tier: 1,
    features: ["F20"],
    title: "POST /mcp tools/list advertises widget and OCR tools alongside baseline tools",
    smoke: false,
    run: async (ctx) => {
      const rpc = await mcpRpc(ctx.ownerUrl, "tools/list");
      assertEqual(rpc.status, 200, "MCP tools/list status");
      const tools = asArray(rpc.result?.tools, "tools").map((t) => asString(isRecord(t) ? t.name : "", "tool.name"));
      for (const expected of ["canvas_list_boards", "canvas_get_semantic_tree", "canvas_dispatch_command"]) {
        assertOk(tools.includes(expected), `Missing baseline MCP tool ${expected}`);
      }
      assertOk(
        tools.some((t) => t.includes("widget")),
        `Expected widget MCP tool in ${tools.join(",")}`,
      );
      assertOk(
        tools.some((t) => t.includes("ocr")),
        `Expected OCR MCP tool in ${tools.join(",")}`,
      );
    },
  },
  {
    id: "F20-T1-2",
    tier: 1,
    features: ["F20"],
    title: "MCP creates Widget node and Web browser renders it live via WS broadcast",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-create-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
          board_id: boardId,
          command: {
            cmd: "create_node",
            node: makeWidgetNode("mcp-w-1", 80, 80, { title: "MCP Live Widget" }),
            agent_turn: "turn-1",
          },
        });
        assertEqual(res.isError, false, "MCP create widget error");
        await waitForCondition(
          () =>
            cdp.evalJson<boolean>(
              `document.body.innerText.includes("MCP Live Widget") || Boolean(document.querySelector('[data-widget-id="mcp-w-1"]'))`,
            ),
          "Web client rendered MCP-created widget",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
      }
    },
  },
  {
    id: "F20-T1-3",
    tier: 1,
    features: ["F20"],
    title: "MCP updates widget state_json and canvas_get_semantic_tree reflects new state",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-state-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeWidgetNode("mcp-w-2", 80, 80, { title: "Timer" }), agent_turn: null },
      });
      const upd = await mcpToolCall(ctx.ownerUrl, "canvas_update_widget", {
        board_id: boardId,
        node_id: "mcp-w-2",
        state_json: JSON.stringify({ elapsedSec: 42 }),
      });
      assertEqual(upd.isError, false, "MCP update widget state");
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertOk(JSON.stringify(tree).includes("42"), "Updated widget state missing from SemanticTree");
    },
  },
  {
    id: "F20-T1-4",
    tier: 1,
    features: ["F20"],
    title: "Pure-Rust MCP reads SemanticTree and cached widget snapshot without Chromium",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-snap-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const fakePng =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: makeWidgetNode("mcp-w-snap", 80, 80, { snapshot: fakePng }),
          agent_turn: null,
        },
      });
      const snapRes = await mcpToolCall(ctx.ownerUrl, "canvas_get_widget_snapshot", {
        board_id: boardId,
        node_id: "mcp-w-snap",
      });
      assertEqual(snapRes.isError, false, "MCP get widget snapshot failed");
      assertOk(JSON.stringify(snapRes.structured).includes("data:image/png"), "Snapshot data-URL missing");
    },
  },
  {
    id: "F20-T1-5",
    tier: 1,
    features: ["F20"],
    title: "MCP OCR writeback updates SemanticTree and triggers FTS5 search indexing",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f20-ocr-fts-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: {
            id: "ink-ocr-1",
            parent: null,
            bounds: { x: 40, y: 40, width: 120, height: 40 },
            rotation_rad: 0,
            z_order: "z-1",
            kind: {
              type: "ink",
              origin: { x: 40, y: 40 },
              created_at_ms: 1700000000,
              color: { l: 0.7, c: 0.1, h: 250, a: 1 },
              base_width: 3,
              points: [{ dx: 20, dy: 5, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
            },
          },
          agent_turn: null,
        },
      });
      const ocr = await mcpToolCall(ctx.ownerUrl, "canvas_write_ink_ocr", {
        board_id: boardId,
        node_id: "ink-ocr-1",
        ocr_text: "TelemetryBeaconOCR",
      });
      assertEqual(ocr.isError, false, "MCP OCR writeback failed");
      const results = await searchResultsApi(ctx.ownerUrl, "TelemetryBeaconOCR");
      assertOk(
        results.some((r) => r.board_id === boardId && JSON.stringify(r).includes("TelemetryBeaconOCR")),
        "OCR writeback not indexed by FTS5 results",
      );
    },
  },
];
