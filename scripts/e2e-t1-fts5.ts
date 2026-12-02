import { createBoardApi, mcpToolCall, searchResultsApi } from "./e2e/clients.ts";
import { makeCardNode } from "./e2e/page-ops.ts";
import { assertOk, type TestCase } from "./e2e/types.ts";

export const TIER1_FTS5: TestCase[] = [
  {
    id: "F3-T1-1",
    tier: 1,
    features: ["F3"],
    title: "FTS5 indexes newly created card text",
    smoke: false,
    run: async (ctx) => {
      const nodeId = `fts-card-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "create_node", node: makeCardNode(nodeId, 80, 80), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nodeId,
        insert_text: "Quantum Topology Primer",
      });
      const results = await searchResultsApi(ctx.ownerUrl, "Quantum");
      assertOk(
        results.some((r) => r.board_id === "home" && JSON.stringify(r).includes("Quantum")),
        "Expected Quantum hit on home in FTS5 search results",
      );
    },
  },
  {
    id: "F3-T1-2",
    tier: 1,
    features: ["F3"],
    title: "FTS5 updates on card edit and removes superseded term",
    smoke: false,
    run: async (ctx) => {
      const nodeId = `fts-edit-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "create_node", node: makeCardNode(nodeId, 100, 220), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nodeId,
        insert_text: "UniqueAlphaTerm",
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nodeId,
        utf16_start: 0,
        utf16_delete_len: 15,
        insert_text: "UniqueZetaTerm",
      });
      const oldResults = await searchResultsApi(ctx.ownerUrl, "UniqueAlphaTerm");
      const newResults = await searchResultsApi(ctx.ownerUrl, "UniqueZetaTerm");
      assertOk(!JSON.stringify(oldResults).includes("UniqueAlphaTerm"), "Old term still present in FTS5 results");
      assertOk(JSON.stringify(newResults).includes("UniqueZetaTerm"), "New term missing from FTS5 results");
    },
  },
  {
    id: "F3-T1-3",
    tier: 1,
    features: ["F3"],
    title: "FTS5 indexes Section titles",
    smoke: false,
    run: async (ctx) => {
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: {
          cmd: "create_node",
          node: {
            id: `fts-sec-${Date.now()}`,
            parent: null,
            bounds: { x: 400, y: 80, width: 320, height: 220 },
            rotation_rad: 0,
            z_order: "z-sec",
            kind: { type: "section", title: "Microkernel Architecture", fill: { l: 0.2, c: 0.01, h: 250, a: 0.4 } },
          },
          agent_turn: null,
        },
      });
      const results = await searchResultsApi(ctx.ownerUrl, "Microkernel");
      assertOk(JSON.stringify(results).includes("Microkernel"), "Section title missing from FTS5 results");
    },
  },
  {
    id: "F3-T1-4",
    tier: 1,
    features: ["F3"],
    title: "FTS5 matches board name and tags",
    smoke: false,
    run: async (ctx) => {
      await createBoardApi(ctx.ownerUrl, { title: "Observability Telemetry", tags: ["prometheus", "grafana"] });
      const byName = await searchResultsApi(ctx.ownerUrl, "Observability");
      const byTag = await searchResultsApi(ctx.ownerUrl, "prometheus");
      assertOk(
        byName.some((r) => r.board_title === "Observability Telemetry"),
        "Board title missing from FTS5 results",
      );
      assertOk(
        byTag.some((r) => r.board_title === "Observability Telemetry"),
        "Board tag missing from FTS5 results",
      );
    },
  },
  {
    id: "F3-T1-5",
    tier: 1,
    features: ["F3"],
    title: "FTS5 prefix query returns ranked board match",
    smoke: false,
    run: async (ctx) => {
      const nodeId = `fts-prefix-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "create_node", node: makeCardNode(nodeId, 120, 320), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nodeId,
        insert_text: "Isomorphism Invariant",
      });
      const results = await searchResultsApi(ctx.ownerUrl, "Isomorph");
      assertOk(JSON.stringify(results).includes("Isomorphism"), "Prefix search missed Isomorphism in results");
    },
  },
];
