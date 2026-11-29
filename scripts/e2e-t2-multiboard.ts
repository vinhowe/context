import { createBoardApi, createFolderApi, httpJson, mcpToolCall, searchResultsApi } from "./e2e-clients.ts";
import { makeCardNode } from "./e2e-page-ops.ts";
import { asArray, asRecord, assertEqual, assertOk, asString, isRecord, type TestCase } from "./e2e-types.ts";

export const TIER2_MULTIBOARD: TestCase[] = [
  {
    id: "F2-T2-1",
    tier: 2,
    features: ["F2"],
    title: "Empty or whitespace-only board or folder name returns 400 validation error",
    smoke: false,
    run: async (ctx) => {
      const b = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "   " }),
      });
      const f = await httpJson(`${ctx.ownerUrl}/api/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "" }),
      });
      assertEqual(b.status, 400, "Empty board name status");
      assertEqual(f.status, 400, "Empty folder name status");
    },
  },
  {
    id: "F2-T2-2",
    tier: 2,
    features: ["F2"],
    title: "Referencing non-existent parent_folder_id is rejected cleanly",
    smoke: false,
    run: async (ctx) => {
      const res = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "OrphanBoard", parent_folder_id: "missing-folder-999" }),
      });
      assertOk(res.status === 400 || res.status === 404, `Expected 400/404 for invalid folder, got ${res.status}`);
    },
  },
  {
    id: "F2-T2-3",
    tier: 2,
    features: ["F2"],
    title: "Deleting non-existent, invalid, or already-deleted board returns clean error without crash",
    smoke: false,
    run: async (ctx) => {
      const missing = await httpJson(`${ctx.ownerUrl}/api/boards/does-not-exist-999`, { method: "DELETE" });
      assertEqual(missing.status, 404, "Delete missing board status");
      const invalid = await httpJson(`${ctx.ownerUrl}/api/boards/invalid..id`, { method: "DELETE" });
      assertEqual(invalid.status, 400, "Delete invalid board id status");
      const temp = await createBoardApi(ctx.ownerUrl, { title: "DisposableDelBoard" });
      const tempId = asString(temp.id, "temp.id");
      const firstDel = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(tempId)}`, { method: "DELETE" });
      assertEqual(firstDel.status, 200, "First delete of disposable board status");
      const secondDel = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(tempId)}`, {
        method: "DELETE",
      });
      assertEqual(secondDel.status, 404, "Second delete of disposable board status");
      assertEqual((await httpJson(`${ctx.ownerUrl}/health`)).status, 200, "Server healthy after delete edge cases");
    },
  },
  {
    id: "F2-T2-4",
    tier: 2,
    features: ["F2"],
    title: "Unicode, emoji, max-len (<=128) roundtrip safely and >128 chars returns 400",
    smoke: false,
    run: async (ctx) => {
      const validTitle = `日本語🚀-${"x".repeat(115)}`;
      const created = await createBoardApi(ctx.ownerUrl, { title: validTitle, tags: ["αβγ", "tag-2"] });
      const id = asString(created.id, "b.id");
      const list = asArray(asRecord((await httpJson(`${ctx.ownerUrl}/api/boards`)).body, "list").boards, "boards");
      const hit = list.find((b) => isRecord(b) && b.id === id);
      assertOk(isRecord(hit) && asString(hit.title, "hit.title").includes("日本語🚀"), "Unicode title corrupted");
      const overMax = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: `日本語🚀-${"x".repeat(200)}` }),
      });
      assertEqual(overMax.status, 400, "Expected 400 when board title exceeds MAX_TITLE_LEN=128");
    },
  },
  {
    id: "F2-T2-5",
    tier: 2,
    features: ["F2"],
    title: "Deleting non-empty folder leaves child boards accessible without dangling folder",
    smoke: false,
    run: async (ctx) => {
      const fid = asString((await createFolderApi(ctx.ownerUrl, { name: "NonEmptyFolder" })).id, "f.id");
      const bid = asString(
        (await createBoardApi(ctx.ownerUrl, { title: "ChildBoard", parent_folder_id: fid })).id,
        "b.id",
      );
      const del = await httpJson(`${ctx.ownerUrl}/api/folders/${encodeURIComponent(fid)}`, { method: "DELETE" });
      assertEqual(del.status, 200, "Delete non-empty folder status");
      const list = asArray(asRecord((await httpJson(`${ctx.ownerUrl}/api/boards`)).body, "list").boards, "boards");
      const hit = list.find((b) => isRecord(b) && b.id === bid);
      assertOk(
        isRecord(hit) && (hit.parent_folder_id === null || hit.parent_folder_id === undefined),
        "Dangling parent_folder_id after folder delete",
      );
    },
  },
  {
    id: "F3-T2-1",
    tier: 2,
    features: ["F3"],
    title: "Deleting card removes its terms from FTS5 search results",
    smoke: false,
    run: async (ctx) => {
      const nid = `fts-del-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "create_node", node: makeCardNode(nid, 80, 80), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nid,
        insert_text: "EphemeralCobaltToken",
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "delete_nodes", ids: [nid], agent_turn: null },
      });
      const results = await searchResultsApi(ctx.ownerUrl, "EphemeralCobaltToken");
      assertOk(!JSON.stringify(results).includes("EphemeralCobaltToken"), "Deleted card still in FTS5 results");
    },
  },
  {
    id: "F3-T2-2",
    tier: 2,
    features: ["F3"],
    title: "FTS5 special syntax characters are sanitized without SQLite 500 error",
    smoke: false,
    run: async (ctx) => {
      for (const q of ['"foo*" OR NOT (bar:)', "' OR 1=1 --", "***", "col:val"]) {
        const res = await httpJson(`${ctx.ownerUrl}/api/search?q=${encodeURIComponent(q)}`);
        assertEqual(res.status, 200, `Expected 200 for FTS query ${q}`);
      }
    },
  },
  {
    id: "F3-T2-3",
    tier: 2,
    features: ["F3"],
    title: "Empty or whitespace-only FTS5 query returns 200 cleanly",
    smoke: false,
    run: async (ctx) => {
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/search?q=`)).status, 200, "empty q");
      assertEqual((await httpJson(`${ctx.ownerUrl}/api/search?q=%20%20%20`)).status, 200, "whitespace q");
    },
  },
  {
    id: "F3-T2-4",
    tier: 2,
    features: ["F3"],
    title: "CJK, accented UTF-8, and LaTeX tokens index cleanly in FTS5",
    smoke: false,
    run: async (ctx) => {
      const nid = `fts-utf8-${Date.now()}`;
      await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
        board_id: "home",
        command: { cmd: "create_node", node: makeCardNode(nid, 80, 180), agent_turn: null },
      });
      await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
        board_id: "home",
        node_id: nid,
        insert_text: "Café Schrödinger 東京 $E = mc^2$",
      });
      const results = await searchResultsApi(ctx.ownerUrl, "Schrödinger");
      assertOk(JSON.stringify(results).includes("Schrödinger"), "UTF-8 token missed by FTS5 results");
    },
  },
  {
    id: "F3-T2-5",
    tier: 2,
    features: ["F3"],
    title: "Multi-board FTS5 ranking searches across 5+ boards and respects archive status",
    smoke: false,
    run: async (ctx) => {
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) {
        const b = asString((await createBoardApi(ctx.ownerUrl, { title: `MultiRank-${i}` })).id, "b.id");
        ids.push(b);
        await mcpToolCall(ctx.ownerUrl, "canvas_dispatch_command", {
          board_id: b,
          command: { cmd: "create_node", node: makeCardNode(`mr-${i}`, 60, 60), agent_turn: null },
        });
        await mcpToolCall(ctx.ownerUrl, "canvas_edit_card_text", {
          board_id: b,
          node_id: `mr-${i}`,
          insert_text: i === 0 ? "SharedRankKey SharedRankKey" : "SharedRankKey",
        });
      }
      const arch = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(ids[4] ?? "")}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ archived: true }),
      });
      assertEqual(arch.status, 200, "Archive MultiRank-4 status");
      const results = await searchResultsApi(ctx.ownerUrl, "SharedRankKey");
      const titles = results.map((r) => asString(r.board_title, "board_title"));
      assertOk(
        titles.includes("MultiRank-0") && titles.includes("MultiRank-1"),
        "Multi-board FTS5 missed active boards",
      );
      assertOk(
        titles.indexOf("MultiRank-0") < titles.indexOf("MultiRank-1"),
        "MultiRank-0 should rank before MultiRank-1",
      );
      assertOk(!titles.includes("MultiRank-4"), "Archived MultiRank-4 should be excluded from default search");
    },
  },
];
