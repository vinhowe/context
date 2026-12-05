import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  flattenBoardRows,
  formFocusKey,
  formatTagsInput,
  makeEditBoardForm,
  parseTagsInput,
  queryBoardSwitcher,
  resolveNextFolderFilter,
  resolveSwitcherKeyAction,
  stepSwitcherIndex,
} from "./board-switcher-model.ts";
import type { BoardSummary, FolderSummary } from "./boards-api.ts";

function makeFolder(id: string, name: string, sortOrder = 0): FolderSummary {
  return {
    id,
    name,
    parent_folder_id: null,
    sort_order: sortOrder,
    board_count: 0,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

function makeBoard(
  id: string,
  title: string,
  opts: { folder?: string | null; tags?: string[]; archived?: boolean } = {},
): BoardSummary {
  return {
    id,
    title,
    parent_folder_id: opts.folder ?? null,
    tags: opts.tags ?? [],
    archived: opts.archived ?? false,
    server_seq: 1,
    node_count: 1,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

void describe("board-switcher-model", () => {
  const folders = [makeFolder("fld_work", "Work", 0), makeFolder("fld_life", "Life", 1)];
  const boards = [
    makeBoard("home", "Home", { tags: ["inbox"] }),
    makeBoard("b1", "Roadmap", { folder: "fld_work", tags: ["q4", "planning"] }),
    makeBoard("b2", "Old Plan", { folder: "fld_work", archived: true }),
    makeBoard("b3", "Orphan Board", { folder: "fld_deleted" }),
  ];

  void it("partitions active sections and archived boards across folder scope and query", () => {
    const all = queryBoardSwitcher(boards, folders, { query: "", folderFilter: { kind: "all" } });
    assert.deepEqual(
      all.filtered.map((b) => b.id),
      ["home", "b1", "b3"],
    );
    assert.deepEqual(
      all.archivedBoards.map((b) => b.id),
      ["b2"],
    );

    const work = queryBoardSwitcher(boards, folders, {
      query: "",
      folderFilter: { kind: "folder", folderId: "fld_work" },
    });
    assert.deepEqual(
      work.filtered.map((b) => b.id),
      ["b1"],
    );
    assert.deepEqual(
      work.archivedBoards.map((b) => b.id),
      ["b2"],
    );

    const unfiled = queryBoardSwitcher(boards, folders, { query: "", folderFilter: { kind: "unfiled" } });
    assert.deepEqual(
      unfiled.filtered.map((b) => b.id),
      ["home", "b3"],
    );
    assert.deepEqual(unfiled.archivedBoards, []);

    const byTag = queryBoardSwitcher(boards, folders, { query: "PLANNING", folderFilter: { kind: "all" } });
    assert.deepEqual(
      byTag.filtered.map((b) => b.id),
      ["b1"],
    );
    assert.deepEqual(byTag.archivedBoards, []);

    const archivedMatch = queryBoardSwitcher(boards, folders, { query: "old plan", folderFilter: { kind: "all" } });
    assert.deepEqual(archivedMatch.filtered, []);
    assert.deepEqual(
      archivedMatch.archivedBoards.map((b) => b.id),
      ["b2"],
    );
  });

  void it("groups active boards by folder and flattens optional archived rows in display order", () => {
    const res = queryBoardSwitcher(boards, folders, { query: "", folderFilter: { kind: "all" } });
    assert.equal(res.sections.length, 2);
    assert.equal(res.sections[0]?.kind, "folder");
    assert.equal(res.sections[1]?.kind, "unfiled");
    assert.deepEqual(
      flattenBoardRows(res.sections).map((b) => b.id),
      ["b1", "home", "b3"],
    );
    assert.deepEqual(
      flattenBoardRows(res.sections, res.archivedBoards).map((b) => b.id),
      ["b1", "home", "b3", "b2"],
    );

    const emptyFolder = queryBoardSwitcher([], folders, {
      query: "",
      folderFilter: { kind: "folder", folderId: "fld_life" },
    });
    assert.equal(emptyFolder.sections.length, 1);
    assert.equal(emptyFolder.sections[0]?.boards.length, 0);
  });

  void it("parses and formats tags cleanly", () => {
    assert.deepEqual(parseTagsInput(" physics, , math , physics "), ["physics", "math"]);
    assert.equal(formatTagsInput(["physics", "math"]), "physics, math");
  });

  void it("resolves Vim/keyboard nav without breaking typing in filter or forms", () => {
    assert.deepEqual(resolveSwitcherKeyAction({ key: "j", ctrlKey: false, metaKey: false, altKey: false }, "list"), {
      kind: "move",
      delta: 1,
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "k", ctrlKey: false, metaKey: false, altKey: false }, "list"), {
      kind: "move",
      delta: -1,
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "j", ctrlKey: false, metaKey: false, altKey: false }, "filter"), {
      kind: "none",
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "j", ctrlKey: true, metaKey: false, altKey: false }, "filter"), {
      kind: "move",
      delta: 1,
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "k", ctrlKey: true, metaKey: false, altKey: false }, "filter"), {
      kind: "move",
      delta: -1,
    });
    assert.deepEqual(
      resolveSwitcherKeyAction({ key: "ArrowDown", ctrlKey: false, metaKey: false, altKey: false }, "filter"),
      { kind: "move", delta: 1 },
    );
    assert.deepEqual(
      resolveSwitcherKeyAction({ key: "Enter", ctrlKey: false, metaKey: false, altKey: false }, "filter"),
      { kind: "open" },
    );
    assert.deepEqual(
      resolveSwitcherKeyAction({ key: "Escape", ctrlKey: false, metaKey: false, altKey: false }, "form"),
      { kind: "escape" },
    );
    assert.deepEqual(resolveSwitcherKeyAction({ key: "a", ctrlKey: false, metaKey: false, altKey: false }, "list"), {
      kind: "toggle_archive",
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "a", ctrlKey: false, metaKey: false, altKey: false }, "filter"), {
      kind: "none",
    });
    assert.deepEqual(resolveSwitcherKeyAction({ key: "a", ctrlKey: true, metaKey: false, altKey: false }, "list"), {
      kind: "none",
    });
    assert.equal(stepSwitcherIndex(0, -1, 3), 2);
    assert.equal(stepSwitcherIndex(2, 1, 3), 0);
  });

  void it("does not hijack Enter on focused button targets and resets stale deleted folderFilter", () => {
    assert.deepEqual(
      resolveSwitcherKeyAction(
        { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, isButtonTarget: true },
        "list",
      ),
      { kind: "none" },
    );
    assert.deepEqual(
      resolveSwitcherKeyAction(
        { key: "Enter", ctrlKey: false, metaKey: false, altKey: false, isButtonTarget: false },
        "list",
      ),
      { kind: "open" },
    );
    assert.deepEqual(resolveNextFolderFilter({ kind: "folder", folderId: "fld_gone" }, folders), { kind: "all" });
    assert.deepEqual(resolveNextFolderFilter({ kind: "folder", folderId: "fld_work" }, folders), {
      kind: "folder",
      folderId: "fld_work",
    });
    assert.deepEqual(resolveNextFolderFilter({ kind: "unfiled" }, folders), { kind: "unfiled" });
  });

  void it("derives stable formFocusKey across field edits and distinguishes form targets", () => {
    const editA = makeEditBoardForm(boards[0]!);
    assert.equal(editA.kind, "edit_board");
    assert.equal(editA.tagsText, "inbox");
    const editedTags = { ...editA, tagsText: "inbox, urgent" };
    const movedFolder = { ...editA, folderId: "fld_work" };
    assert.equal(formFocusKey(editA), "edit_board:home");
    assert.equal(formFocusKey(editedTags), formFocusKey(editA));
    assert.equal(formFocusKey(movedFolder), formFocusKey(editA));
    const editB = makeEditBoardForm(boards[1]!);
    assert.notEqual(formFocusKey(editB), formFocusKey(editA));
    assert.equal(formFocusKey({ kind: "create_board", title: "x", folderId: null, tagsText: "" }), "create_board");
    assert.equal(formFocusKey({ kind: "create_folder", name: "Work" }), "create_folder");
    assert.equal(formFocusKey({ kind: "rename_folder", folder: folders[0]!, name: "W" }), "rename_folder:fld_work");
    assert.equal(formFocusKey({ kind: "confirm_delete_board", board: boards[0]! }), "confirm_delete_board:home");
    assert.equal(
      formFocusKey({ kind: "confirm_delete_folder", folder: folders[0]! }),
      "confirm_delete_folder:fld_work",
    );
  });
});
