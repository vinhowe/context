import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { BoardSearchHit, BoardSummary } from "./boards-api.ts";
import { buildPaletteItems, resolvePaletteKeyAction, stepPaletteIndex } from "./palette-model.ts";
import type { ActionDescriptor } from "./wasm/types.ts";

function makeAction(id: string, fallbackTitle: string): ActionDescriptor {
  return {
    id,
    copy_id: id,
    fallback_title: fallbackTitle,
    category: "Tools",
    shortcut: null,
    enabled: true,
    disabled_reason_copy_id: null,
  };
}

function makeBoard(id: string, title: string, archived = false): BoardSummary {
  return {
    id,
    title,
    parent_folder_id: null,
    tags: ["notes"],
    archived,
    server_seq: 1,
    node_count: 1,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

function makeHit(boardId: string, boardTitle: string, snippet: string): BoardSearchHit {
  return {
    board_id: boardId,
    board_title: boardTitle,
    parent_folder_id: null,
    tags: [],
    archived: false,
    snippet,
    rank: -10,
  };
}

void describe("palette-model", () => {
  void it("prioritizes Toggle Vim Mode at index 0 for 'vim' while merging boards and FTS5 hits", () => {
    const items = buildPaletteItems({
      actions: [makeAction("action.toggle_vim_mode", "Toggle Vim Mode")],
      boards: [makeBoard("b_vim", "Vim Cheat Sheet"), makeBoard("b_arch", "Vim Old", true)],
      searchHits: [makeHit("b_notes", "Editor Notes", "vim bindings guide")],
      query: "vim",
      isGuest: false,
    });

    assert.equal(items[0]?.kind, "action");
    assert.equal(items[0].action.id, "action.toggle_vim_mode");
    assert.equal(items[1]?.kind, "board");
    assert.equal(items[1].board.id, "b_vim");
    assert.equal(items[2]?.kind, "search_hit");
    assert.equal(items.length, 3);
  });

  void it("excludes boards and FTS5 hits in guest mode and omits hits on empty query", () => {
    const guestItems = buildPaletteItems({
      actions: [makeAction("view.zoom_reset", "Reset Zoom")],
      boards: [makeBoard("home", "Home")],
      searchHits: [makeHit("home", "Home", "match")],
      query: "home",
      isGuest: true,
    });
    assert.deepEqual(
      guestItems.map((i) => i.kind),
      ["action"],
    );

    const emptyQueryItems = buildPaletteItems({
      actions: [],
      boards: [makeBoard("home", "Home")],
      searchHits: [makeHit("home", "Home", "stale")],
      query: "   ",
      isGuest: false,
    });
    assert.deepEqual(
      emptyQueryItems.map((i) => i.kind),
      ["board"],
    );
  });

  void it("handles arrow/Ctrl+J/Ctrl+K inside input and bare j/k outside input", () => {
    assert.equal(resolvePaletteKeyAction({ key: "j", ctrlKey: false, metaKey: false, altKey: false }, true), "none");
    assert.equal(resolvePaletteKeyAction({ key: "k", ctrlKey: false, metaKey: false, altKey: false }, true), "none");
    assert.equal(resolvePaletteKeyAction({ key: "j", ctrlKey: false, metaKey: false, altKey: false }, false), "next");
    assert.equal(resolvePaletteKeyAction({ key: "k", ctrlKey: false, metaKey: false, altKey: false }, false), "prev");

    assert.equal(resolvePaletteKeyAction({ key: "j", ctrlKey: true, metaKey: false, altKey: false }, true), "next");
    assert.equal(resolvePaletteKeyAction({ key: "k", ctrlKey: true, metaKey: false, altKey: false }, true), "prev");
    assert.equal(
      resolvePaletteKeyAction({ key: "ArrowDown", ctrlKey: false, metaKey: false, altKey: false }, true),
      "next",
    );
    assert.equal(
      resolvePaletteKeyAction({ key: "ArrowUp", ctrlKey: false, metaKey: false, altKey: false }, true),
      "prev",
    );
    assert.equal(
      resolvePaletteKeyAction({ key: "Enter", ctrlKey: false, metaKey: false, altKey: false }, true),
      "execute",
    );
    assert.equal(
      resolvePaletteKeyAction({ key: "Escape", ctrlKey: false, metaKey: false, altKey: false }, true),
      "close",
    );

    assert.equal(stepPaletteIndex(0, -1, 4), 3);
    assert.equal(stepPaletteIndex(3, 1, 4), 0);
  });
});
