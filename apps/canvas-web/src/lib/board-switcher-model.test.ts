import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterBoards,
  flattenBoardRows,
  formFocusKey,
  formatTagsInput,
  groupBoardsByFolder,
  makeEditBoardForm,
  parseTagsInput,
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

  void it("filters archived, folder scope, and query across title/id/tags", () => {
    const active = filterBoards(boards, folders, {
      query: "",
      folderFilter: { kind: "all" },
      showArchived: false,
    });
    assert.deepEqual(
      active.map((b) => b.id),
      ["home", "b1", "b3"],
    );

    const withArch = filterBoards(boards, folders, {
      query: "",
      folderFilter: { kind: "folder", folderId: "fld_work" },
      showArchived: true,
    });
    assert.deepEqual(
      withArch.map((b) => b.id),
      ["b1", "b2"],
    );

    const unfiled = filterBoards(boards, folders, {
      query: "",
      folderFilter: { kind: "unfiled" },
      showArchived: false,
    });
    assert.deepEqual(
      unfiled.map((b) => b.id),
      ["home", "b3"],
    );

    const byTag = filterBoards(boards, folders, {
      query: "PLANNING",
      folderFilter: { kind: "all" },
      showArchived: false,
    });
    assert.deepEqual(
      byTag.map((b) => b.id),
      ["b1"],
    );
  });

  void it("groups boards by folder and flattens rows in display order", () => {
    const filtered = filterBoards(boards, folders, {
      query: "",
      folderFilter: { kind: "all" },
      showArchived: false,
    });
    const sections = groupBoardsByFolder(filtered, folders, { kind: "all" });
    assert.equal(sections.length, 2);
    assert.equal(sections[0]?.kind, "folder");
    assert.equal(sections[1]?.kind, "unfiled");
    assert.deepEqual(
      flattenBoardRows(sections).map((b) => b.id),
      ["b1", "home", "b3"],
    );

    const emptyFolderSections = groupBoardsByFolder([], folders, { kind: "folder", folderId: "fld_life" });
    assert.equal(emptyFolderSections.length, 1);
    assert.equal(emptyFolderSections[0]?.boards.length, 0);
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
