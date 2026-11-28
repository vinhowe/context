import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import {
  ApiRequestError,
  createBoard,
  createFolder,
  deleteBoard,
  deleteFolder,
  getBoard,
  listBoards,
  listFolders,
  parseBoardSearchHit,
  parseBoardSummary,
  parseFolderSummary,
  searchWorkspace,
  updateBoard,
  updateFolder,
} from "./boards-api.ts";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function sampleBoard(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "brd_123",
    title: "Physics Notes",
    parent_folder_id: null,
    tags: ["physics", "notes"],
    archived: false,
    server_seq: 4,
    node_count: 2,
    created_at_ms: 1_700_000_000_000,
    updated_at_ms: 1_700_000_001_000,
    ...overrides,
  };
}

function sampleFolder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "fld_123",
    name: "Work",
    parent_folder_id: null,
    sort_order: 0,
    board_count: 1,
    created_at_ms: 1_700_000_000_000,
    updated_at_ms: 1_700_000_000_000,
    ...overrides,
  };
}

function mockFetchOnce(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  };
}

void describe("boards-api validators", () => {
  void it("validates BoardSummary, FolderSummary, and BoardSearchHit from unknown", () => {
    const board = parseBoardSummary(sampleBoard({ parent_folder_id: "fld_1" }));
    assert.equal(board.id, "brd_123");
    assert.equal(board.parent_folder_id, "fld_1");
    assert.deepEqual(board.tags, ["physics", "notes"]);

    const folder = parseFolderSummary(sampleFolder());
    assert.equal(folder.name, "Work");
    assert.equal(folder.board_count, 1);

    const hit = parseBoardSearchHit({
      board_id: "home",
      board_title: "Home",
      parent_folder_id: null,
      tags: ["study"],
      archived: false,
      snippet: "kinetic energy",
      rank: -9.5,
    });
    assert.equal(hit.snippet, "kinetic energy");
    assert.equal(hit.rank, -9.5);
  });

  void it("rejects malformed external payloads", () => {
    assert.throws(() => parseBoardSummary(null), ApiRequestError);
    assert.throws(() => parseBoardSummary([]), ApiRequestError);
    assert.throws(() => parseBoardSummary(sampleBoard({ archived: "no" })), ApiRequestError);
    assert.throws(() => parseBoardSummary(sampleBoard({ tags: [123] })), ApiRequestError);
    assert.throws(() => parseFolderSummary(sampleFolder({ sort_order: Number.NaN })), ApiRequestError);
    assert.throws(() => parseBoardSearchHit({ board_id: "home" }), ApiRequestError);
  });
});

void describe("boards-api HTTP endpoints", () => {
  void it("passes query params for listBoards and decodes response", async () => {
    let seenUrl = "";
    mockFetchOnce((url) => {
      seenUrl = url;
      return Response.json({ boards: [sampleBoard()] });
    });
    const list = await listBoards({ folderId: "__root__", tag: "physics", includeArchived: true });
    assert.equal(seenUrl, "/api/boards?folder_id=__root__&tag=physics&include_archived=true");
    assert.equal(list.length, 1);
    assert.equal(list[0]?.id, "brd_123");
  });

  void it("supports getBoard, createBoard, 3-state updateBoard, and deleteBoard", async () => {
    mockFetchOnce((url) => {
      assert.equal(url, "/api/boards/a%2Fb");
      return Response.json({ board: sampleBoard({ id: "a/b" }) });
    });
    assert.equal((await getBoard("a/b")).id, "a/b");

    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/boards");
      assert.equal(init?.method, "POST");
      return Response.json({ board: sampleBoard({ title: "New" }) }, { status: 201 });
    });
    assert.equal((await createBoard({ title: "New" })).title, "New");

    let patchBody = "";
    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/boards/brd_123");
      assert.equal(init?.method, "PATCH");
      patchBody = typeof init.body === "string" ? init.body : "";
      return Response.json({ board: sampleBoard({ parent_folder_id: null }) });
    });
    await updateBoard("brd_123", { parent_folder_id: null });
    assert.equal(patchBody, '{"parent_folder_id":null}');

    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/boards/brd_123");
      assert.equal(init?.method, "DELETE");
      return Response.json({ ok: true, deleted_id: "brd_123" });
    });
    assert.deepEqual(await deleteBoard("brd_123"), { ok: true, deleted_id: "brd_123" });
  });

  void it("supports folder CRUD endpoints", async () => {
    mockFetchOnce(() => Response.json({ folders: [sampleFolder()] }));
    assert.equal((await listFolders())[0]?.id, "fld_123");

    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/folders");
      assert.equal(init?.method, "POST");
      return Response.json({ folder: sampleFolder({ name: "Research" }) }, { status: 201 });
    });
    assert.equal((await createFolder({ name: "Research" })).name, "Research");

    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/folders/fld_123");
      assert.equal(init?.method, "PATCH");
      return Response.json({ folder: sampleFolder({ name: "Renamed" }) });
    });
    assert.equal((await updateFolder("fld_123", { name: "Renamed" })).name, "Renamed");

    mockFetchOnce((url, init) => {
      assert.equal(url, "/api/folders/fld_123");
      assert.equal(init?.method, "DELETE");
      return Response.json({ ok: true, deleted_id: "fld_123" });
    });
    assert.deepEqual(await deleteFolder("fld_123"), { ok: true, deleted_id: "fld_123" });
  });

  void it("passes query params and AbortSignal in searchWorkspace", async () => {
    const ac = new AbortController();
    let seenUrl = "";
    let seenSignal: AbortSignal | null | undefined;
    mockFetchOnce((url, init) => {
      seenUrl = url;
      seenSignal = init?.signal;
      return Response.json({
        query: "energy",
        results: [
          {
            board_id: "home",
            board_title: "Home",
            parent_folder_id: null,
            tags: [],
            archived: false,
            snippet: "energy formula",
            rank: -1.5,
          },
        ],
      });
    });
    const res = await searchWorkspace("energy", { limit: 10, includeArchived: true, folderId: "fld_1" }, ac.signal);
    assert.equal(seenUrl, "/api/search?q=energy&limit=10&include_archived=true&folder_id=fld_1");
    assert.equal(seenSignal, ac.signal);
    assert.equal(res.results.length, 1);
  });

  void it("parses server { error } JSON into ApiRequestError and falls back on non-JSON", async () => {
    mockFetchOnce(() => Response.json({ error: "folder not found" }, { status: 404 }));
    await assert.rejects(
      () => getBoard("missing"),
      (err: unknown) => err instanceof ApiRequestError && err.status === 404 && err.message === "folder not found",
    );

    mockFetchOnce(() => new Response("bad gateway", { status: 502 }));
    await assert.rejects(
      () => listFolders(),
      (err: unknown) => err instanceof ApiRequestError && err.status === 502 && err.message === "Request failed (502)",
    );
  });
});
