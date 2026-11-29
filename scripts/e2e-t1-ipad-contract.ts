import { setTimeout as delay } from "node:timers/promises";
import { waitForCondition } from "./e2e-cdp.ts";
import { queryAriaNodes } from "./e2e-cdp-input.ts";
import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { assertNoBrowserErrors, getMcpSemanticTree, makeCardNode, openBoardPage } from "./e2e-page-ops.ts";
import { makeOcrInkNode, makeWidgetNode } from "./e2e-t1-widgets-core.ts";
import { connectAndHello, extractSnapshotNodeIds } from "./e2e-sync-client.ts";
import { assertOk, asString, type TestCase } from "./e2e-types.ts";
import { assertFfiWidgetOcrExports } from "./e2e-wasm-probe.ts";

export const TIER1_IPAD_CONTRACT: TestCase[] = [
  {
    id: "F19-T1-1",
    tier: 1,
    features: ["F19"],
    title: "Simulated iPad peer ink + OCR writeback reflects in Web ARIA tree",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-ipad-ocr-${Date.now()}`;
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-1", displayName: "iPad" });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        const inkId = `ipad-ink-${Date.now()}`;
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeOcrInkNode(inkId, 80, 80, "VisionHandwriting") }],
            inverse: [{ op: "remove", data: inkId }],
            agent_turn: null,
          },
        });
        await waitForCondition(
          async () => (await queryAriaNodes(cdp)).some((a) => a.label.includes("VisionHandwriting")),
          "iPad OCR text reflected in Web ARIA",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
        ipad.client.close();
      }
    },
  },
  {
    id: "F19-T1-2",
    tier: 1,
    features: ["F19"],
    title: "Simulated iPad peer widget state + snapshot syncs to Web preview",
    smoke: false,
    run: async (ctx) => {
      const boardId = `f19-ipad-w-${Date.now()}`;
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-1", displayName: "iPad" });
      const cdp = await openBoardPage(ctx, boardId);
      try {
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode("ipad-w-1", 100, 100, { title: "iPadSyncedWidget" }) }],
            inverse: [{ op: "remove", data: "ipad-w-1" }],
            agent_turn: null,
          },
        });
        await waitForCondition(
          () =>
            cdp.evalJson<boolean>(
              `Boolean(document.querySelector('[data-widget-id="ipad-w-1"]')) || document.body.innerText.includes("iPadSyncedWidget")`,
            ),
          "iPad-created widget appeared on Web",
        );
        assertNoBrowserErrors(cdp);
      } finally {
        await cdp.close();
        ipad.client.close();
      }
    },
  },
  {
    id: "F19-T1-3",
    tier: 1,
    features: ["F19"],
    title: "canvas-ffi C ABI matches engine semantics for widget/OCR roundtrip",
    smoke: false,
    run: async (ctx) => {
      assertFfiWidgetOcrExports(ctx.repoRoot);
      await ctx.runCargoTest("canvas-ffi", "ocr");
    },
  },
  {
    id: "F19-T1-4",
    tier: 1,
    features: ["F19"],
    title: "SemanticTree spatial projection contract matches Rust engine tests",
    smoke: true,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-engine", "semantic");
      const boardId = `f19-sem-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: { cmd: "create_node", node: makeCardNode("vo-1", 60, 60), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: boardId,
        node_id: "vo-1",
        insert_text: "VoiceOver Check",
      });
      const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
      assertOk(
        tree.nodes.some((n) => asString(n.label, "label").includes("VoiceOver Check")),
        "VoiceOver semantic node missing",
      );
    },
  },
  {
    id: "F19-T1-5",
    tier: 1,
    features: ["F19"],
    title: "Concurrent Web and simulated iPad WS edits converge cleanly",
    smoke: true,
    run: async (ctx) => {
      const boardId = `f19-converge-${Date.now()}`;
      const web = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "web-1", displayName: "Web" });
      const ipad = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "ipad-1", displayName: "iPad" });
      try {
        web.client.sendJson({
          type: "push_patch",
          op_id: { client: "web-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeCardNode("c-web", 40, 40) }],
            inverse: [{ op: "remove", data: "c-web" }],
            agent_turn: null,
          },
        });
        ipad.client.sendJson({
          type: "push_patch",
          op_id: { client: "ipad-1", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeCardNode("c-ipad", 300, 40) }],
            inverse: [{ op: "remove", data: "c-ipad" }],
            agent_turn: null,
          },
        });
        await delay(250);
        const check = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "verify-1" });
        try {
          const ids = extractSnapshotNodeIds(check.snapshot);
          assertOk(ids.includes("c-web") && ids.includes("c-ipad"), `Missing concurrent nodes: ${ids.join(",")}`);
        } finally {
          check.client.close();
        }
      } finally {
        web.client.close();
        ipad.client.close();
      }
    },
  },
];
