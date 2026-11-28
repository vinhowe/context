import { httpJson } from "./e2e-clients.ts";
import { asArray, asBoolean, asRecord, assertEqual, assertOk, asString, isRecord, type TestCase } from "./e2e-types.ts";

export const TIER1_MULTIBOARD: TestCase[] = [
  {
    id: "F2-T1-1",
    tier: 1,
    features: ["F2"],
    title: "Default home board exists on fresh DB boot",
    smoke: true,
    run: async (ctx) => {
      const health = await httpJson(`${ctx.ownerUrl}/health`);
      assertEqual(health.status, 200, "GET /health status");
      const h = asRecord(health.body, "health");
      assertEqual(asBoolean(h.ok, "health.ok"), true, "health.ok");
      assertEqual(asString(h.default_board, "health.default_board"), "home", "default_board");

      const boardsRes = await httpJson(`${ctx.ownerUrl}/api/boards`);
      assertEqual(boardsRes.status, 200, "GET /api/boards status");
      const boards = asArray(asRecord(boardsRes.body, "boardsRes").boards, "boards");
      const hasHome = boards.some((b) => isRecord(b) && b.id === "home");
      assertOk(hasHome, "Expected 'home' board in /api/boards");
    },
  },
  {
    id: "F2-T1-2",
    tier: 1,
    features: ["F2"],
    title: "Create folder via POST /api/folders and list it",
    smoke: false,
    run: async (ctx) => {
      const created = await httpJson(`${ctx.ownerUrl}/api/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Engineering" }),
      });
      assertOk(created.status === 200 || created.status === 201, `POST /api/folders status=${created.status}`);
      const folder = asRecord(created.body, "folder");
      const folderId = asString(folder.id ?? asRecord(folder.folder ?? {}, "folder").id, "folder.id");
      assertOk(folderId.length > 0, "Expected non-empty folder id");

      const listRes = await httpJson(`${ctx.ownerUrl}/api/folders`);
      assertEqual(listRes.status, 200, "GET /api/folders status");
      const list = asArray(asRecord(listRes.body, "foldersBody").folders, "folders");
      assertOk(
        list.some((f) => isRecord(f) && f.id === folderId),
        "Folder missing from GET /api/folders",
      );
    },
  },
  {
    id: "F2-T1-3",
    tier: 1,
    features: ["F2"],
    title: "Create board with parent_folder_id and tags persists across restart",
    smoke: false,
    run: async (ctx) => {
      const fRes = await httpJson(`${ctx.ownerUrl}/api/folders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Product" }),
      });
      assertOk(fRes.status === 200 || fRes.status === 201, "create folder");
      const folderId = asString(asRecord(fRes.body, "folder").id, "folder.id");

      const bRes = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Roadmap Q4", parent_folder_id: folderId, tags: ["design", "q4"] }),
      });
      assertOk(bRes.status === 200 || bRes.status === 201, `POST /api/boards status=${bRes.status}`);
      const boardId = asString(asRecord(bRes.body, "board").id, "board.id");

      await ctx.restartServer();
      const listRes = await httpJson(`${ctx.ownerUrl}/api/boards`);
      const boards = asArray(asRecord(listRes.body, "boards").boards, "boards");
      const hit = boards.find((b) => isRecord(b) && b.id === boardId);
      assertOk(isRecord(hit) && hit.parent_folder_id === folderId, "Board folder did not persist across restart");
    },
  },
  {
    id: "F2-T1-4",
    tier: 1,
    features: ["F2"],
    title: "Rename board and update tags via PATCH /api/boards/:id",
    smoke: false,
    run: async (ctx) => {
      const created = await httpJson(`${ctx.ownerUrl}/api/boards`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Draft Spec", tags: ["v1"] }),
      });
      const boardId = asString(asRecord(created.body, "board").id, "board.id");
      const patched = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(boardId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Final Spec", tags: ["v2", "ship"] }),
      });
      assertEqual(patched.status, 200, "PATCH /api/boards/:id status");
      const boards = asArray(asRecord((await httpJson(`${ctx.ownerUrl}/api/boards`)).body, "b").boards, "boards");
      const hit = boards.find((b) => isRecord(b) && b.id === boardId);
      assertOk(isRecord(hit) && hit.name === "Final Spec", "Board rename not reflected");
    },
  },
  {
    id: "F2-T1-5",
    tier: 1,
    features: ["F2"],
    title: "Move board between folders and back to root",
    smoke: false,
    run: async (ctx) => {
      const f1 = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/folders`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "FolderA" }),
            })
          ).body,
          "f1",
        ).id,
        "f1.id",
      );
      const f2 = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/folders`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "FolderB" }),
            })
          ).body,
          "f2",
        ).id,
        "f2.id",
      );
      const bid = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/boards`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "Movable", parent_folder_id: f1 }),
            })
          ).body,
          "b",
        ).id,
        "b.id",
      );

      const move2 = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(bid)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_folder_id: f2 }),
      });
      assertEqual(move2.status, 200, "Move board to FolderB");
      const rootRes = await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(bid)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ parent_folder_id: null }),
      });
      assertEqual(rootRes.status, 200, "Move board to root");
    },
  },
  {
    id: "F2-T1-6",
    tier: 1,
    features: ["F2"],
    title: "Archive and delete board plus rename and delete folder",
    smoke: false,
    run: async (ctx) => {
      const fid = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/folders`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "TempFolder" }),
            })
          ).body,
          "f",
        ).id,
        "f.id",
      );
      const bid = asString(
        asRecord(
          (
            await httpJson(`${ctx.ownerUrl}/api/boards`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ name: "TempBoard", parent_folder_id: fid }),
            })
          ).body,
          "b",
        ).id,
        "b.id",
      );

      assertEqual(
        (
          await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(bid)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ archived: true }),
          })
        ).status,
        200,
        "archive board",
      );
      assertEqual(
        (await httpJson(`${ctx.ownerUrl}/api/boards/${encodeURIComponent(bid)}`, { method: "DELETE" })).status,
        200,
        "delete board",
      );
      assertEqual(
        (
          await httpJson(`${ctx.ownerUrl}/api/folders/${encodeURIComponent(fid)}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "RenamedTemp" }),
          })
        ).status,
        200,
        "rename folder",
      );
      assertEqual(
        (await httpJson(`${ctx.ownerUrl}/api/folders/${encodeURIComponent(fid)}`, { method: "DELETE" })).status,
        200,
        "delete folder",
      );
    },
  },
];
