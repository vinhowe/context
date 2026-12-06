import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BOARD_ARCHIVE_ACTION_ID,
  BOARD_UNARCHIVE_ACTION_ID,
  buildBoardArchivePaletteActions,
  isBoardArchiveActionId,
  performBoardArchiveToggle,
  performUndoArchiveNotice,
} from "./board-archive.ts";
import type { BoardSummary } from "./boards-api.ts";

function makeBoard(id: string, title: string, archived = false): BoardSummary {
  return {
    id,
    title,
    parent_folder_id: null,
    tags: [],
    archived,
    server_seq: 1,
    node_count: 1,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
}

void describe("board-archive", () => {
  void it("builds owner-only Command Palette actions matching active board archive state", () => {
    const active = makeBoard("home", "Home", false);
    const archived = makeBoard("old", "Old Study", true);

    assert.equal(isBoardArchiveActionId(BOARD_ARCHIVE_ACTION_ID), true);
    assert.equal(isBoardArchiveActionId(BOARD_UNARCHIVE_ACTION_ID), true);
    assert.equal(isBoardArchiveActionId("view.zoom_reset"), false);

    assert.deepEqual(
      buildBoardArchivePaletteActions({ query: "", isGuest: true, readOnly: false, activeBoard: active }),
      [],
    );
    assert.deepEqual(
      buildBoardArchivePaletteActions({ query: "", isGuest: false, readOnly: false, activeBoard: null }),
      [],
    );

    const archiveActions = buildBoardArchivePaletteActions({
      query: "arch",
      isGuest: false,
      readOnly: false,
      activeBoard: active,
    });
    assert.equal(archiveActions.length, 1);
    const [firstArchive] = archiveActions;
    assert.ok(firstArchive);
    assert.equal(firstArchive.id, BOARD_ARCHIVE_ACTION_ID);
    assert.equal(firstArchive.copy_id, "boards.archive_current");
    assert.equal(firstArchive.enabled, true);

    const unarchiveActions = buildBoardArchivePaletteActions({
      query: "restore",
      isGuest: false,
      readOnly: false,
      activeBoard: archived,
    });
    assert.equal(unarchiveActions.length, 1);
    const [firstUnarchive] = unarchiveActions;
    assert.ok(firstUnarchive);
    assert.equal(firstUnarchive.id, BOARD_UNARCHIVE_ACTION_ID);
    assert.equal(firstUnarchive.copy_id, "boards.unarchive_current");

    assert.deepEqual(
      buildBoardArchivePaletteActions({ query: "zoom", isGuest: false, readOnly: false, activeBoard: active }),
      [],
    );
  });

  void it("switches to fallback active board when archiving the active board and restores it on undo", async () => {
    const home = makeBoard("home", "Home", false);
    const notes = makeBoard("notes", "Notes", false);
    const updates: Array<{ id: string; archived: boolean }> = [];
    const switched: string[] = [];
    let refreshed = 0;

    const outcome = await performBoardArchiveToggle(home, "home", [home, notes], {
      updateBoard: (id, input) => {
        updates.push({ id, archived: input.archived });
        return Promise.resolve({ ...home, archived: input.archived });
      },
      switchBoard: (id) => {
        switched.push(id);
      },
      refreshMetadata: () => {
        refreshed += 1;
        return Promise.resolve();
      },
    });

    assert.deepEqual(updates, [{ id: "home", archived: true }]);
    assert.deepEqual(switched, ["notes"]);
    assert.equal(outcome.switchedToBoardId, "notes");
    assert.deepEqual(outcome.notice, {
      boardId: "home",
      title: "Home",
      archived: true,
      switchedFromActive: true,
    });

    assert.ok(outcome.notice);
    await performUndoArchiveNotice(outcome.notice, {
      updateBoard: (id, input) => {
        updates.push({ id, archived: input.archived });
        return Promise.resolve({ ...home, archived: input.archived });
      },
      switchBoard: (id) => {
        switched.push(id);
      },
      refreshMetadata: () => {
        refreshed += 1;
        return Promise.resolve();
      },
    });

    assert.deepEqual(updates, [
      { id: "home", archived: true },
      { id: "home", archived: false },
    ]);
    assert.deepEqual(switched, ["notes", "home"]);
    assert.equal(refreshed, 0);
  });

  void it("stays on the board with no duplicate toast when archiving the only active board", async () => {
    const only = makeBoard("home", "Home", false);
    let refreshed = 0;
    const switched: string[] = [];

    const outcome = await performBoardArchiveToggle(only, "home", [only], {
      updateBoard: (_id, input) => Promise.resolve({ ...only, archived: input.archived }),
      switchBoard: (id) => {
        switched.push(id);
      },
      refreshMetadata: () => {
        refreshed += 1;
        return Promise.resolve();
      },
    });

    assert.deepEqual(switched, []);
    assert.equal(outcome.switchedToBoardId, null);
    assert.equal(outcome.notice, null);
    assert.equal(refreshed, 1);
  });

  void it("archives a non-active board without switching and undoes in place", async () => {
    const home = makeBoard("home", "Home", false);
    const other = makeBoard("other", "Other", false);
    const updates: Array<{ id: string; archived: boolean }> = [];
    const switched: string[] = [];
    let refreshed = 0;

    const outcome = await performBoardArchiveToggle(other, "home", [home, other], {
      updateBoard: (id, input) => {
        updates.push({ id, archived: input.archived });
        return Promise.resolve({ ...other, archived: input.archived });
      },
      switchBoard: (id) => {
        switched.push(id);
      },
      refreshMetadata: () => {
        refreshed += 1;
        return Promise.resolve();
      },
    });

    assert.equal(switched.length, 0);
    assert.deepEqual(outcome.notice, {
      boardId: "other",
      title: "Other",
      archived: true,
      switchedFromActive: false,
    });
    assert.equal(refreshed, 1);

    assert.ok(outcome.notice);
    await performUndoArchiveNotice(outcome.notice, {
      updateBoard: (id, input) => {
        updates.push({ id, archived: input.archived });
        return Promise.resolve({ ...other, archived: input.archived });
      },
      switchBoard: (id) => {
        switched.push(id);
      },
      refreshMetadata: () => {
        refreshed += 1;
        return Promise.resolve();
      },
    });

    assert.deepEqual(updates, [
      { id: "other", archived: true },
      { id: "other", archived: false },
    ]);
    assert.equal(switched.length, 0);
    assert.equal(refreshed, 2);
  });
});
