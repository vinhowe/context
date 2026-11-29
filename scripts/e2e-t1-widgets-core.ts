import { createBoardApi, mcpToolCall } from "./e2e-clients.ts";
import { getMcpSemanticTree, makeCardNode } from "./e2e-page-ops.ts";
import { connectAndHello, extractSnapshotNodeIds } from "./e2e-sync-client.ts";
import { assertEqual, assertOk, type TestCase } from "./e2e-types.ts";

export function makeWidgetNode(
  id: string,
  x: number,
  y: number,
  opts: { title?: string; html?: string; stateJson?: string; snapshot?: string | null } = {},
): Record<string, unknown> {
  return {
    id,
    parent: null,
    bounds: { x, y, width: 280, height: 180 },
    rotation_rad: 0,
    z_order: `z-${id}`,
    kind: {
      type: "widget",
      bundle_id: "ai-widget-v1",
      title: opts.title ?? "Counter Widget",
      html:
        opts.html ??
        "<!doctype html><body><button id='inc'>+1</button><script>window.parent.postMessage({type:'widgetState',state:{count:1}},'*');</script></body>",
      state_json: opts.stateJson ?? JSON.stringify({ count: 0 }),
      snapshot_data_url: opts.snapshot ?? null,
    },
  };
}

export function makeOcrInkNode(id: string, x: number, y: number, ocrText?: string): Record<string, unknown> {
  return {
    id,
    parent: null,
    bounds: { x, y, width: 140, height: 40 },
    rotation_rad: 0,
    z_order: `z-${id}`,
    kind: {
      type: "ink",
      origin: { x, y },
      created_at_ms: 1700000000,
      color: { l: 0.7, c: 0.1, h: 250, a: 1 },
      base_width: 3,
      points: [{ dx: 20, dy: 5, dt_ms: 16, pressure: 0.5, tilt_x: 0, tilt_y: 0 }],
      ...(ocrText !== undefined ? { ocr_text: ocrText } : {}),
    },
  };
}

export function makeBoundConnector(id: string, startId: string, endId: string): Record<string, unknown> {
  return {
    id,
    parent: null,
    bounds: { x: 0, y: 0, width: 100, height: 40 },
    rotation_rad: 0,
    z_order: `z-${id}`,
    kind: {
      type: "connector",
      start: { kind: "bound", node_id: startId, anchor: [1, 0.5] },
      end: { kind: "bound", node_id: endId, anchor: [0, 0.5] },
      color: { l: 0.7, c: 0.1, h: 250, a: 1 },
      stroke_width: 2,
      start_cap: "none",
      end_cap: "arrow",
    },
  };
}

export const TIER1_WIDGETS_CORE: TestCase[] = [
  {
    id: "F15-T1-1",
    tier: 1,
    features: ["F15"],
    title: "NodeKind::Widget serializes runtime/title/html/snapshot fields via schema and WS",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "widget");
      const boardId = `f15-widget-${Date.now()}`;
      const { client } = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "schema-w" });
      try {
        const wid = `wid-${Date.now()}`;
        client.sendJson({
          type: "push_patch",
          op_id: { client: "schema-w", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeWidgetNode(wid, 60, 60) }],
            inverse: [{ op: "remove", data: wid }],
            agent_turn: null,
          },
        });
        const msg = await client.waitForMsg((m) => m.type === "committed");
        assertOk(JSON.stringify(msg.raw).includes("Counter Widget"), "Committed Widget missing title");
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F15-T1-2",
    tier: 1,
    features: ["F15"],
    title: "InkStroke serializes ocr_text and OCR metadata cleanly",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "ink");
      const boardId = `f15-ink-${Date.now()}`;
      const { client } = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "schema-ink" });
      try {
        const nid = `ink-${Date.now()}`;
        client.sendJson({
          type: "push_patch",
          op_id: { client: "schema-ink", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeOcrInkNode(nid, 40, 40, "Architecture Note") }],
            inverse: [{ op: "remove", data: nid }],
            agent_turn: null,
          },
        });
        const msg = await client.waitForMsg((m) => m.type === "committed");
        assertOk(JSON.stringify(msg.raw).includes("Architecture Note"), "Committed InkStroke missing ocr_text");
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F15-T1-3",
    tier: 1,
    features: ["F15"],
    title: "Node::has_valid_geometry validates Widget bounds and rotation exhaustively",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-schema", "geometry");
      const boardId = `f15-geom-${Date.now()}`;
      await createBoardApi(ctx.ownerUrl, { id: boardId, title: boardId });
      const res = await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: boardId,
        command: {
          cmd: "create_node",
          node: { ...makeWidgetNode("bad-geom", 0, 0), bounds: { x: 0, y: 0, width: 0, height: -5 } },
          agent_turn: null,
        },
      });
      assertEqual(res.isError, true, "Zero/negative Widget bounds must be rejected");
    },
  },
  {
    id: "F15-T1-4",
    tier: 1,
    features: ["F15"],
    title: "BoardDoc::check_invariants passes with mixed Widget, OCR Ink, Card, Group, Connector",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-sync", "invariant");
      const boardId = `f15-inv-${Date.now()}`;
      const { client } = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "inv-1" });
      try {
        client.sendJson({
          type: "push_patch",
          op_id: { client: "inv-1", seq: 1 },
          patch: {
            ops: [
              { op: "upsert", data: makeWidgetNode("w-inv", 40, 40) },
              { op: "upsert", data: makeOcrInkNode("ink-inv", 40, 260, "InvariantOCR") },
              { op: "upsert", data: makeCardNode("c-inv", 380, 40) },
              { op: "upsert", data: makeBoundConnector("conn-inv", "w-inv", "c-inv") },
            ],
            inverse: [],
            agent_turn: null,
          },
        });
        await client.waitForMsg((m) => m.type === "committed");
        client.sendJson({
          type: "push_patch",
          op_id: { client: "inv-1", seq: 2 },
          patch: { ops: [{ op: "remove", data: "w-inv" }], inverse: [], agent_turn: null },
        });
        await client.waitForMsg((m) => m.type === "committed" && JSON.stringify(m.raw).includes("w-inv"));
        const tree = await getMcpSemanticTree(ctx.ownerUrl, boardId);
        const ids = tree.nodes.map((n) => n.id);
        assertOk(ids.includes("c-inv") && ids.includes("ink-inv"), "Mixed board nodes lost after widget delete");
      } finally {
        client.close();
      }
    },
  },
  {
    id: "F15-T1-5",
    tier: 1,
    features: ["F15"],
    title: "canvas-sync dst chaos fuzzer converges across peers with Widget and OCR mutations",
    smoke: false,
    run: async (ctx) => {
      await ctx.runCargoTest("canvas-sync", "dst");
      const boardId = `f15-dst-${Date.now()}`;
      const peerA = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "dst-a" });
      const peerB = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "dst-b" });
      try {
        peerA.client.sendJson({
          type: "push_patch",
          op_id: { client: "dst-a", seq: 1 },
          patch: { ops: [{ op: "upsert", data: makeWidgetNode("dst-w", 40, 40) }], inverse: [], agent_turn: null },
        });
        peerB.client.sendJson({
          type: "push_patch",
          op_id: { client: "dst-b", seq: 1 },
          patch: {
            ops: [{ op: "upsert", data: makeOcrInkNode("dst-ink", 360, 40, "DstOCR") }],
            inverse: [],
            agent_turn: null,
          },
        });
        await peerA.client.waitForMsg((m) => m.type === "committed");
        await peerB.client.waitForMsg((m) => m.type === "committed");
        const peerC = await connectAndHello({ baseUrl: ctx.ownerUrl, boardId, clientId: "dst-c" });
        try {
          const ids = extractSnapshotNodeIds(peerC.snapshot);
          assertOk(ids.includes("dst-w") && ids.includes("dst-ink"), `Missing converged Widget/OCR: ${ids.join(",")}`);
        } finally {
          peerC.client.close();
        }
      } finally {
        peerA.client.close();
        peerB.client.close();
      }
    },
  },
];
